//go:build wasip1 && wasm

package main

import (
	"fmt"
	"unsafe"

	"github.com/tailscale/tailcat"
)

//go:wasmimport vera:net@1.0 net_set_share_address
func hostSetShareAddress(ptr, len int32) int32

//go:wasmimport vera:net@1.0 net_report_status
func hostReportStatus(code, msgPtr, msgLen int32) int32

//go:wasmimport vera:net@1.0 game_deliver_datagram
func hostDeliverDatagram(peerV4, srcPort, dstPort, dataPtr, dataLen int32) int32

//go:wasmimport vera:net@1.0 game_poll_outbound
func hostPollOutbound(hdrOut, dataOut, dataCap int32) int32

//go:wasmimport vera:net@1.0 tcp_connect
func hostTCPConnect(hostPtr, hostLen, port, useTLS int32) int32

//go:wasmimport vera:net@1.0 tcp_read
func hostTCPRead(handle, outPtr, outCap int32) int32

//go:wasmimport vera:net@1.0 tcp_write
func hostTCPWrite(handle, dataPtr, dataLen int32) int32

//go:wasmimport vera:net@1.0 tcp_close
func hostTCPClose(handle int32) int32

var (
	scratchAlloc = make(map[uintptr][]byte)
	activeServer *tailcat.Server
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

//go:wasmexport vera_net_alloc
func veraNetAlloc(size int32) int32 {
	if size <= 0 {
		return 0
	}
	buf := make([]byte, size)
	ptr := uintptr(unsafe.Pointer(&buf[0]))
	scratchAlloc[ptr] = buf
	return int32(ptr)
}

//go:wasmexport vera_net_free
func veraNetFree(ptr, _ int32) {
	delete(scratchAlloc, uintptr(ptr))
}

//go:wasmexport vera_net_init
func veraNetInit() int32 {
	reportStatus(0, "tailcat wasip1 spike initialized")
	return 0
}

//go:wasmexport vera_net_host_start
func veraNetHostStart(primaryPort, alternatePort int32) int32 {
	_ = primaryPort
	_ = alternatePort
	_ = activeServer
	reportStatus(0, fmt.Sprintf("host_start requested (%d/%d)", primaryPort, alternatePort))
	return 0
}

//go:wasmexport vera_net_connect
func veraNetConnect(addrPtr, addrLen int32) int32 {
	if addrPtr <= 0 || addrLen <= 0 {
		return -22
	}
	raw := unsafe.Slice((*byte)(unsafe.Pointer(uintptr(addrPtr))), int(addrLen))
	addrStr := string(raw)
	if _, err := tailcat.ParseAddr(tailcat.Addr(addrStr)); err != nil {
		reportStatus(-22, err.Error())
		return -22
	}
	// Virtual host IPv4 10.200.0.1 (big-endian u32).
	return 0x0ac80001
}

//go:wasmexport vera_net_poll
func veraNetPoll(nowMs int64) int32 {
	_ = nowMs
	return 0
}

//go:wasmexport vera_net_stop
func veraNetStop() int32 {
	if activeServer != nil {
		_ = activeServer.Close()
		activeServer = nil
	}
	return 0
}

func main() {}
