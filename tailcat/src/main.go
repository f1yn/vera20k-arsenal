//go:build wasip1 && wasm

package main

import (
	"context"
	"encoding/binary"
	"fmt"
	"net"
	"runtime"
	"sync"
	"unsafe"

	"github.com/tailscale/tailcat"
	_ "golang.org/x/crypto/x509roots/fallback"
)

//go:wasmimport vera:net@1.0 net_set_share_address
func hostSetShareAddress(ptr, len int32) int32

//go:wasmimport vera:net@1.0 net_report_status
func hostReportStatus(code, msgPtr, msgLen int32) int32

//go:wasmimport vera:net@1.0 game_deliver_datagram
func hostDeliverDatagram(peerV4, srcPort, dstPort, dataPtr, dataLen int32) int32

//go:wasmimport vera:net@1.0 game_poll_outbound
func hostPollOutbound(hdrOut, dataOut, dataCap int32) int32

const (
	virtualHostV4 uint32 = 0x0ac80001 // 10.200.0.1
	maxDatagram          = 2048
)

var (
	mu            sync.Mutex
	scratchAlloc  = make(map[uintptr][]byte)
	activeServer  *tailcat.Server
	activeClient  *tailcat.Client
	cancelCtx     context.CancelFunc
	peerByIP      = make(map[uint32]map[uint16]net.Conn)
	ipByPeerKey   = make(map[string]uint32)
	nextPeerOctet uint32 = 2
	outboundHdr   [12]byte
	outboundBuf   [maxDatagram]byte
)

func bytesPtr(b []byte) int32 {
	if len(b) == 0 {
		return 0
	}
	return int32(uintptr(unsafe.Pointer(&b[0])))
}

func reportStatus(code int32, msg string) {
	b := []byte(msg)
	hostReportStatus(code, bytesPtr(b), int32(len(b)))
}

func setShareAddress(addr string) {
	b := []byte(addr)
	hostSetShareAddress(bytesPtr(b), int32(len(b)))
}

//go:wasmexport vera_net_alloc
func veraNetAlloc(size int32) int32 {
	if size <= 0 {
		return 0
	}
	buf := make([]byte, size)
	ptr := uintptr(unsafe.Pointer(&buf[0]))
	mu.Lock()
	scratchAlloc[ptr] = buf
	mu.Unlock()
	return int32(ptr)
}

//go:wasmexport vera_net_free
func veraNetFree(ptr, _ int32) {
	mu.Lock()
	delete(scratchAlloc, uintptr(ptr))
	mu.Unlock()
}

//go:wasmexport vera_net_init
func veraNetInit() int32 {
	installVeraHTTPTransport()
	reportStatus(0, "tailcat wasip1 initialized")
	return 0
}

func assignPeerIPLocked(peerKey string) uint32 {
	if ip, ok := ipByPeerKey[peerKey]; ok {
		return ip
	}
	if nextPeerOctet > 254 {
		nextPeerOctet = 2
	}
	ip := 0x0ac80000 | nextPeerOctet
	nextPeerOctet++
	ipByPeerKey[peerKey] = ip
	return ip
}

func registerPeerConn(peerV4 uint32, port uint16, conn net.Conn) {
	mu.Lock()
	m := peerByIP[peerV4]
	if m == nil {
		m = make(map[uint16]net.Conn)
		peerByIP[peerV4] = m
	}
	m[port] = conn
	mu.Unlock()
}

func pumpInbound(peerV4 uint32, port uint16, conn net.Conn) {
	defer func() {
		_ = conn.Close()
		mu.Lock()
		if m := peerByIP[peerV4]; m != nil && m[port] == conn {
			delete(m, port)
		}
		mu.Unlock()
	}()
	var buf [maxDatagram]byte
	for {
		n, err := conn.Read(buf[:])
		if err != nil {
			return
		}
		if n > 0 {
			hostDeliverDatagram(int32(peerV4), int32(port), int32(port), bytesPtr(buf[:n]), int32(n))
		}
	}
}

//go:wasmexport vera_net_host_start
func veraNetHostStart(primaryPort, alternatePort int32) int32 {
	_ = veraNetStop()
	ctx, cancel := context.WithCancel(context.Background())
	srv := &tailcat.Server{}
	tailcat.SetServerTransport(srv, veraPacketListener{}, dialVeraTCP)
	mu.Lock()
	activeServer = srv
	cancelCtx = cancel
	mu.Unlock()

	go func() {
		ports := []uint16{uint16(primaryPort)}
		if alternatePort > 0 && alternatePort != primaryPort {
			ports = append(ports, uint16(alternatePort))
		}
		var listeners []net.Listener
		for _, port := range ports {
			ln, err := srv.Listen(ctx, "udp", fmt.Sprintf(":%d", port))
			if err != nil {
				reportStatus(-1, err.Error())
				return
			}
			listeners = append(listeners, ln)
		}
		setShareAddress(string(srv.TailcatAddr()))
		for i, ln := range listeners {
			port := ports[i]
			go func(ln net.Listener, port uint16) {
				for {
					conn, err := ln.Accept()
					if err != nil {
						return
					}
					mu.Lock()
					peerKey := conn.RemoteAddr().String()
					if host, _, err := net.SplitHostPort(peerKey); err == nil {
						peerKey = host
					}
					peerV4 := assignPeerIPLocked(peerKey)
					mu.Unlock()
					registerPeerConn(peerV4, port, conn)
					go pumpInbound(peerV4, port, conn)
				}
			}(ln, port)
		}
	}()
	return 0
}

//go:wasmexport vera_net_connect
func veraNetConnect(addrPtr, addrLen int32) int32 {
	if addrPtr <= 0 || addrLen <= 0 {
		return -22
	}
	raw := unsafe.Slice((*byte)(unsafe.Pointer(uintptr(addrPtr))), int(addrLen))
	addrStr := string(raw)
	addr := tailcat.Addr(addrStr)
	if _, err := tailcat.ParseAddr(addr); err != nil {
		reportStatus(-22, err.Error())
		return -22
	}
	_ = veraNetStop()
	ctx, cancel := context.WithCancel(context.Background())
	client := tailcat.NewClient(addr)
	tailcat.SetClientTransport(client, veraPacketListener{}, dialVeraTCP)
	mu.Lock()
	activeClient = client
	cancelCtx = cancel
	mu.Unlock()

	go func() {
		for _, port := range []uint16{1234, 1236} {
			conn, err := client.DialUDPPort(ctx, port)
			if err != nil {
				reportStatus(-1, err.Error())
				return
			}
			registerPeerConn(virtualHostV4, port, conn)
			go pumpInbound(virtualHostV4, port, conn)
		}
		reportStatus(0, "connected")
	}()
	return int32(virtualHostV4)
}

//go:wasmexport vera_net_poll
func veraNetPoll(_ int64) int32 {
	for i := 0; i < 512; i++ {
		hdrPtr := int32(uintptr(unsafe.Pointer(&outboundHdr[0])))
		dataPtr := int32(uintptr(unsafe.Pointer(&outboundBuf[0])))
		n := hostPollOutbound(hdrPtr, dataPtr, int32(len(outboundBuf)))
		if n == veraEAGAIN || n <= 0 {
			break
		}
		peerV4 := binary.BigEndian.Uint32(outboundHdr[0:4])
		dstPort := binary.LittleEndian.Uint16(outboundHdr[6:8])
		mu.Lock()
		var conn net.Conn
		if m := peerByIP[peerV4]; m != nil {
			conn = m[dstPort]
		}
		mu.Unlock()
		if conn != nil {
			_, _ = conn.Write(outboundBuf[:n])
		}
	}
	runtime.Gosched()
	return 0
}

//go:wasmexport vera_net_stop
func veraNetStop() int32 {
	mu.Lock()
	cancel := cancelCtx
	cancelCtx = nil
	srv := activeServer
	activeServer = nil
	client := activeClient
	activeClient = nil
	conns := peerByIP
	peerByIP = make(map[uint32]map[uint16]net.Conn)
	ipByPeerKey = make(map[string]uint32)
	nextPeerOctet = 2
	mu.Unlock()

	if cancel != nil {
		cancel()
	}
	for _, m := range conns {
		for _, c := range m {
			_ = c.Close()
		}
	}
	if srv != nil {
		_ = srv.Close()
	}
	_ = client
	return 0
}

func main() {}
