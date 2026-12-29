package main

import (
	"context"
	"encoding/binary"
	"fmt"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/tailscale/tailcat"
)

// TestSimulatedVERA20kE2E runs a self-contained two-peer end-to-end simulation
// of VERA20k's LAN transport surface (UDP ports 1234 primary + 1236 alternate,
// peer IP normalization across ports, bidirectional chat, and a 64-packet map
// transfer burst) over real tailcat.Server and tailcat.Client instances.
func TestSimulatedVERA20kE2E(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	// 1. Mock VERA20k host surface listening on UDP 1234 & 1236.
	srv := &tailcat.Server{}
	defer srv.Close()

	ports := []uint16{1234, 1236}
	listeners := make([]net.Listener, 0, len(ports))
	for _, port := range ports {
		ln, err := srv.Listen(ctx, "udp", fmt.Sprintf(":%d", port))
		if err != nil {
			t.Fatalf("server Listen(:%d): %v", port, err)
		}
		defer ln.Close()
		listeners = append(listeners, ln)
	}

	addr := srv.TailcatAddr()
	if _, err := tailcat.ParseAddr(addr); err != nil {
		t.Fatalf("invalid TailcatAddr %q: %v", addr, err)
	}
	t.Logf("host TailcatAddr published (%d bytes)", len(addr))

	var hostMu sync.Mutex
	hostIPByKey := make(map[string]uint32)
	hostNextOctet := uint32(2)
	hostConns := make(map[uint32]map[uint16]net.Conn)
	type pkt struct {
		peer uint32
		port uint16
		data []byte
	}
	hostRx := make(chan pkt, 256)

	assignHostPeer := func(remoteAddr string) uint32 {
		key := remoteAddr
		if h, _, err := net.SplitHostPort(remoteAddr); err == nil {
			key = h
		}
		if ip, ok := hostIPByKey[key]; ok {
			return ip
		}
		ip := uint32(0x0ac80000) | hostNextOctet
		hostNextOctet++
		hostIPByKey[key] = ip
		return ip
	}

	for i, ln := range listeners {
		port := ports[i]
		go func(ln net.Listener, port uint16) {
			for {
				conn, err := ln.Accept()
				if err != nil {
					return
				}
				hostMu.Lock()
				peerIP := assignHostPeer(conn.RemoteAddr().String())
				if hostConns[peerIP] == nil {
					hostConns[peerIP] = make(map[uint16]net.Conn)
				}
				hostConns[peerIP][port] = conn
				hostMu.Unlock()

				go func(peerIP uint32, port uint16, c net.Conn) {
					defer c.Close()
					buf := make([]byte, 2048)
					for {
						n, err := c.Read(buf)
						if err != nil {
							return
						}
						cp := make([]byte, n)
						copy(cp, buf[:n])
						hostRx <- pkt{peer: peerIP, port: port, data: cp}
					}
				}(peerIP, port, conn)
			}
		}(ln, port)
	}

	// 2. Mock VERA20k client surface dialing UDP 1234 & 1236.
	client := tailcat.NewClient(addr)
	clientConns := make(map[uint16]net.Conn, 2)
	clientRx := make(chan pkt, 256)
	for _, port := range ports {
		conn, err := client.DialUDPPort(ctx, port)
		if err != nil {
			t.Fatalf("client DialUDPPort(%d): %v", port, err)
		}
		defer conn.Close()
		clientConns[port] = conn
		go func(port uint16, c net.Conn) {
			buf := make([]byte, 2048)
			for {
				n, err := c.Read(buf)
				if err != nil {
					return
				}
				cp := make([]byte, n)
				copy(cp, buf[:n])
				clientRx <- pkt{peer: 0x0ac80001, port: port, data: cp}
			}
		}(port, conn)
	}

	// 3. Verify client -> host on both ports 1234 and 1236 normalize to ONE 10.200.0.2 peer IP.
	if _, err := clientConns[1234].Write([]byte("JOIN:1234")); err != nil {
		t.Fatalf("client write 1234: %v", err)
	}
	if _, err := clientConns[1236].Write([]byte("JOIN:1236")); err != nil {
		t.Fatalf("client write 1236: %v", err)
	}

	var peer1234, peer1236 uint32
	for peer1234 == 0 || peer1236 == 0 {
		select {
		case p := <-hostRx:
			switch string(p.data) {
			case "JOIN:1234":
				peer1234 = p.peer
			case "JOIN:1236":
				peer1236 = p.peer
			}
		case <-ctx.Done():
			t.Fatalf("timed out waiting for client probes on 1234/1236")
		}
	}
	if peer1234 != peer1236 {
		t.Fatalf("peer IP mismatch across ports 1234 (%#x) vs 1236 (%#x)", peer1234, peer1236)
	}
	t.Logf("ports 1234 & 1236 normalized to single virtual peer %#x", peer1234)

	// 4. Bidirectional chat exchange (host -> client AND client -> host).
	hostMu.Lock()
	hostConn1234 := hostConns[peer1234][1234]
	hostMu.Unlock()
	if hostConn1234 == nil {
		t.Fatal("host missing conn for port 1234")
	}

	if _, err := hostConn1234.Write([]byte("CHAT:hello-from-host")); err != nil {
		t.Fatalf("host chat write: %v", err)
	}
	if _, err := clientConns[1234].Write([]byte("CHAT:hello-from-client")); err != nil {
		t.Fatalf("client chat write: %v", err)
	}

	var gotHostChat, gotClientChat bool
	for !(gotHostChat && gotClientChat) {
		select {
		case p := <-clientRx:
			if string(p.data) == "CHAT:hello-from-host" {
				gotHostChat = true
			}
		case p := <-hostRx:
			if string(p.data) == "CHAT:hello-from-client" {
				gotClientChat = true
			}
		case <-ctx.Done():
			t.Fatalf("chat timed out: gotHostChat=%v gotClientChat=%v", gotHostChat, gotClientChat)
		}
	}
	t.Log("bidirectional chat verified")

	// 5. 64-packet 475B map-transfer burst host -> client + 16 ACK replies client -> host
	//    (paced at 2ms so raw unacknowledged UDP does not overflow gvisor's 64-slot ring).
	burstStart := time.Now()
	const hostChunks = 64
	const clientAcks = 16
	go func() {
		for seq := uint32(0); seq < hostChunks; seq++ {
			buf := make([]byte, 475)
			copy(buf[0:4], "MAP1")
			binary.LittleEndian.PutUint32(buf[4:8], seq)
			_, _ = hostConn1234.Write(buf)
			time.Sleep(2 * time.Millisecond)
		}
	}()
	go func() {
		for seq := uint32(0); seq < clientAcks; seq++ {
			buf := make([]byte, 128)
			copy(buf[0:4], "ACK1")
			binary.LittleEndian.PutUint32(buf[4:8], seq)
			_, _ = clientConns[1234].Write(buf)
			time.Sleep(2 * time.Millisecond)
		}
	}()

	rxHostChunks := 0
	rxClientAcks := 0
	for rxHostChunks < hostChunks || rxClientAcks < clientAcks {
		select {
		case p := <-clientRx:
			if len(p.data) == 475 && string(p.data[0:4]) == "MAP1" {
				rxHostChunks++
			}
		case p := <-hostRx:
			if len(p.data) == 128 && string(p.data[0:4]) == "ACK1" {
				rxClientAcks++
			}
		case <-ctx.Done():
			t.Fatalf("burst timed out: client received %d/%d chunks, host received %d/%d acks",
				rxHostChunks, hostChunks, rxClientAcks, clientAcks)
		}
	}
	t.Logf("64x475B map burst + 16x128B acks completed in %v", time.Since(burstStart))
}
