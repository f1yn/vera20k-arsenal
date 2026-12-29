//go:build wasip1 && wasm

package tailcat

import (
	"tailscale.com/net/netx"
	"tailscale.com/types/nettype"
)

// SetServerTransport configures a Server to use vera:net@1.0 UDP sockets
// (enabling magicsock direct P2P UDP + STUN NAT traversal) and DERP TCP dialer.
func SetServerTransport(s *Server, pl nettype.PacketListener, dial netx.DialFunc) {
	s.testNet = &testNetwork{
		packetListener: pl,
		derpDialer:     dial,
	}
}

// SetClientTransport configures a Client to use vera:net@1.0 UDP sockets
// (enabling magicsock direct P2P UDP + STUN NAT traversal) and DERP TCP dialer.
func SetClientTransport(c *Client, pl nettype.PacketListener, dial netx.DialFunc) {
	c.testNet = &testNetwork{
		packetListener: pl,
		derpDialer:     dial,
	}
}
