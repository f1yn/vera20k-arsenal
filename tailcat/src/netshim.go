//go:build wasip1 && wasm

package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"sync"
	"time"
	"unsafe"

	"tailscale.com/net/netmon"
	"tailscale.com/net/netns"
)

const (
	veraEAGAIN = -11
)

//go:wasmimport vera:net@1.0 tcp_connect
func hostTCPConnect(hostPtr, hostLen, port, useTLS int32) int32

//go:wasmimport vera:net@1.0 tcp_read
func hostTCPRead(handle, outPtr, outCap int32) int32

//go:wasmimport vera:net@1.0 tcp_write
func hostTCPWrite(handle, dataPtr, dataLen int32) int32

//go:wasmimport vera:net@1.0 tcp_close
func hostTCPClose(handle int32) int32

//go:wasmimport vera:net@1.0 udp_bind
func hostUDPBind(family, port int32) int32

//go:wasmimport vera:net@1.0 udp_local_addr
func hostUDPLocalAddr(handle, outPtr, outCap int32) int32

//go:wasmimport vera:net@1.0 udp_send_to
func hostUDPSendTo(handle, addrPtr, addrLen, dataPtr, dataLen int32) int32

//go:wasmimport vera:net@1.0 udp_recv_from
func hostUDPRecvFrom(handle, addrOut, addrCap, dataOut, dataCap int32) int32

//go:wasmimport vera:net@1.0 udp_close
func hostUDPClose(handle int32) int32

//go:wasmimport vera:net@1.0 net_wait
func hostNetWait(timeoutMs int32) int32

func strPtr(s string) (int32, int32) {
	if len(s) == 0 {
		return 0, 0
	}
	b := []byte(s)
	return int32(uintptr(unsafe.Pointer(&b[0]))), int32(len(b))
}

type veraAddr string

func (a veraAddr) Network() string { return "tcp" }
func (a veraAddr) String() string  { return string(a) }

// veraNetConn wraps a non-blocking vera:net@1.0 TCP handle as a Go net.Conn.
type veraNetConn struct {
	handle int32
	remote string
	mu     sync.Mutex
	closed bool
	rDead  time.Time
	wDead  time.Time
}

func dialVeraTCP(ctx context.Context, network, addr string) (net.Conn, error) {
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port <= 0 || port > 65535 {
		return nil, errors.New("invalid port")
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	hp, hl := strPtr(host)
	h := hostTCPConnect(hp, hl, int32(port), 0)
	if h < 0 {
		return nil, errors.New("vera:net tcp_connect failed: " + strconv.Itoa(int(h)))
	}
	return &veraNetConn{handle: h, remote: addr}, nil
}

func (c *veraNetConn) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	ptr := int32(uintptr(unsafe.Pointer(&p[0])))
	backoffMs := 1
	for {
		c.mu.Lock()
		if c.closed {
			c.mu.Unlock()
			return 0, net.ErrClosed
		}
		dead := c.rDead
		c.mu.Unlock()

		n := hostTCPRead(c.handle, ptr, int32(len(p)))
		if n > 0 {
			return int(n), nil
		}
		if n == 0 {
			return 0, io.EOF
		}
		if n != veraEAGAIN {
			return 0, errors.New("vera:net tcp_read failed: " + strconv.Itoa(int(n)))
		}
		if !dead.IsZero() && time.Now().After(dead) {
			return 0, osTimeoutError{}
		}
		time.Sleep(time.Duration(backoffMs) * time.Millisecond)
		if backoffMs < 2 {
			backoffMs++
		}
	}
}

func (c *veraNetConn) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	total := 0
	for total < len(p) {
		c.mu.Lock()
		if c.closed {
			c.mu.Unlock()
			return total, net.ErrClosed
		}
		dead := c.wDead
		c.mu.Unlock()

		chunk := p[total:]
		ptr := int32(uintptr(unsafe.Pointer(&chunk[0])))
		n := hostTCPWrite(c.handle, ptr, int32(len(chunk)))
		if n > 0 {
			total += int(n)
			continue
		}
		if n != veraEAGAIN {
			return total, errors.New("vera:net tcp_write failed: " + strconv.Itoa(int(n)))
		}
		if !dead.IsZero() && time.Now().After(dead) {
			return total, osTimeoutError{}
		}
		time.Sleep(1 * time.Millisecond)
	}
	return total, nil
}

func (c *veraNetConn) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil
	}
	c.closed = true
	hostTCPClose(c.handle)
	return nil
}

func (c *veraNetConn) LocalAddr() net.Addr {
	return &net.TCPAddr{IP: net.IPv4zero, Port: 0}
}
func (c *veraNetConn) RemoteAddr() net.Addr {
	if ap, err := netip.ParseAddrPort(c.remote); err == nil {
		return net.TCPAddrFromAddrPort(ap)
	}
	return veraAddr(c.remote)
}
func (c *veraNetConn) SetDeadline(t time.Time) error      { _ = c.SetReadDeadline(t); return c.SetWriteDeadline(t) }
func (c *veraNetConn) SetReadDeadline(t time.Time) error  { c.mu.Lock(); c.rDead = t; c.mu.Unlock(); return nil }
func (c *veraNetConn) SetWriteDeadline(t time.Time) error { c.mu.Lock(); c.wDead = t; c.mu.Unlock(); return nil }

type osTimeoutError struct{}

func (osTimeoutError) Error() string   { return "i/o timeout" }
func (osTimeoutError) Timeout() bool   { return true }
func (osTimeoutError) Temporary() bool { return true }

// veraPacketListener implements nettype.PacketListener backed by vera:net@1.0
// OS UDP handles so magicsock can perform STUN and direct P2P UDP NAT traversal.
type veraPacketListener struct{}

func (veraPacketListener) ListenPacket(_ context.Context, network, address string) (net.PacketConn, error) {
	if network == "udp6" {
		// IPv4 UDP handles STUN, disco, and LAN direct P2P cleanly without
		// spawning a second polling goroutine or hitting unrouted IPv6 errors.
		return nil, errors.ErrUnsupported
	}
	family := int32(4)
	port := int32(0)
	if _, portStr, err := net.SplitHostPort(address); err == nil && portStr != "" {
		if p, err := strconv.Atoi(portStr); err == nil && p >= 0 && p <= 65535 {
			port = int32(p)
		}
	}
	h := hostUDPBind(family, port)
	if h < 0 {
		return nil, errors.New("vera:net udp_bind failed: " + strconv.Itoa(int(h)))
	}
	var addrBuf [64]byte
	n := hostUDPLocalAddr(h, int32(uintptr(unsafe.Pointer(&addrBuf[0]))), int32(len(addrBuf)))
	if n <= 0 {
		hostUDPClose(h)
		return nil, errors.New("vera:net udp_local_addr failed: " + strconv.Itoa(int(n)))
	}
	ap, err := netip.ParseAddrPort(string(addrBuf[:n]))
	if err != nil {
		hostUDPClose(h)
		return nil, err
	}
	return &veraPacketConn{
		handle: h,
		local:  net.UDPAddrFromAddrPort(ap),
	}, nil
}

type veraPacketConn struct {
	handle int32
	local  *net.UDPAddr
	mu     sync.Mutex
	closed bool
	rDead  time.Time
	wDead  time.Time
}

func (c *veraPacketConn) ReadFromUDPAddrPort(b []byte) (int, netip.AddrPort, error) {
	if len(b) == 0 {
		return 0, netip.AddrPort{}, nil
	}
	var addrBuf [64]byte
	addrPtr := int32(uintptr(unsafe.Pointer(&addrBuf[0])))
	dataPtr := int32(uintptr(unsafe.Pointer(&b[0])))
	backoffMs := 1
	for {
		c.mu.Lock()
		if c.closed {
			c.mu.Unlock()
			return 0, netip.AddrPort{}, net.ErrClosed
		}
		dead := c.rDead
		c.mu.Unlock()

		addrBuf[0] = 0
		n := hostUDPRecvFrom(c.handle, addrPtr, int32(len(addrBuf)), dataPtr, int32(len(b)))
		if n >= 0 {
			end := bytes.IndexByte(addrBuf[:], 0)
			if end < 0 {
				end = len(addrBuf)
			}
			ap, err := netip.ParseAddrPort(string(addrBuf[:end]))
			if err != nil {
				continue
			}
			return int(n), ap, nil
		}
		if n != veraEAGAIN {
			return 0, netip.AddrPort{}, errors.New("vera:net udp_recv_from failed: " + strconv.Itoa(int(n)))
		}
		if !dead.IsZero() && time.Now().After(dead) {
			return 0, netip.AddrPort{}, osTimeoutError{}
		}
		time.Sleep(time.Duration(backoffMs) * time.Millisecond)
		if backoffMs < 2 {
			backoffMs++
		}
	}
}

func (c *veraPacketConn) WriteToUDPAddrPort(b []byte, addr netip.AddrPort) (int, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return 0, net.ErrClosed
	}
	c.mu.Unlock()

	if len(b) == 0 {
		return 0, nil
	}
	addr = netip.AddrPortFrom(addr.Addr().Unmap(), addr.Port())
	addrStr := addr.String()
	ap, al := strPtr(addrStr)
	dp := int32(uintptr(unsafe.Pointer(&b[0])))
	n := hostUDPSendTo(c.handle, ap, al, dp, int32(len(b)))
	if n >= 0 {
		return int(n), nil
	}
	// Treat transient/unreachable UDP send errors as lost datagrams so
	// magicsock does not enter a socket rebind storm.
	return 0, nil
}

func (c *veraPacketConn) ReadFrom(p []byte) (int, net.Addr, error) {
	n, ap, err := c.ReadFromUDPAddrPort(p)
	if err != nil {
		return 0, nil, err
	}
	return n, net.UDPAddrFromAddrPort(ap), nil
}

func (c *veraPacketConn) WriteTo(p []byte, addr net.Addr) (int, error) {
	udpAddr, ok := addr.(*net.UDPAddr)
	if !ok {
		ap, err := netip.ParseAddrPort(addr.String())
		if err != nil {
			return 0, err
		}
		return c.WriteToUDPAddrPort(p, ap)
	}
	return c.WriteToUDPAddrPort(p, udpAddr.AddrPort())
}

func (c *veraPacketConn) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil
	}
	c.closed = true
	hostUDPClose(c.handle)
	return nil
}

func (c *veraPacketConn) LocalAddr() net.Addr                { return c.local }
func (c *veraPacketConn) SetDeadline(t time.Time) error      { _ = c.SetReadDeadline(t); return c.SetWriteDeadline(t) }
func (c *veraPacketConn) SetReadDeadline(t time.Time) error  { c.mu.Lock(); c.rDead = t; c.mu.Unlock(); return nil }
func (c *veraPacketConn) SetWriteDeadline(t time.Time) error { c.mu.Lock(); c.wDead = t; c.mu.Unlock(); return nil }

// registerVeraInterface exposes the host's primary IPv4 address to netmon
// (via udp_bind + udp_local_addr) so netcheck enables IPv4 STUN probing,
// selects the nearest DERP region, and avoids rebind loops on wasip1.
func registerVeraInterface() {
	netmon.RegisterInterfaceGetter(func() ([]netmon.Interface, error) {
		h := hostUDPBind(4, 0)
		if h < 0 {
			return nil, nil
		}
		defer hostUDPClose(h)
		var buf [64]byte
		n := hostUDPLocalAddr(h, int32(uintptr(unsafe.Pointer(&buf[0]))), int32(len(buf)))
		if n <= 0 {
			return nil, nil
		}
		ap, err := netip.ParseAddrPort(string(buf[:n]))
		if err != nil || !ap.Addr().Is4() || ap.Addr().IsUnspecified() {
			return nil, nil
		}
		ip4 := ap.Addr().As4()
		return []netmon.Interface{{
			Interface: &net.Interface{
				Index: 1,
				MTU:   1500,
				Name:  "vera0",
				Flags: net.FlagUp | net.FlagRunning | net.FlagMulticast,
			},
			AltAddrs: []net.Addr{
				&net.IPNet{
					IP:   net.IPv4(ip4[0], ip4[1], ip4[2], ip4[3]),
					Mask: net.CIDRMask(24, 32),
				},
			},
		}}, nil
	})
}

// installVeraHTTPTransport routes Go's default HTTP client (used by
// tailcat.FetchDERPMap) through vera:net@1.0 TCP handles.
func installVeraHTTPTransport() {
	registerVeraInterface()
	netns.SetVeraDialFunc(dialVeraTCP)
	http.DefaultTransport = &http.Transport{
		DialContext:           dialVeraTCP,
		ForceAttemptHTTP2:     false,
		DisableKeepAlives:     true,
		MaxIdleConns:          8,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
	}
}
