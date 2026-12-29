//go:build wasip1 && wasm

package netns

import (
	"context"
	"net"
)

type veraDialer struct {
	fn func(ctx context.Context, network, addr string) (net.Conn, error)
}

func (d veraDialer) Dial(network, addr string) (net.Conn, error) {
	return d.fn(context.Background(), network, addr)
}

func (d veraDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.fn(ctx, network, addr)
}

// SetVeraDialFunc overrides all netns dialers (including derphttp) to route
// TCP connections through vera:net@1.0 host handles.
func SetVeraDialFunc(fn func(ctx context.Context, network, addr string) (net.Conn, error)) {
	wrapDialer = func(_ Dialer) Dialer {
		return veraDialer{fn: fn}
	}
}
