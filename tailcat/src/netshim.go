//go:build wasip1 && wasm

package main

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"
	"unsafe"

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
		if backoffMs < 4 {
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

func (c *veraNetConn) LocalAddr() net.Addr                { return veraAddr("0.0.0.0:0") }
func (c *veraNetConn) RemoteAddr() net.Addr               { return veraAddr(c.remote) }
func (c *veraNetConn) SetDeadline(t time.Time) error      { _ = c.SetReadDeadline(t); return c.SetWriteDeadline(t) }
func (c *veraNetConn) SetReadDeadline(t time.Time) error  { c.mu.Lock(); c.rDead = t; c.mu.Unlock(); return nil }
func (c *veraNetConn) SetWriteDeadline(t time.Time) error { c.mu.Lock(); c.wDead = t; c.mu.Unlock(); return nil }

type osTimeoutError struct{}

func (osTimeoutError) Error() string   { return "i/o timeout" }
func (osTimeoutError) Timeout() bool   { return true }
func (osTimeoutError) Temporary() bool { return true }

// installVeraHTTPTransport routes Go's default HTTP client (used by
// tailcat.FetchDERPMap) through vera:net@1.0 TCP handles.
func installVeraHTTPTransport() {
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
