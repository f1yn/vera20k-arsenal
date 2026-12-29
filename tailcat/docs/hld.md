# Tailcat Network Transport — High-Level Design (`hld.md`)

**Baseline Engine Revision:** `YuriPlanet/vera20k` `upstream-main` (`e7a0f57bca` — includes dual-stack IPv4/IPv6 LAN sockets `#7133`, IPv6 Direct Connect `#7134`, and hard-linked Multi-Mod stacks `#7137`).

---

## 1. System Context & Architecture

VERA20K's existing LAN multiplayer stack runs IPv4/IPv6 UDP over ports `1234` (`DEFAULT_LAN_PORT`) and `1236` (`DEFAULT_ALTERNATE_PORT`) through `UdpIo` (`src/net/udp.rs`) and `LanService` (`src/app/lan_service.rs`). Existing Wasm mod modules (`rules.wasm`, `ui.wasm` in `crates/wasm-ext`) are intentionally sealed off from networking, wall clocks, and lobby screens.

To keep Tailcat strictly outside VERA20K while preserving VERA20K's existing LAN protocol, reliable queues, and deterministic simulation guarantees, the system introduces a **pluggable transport worker** beside `SocketSet` inside `UdpIo`:

```mermaid
flowchart TB
    subgraph MainThread["VERA20K Main / UI Thread"]
        HostUI["LAN Host Room\n(MODERN_HOST_PAGE: Copy Address)"]
        JoinUI["Direct Connect Modal\n(From Clipboard + Connect using Tailcat)"]
        LS["LanService\n(Discovery, Join, Lobby, Match Handoff)"]
    end

    subgraph NetLayer["src/net/udp.rs (UdpIo)"]
        SS["SocketSet\n(Native IPv4/IPv6 UDP 1234/1236)"]
        VBridge["Virtual Transport Bridge\n(10.200.0.0/16 -> Peer Table)"]
    end

    subgraph Worker["NetTransportWorker Thread (crates/wasm-net)"]
        WT["Wasmtime 51 Engine\n(Cranelift / macOS Pulley)"]
        Mod["Mods/tailcat/net.wasm\n(Go wasip1 + github.com/tailscale/tailcat)"]
        HostAPI["vera:net@1.0 Host Bridge\n+ Minimal WASI preview1"]
    end

    HostUI -->|"lan_share_address()"| LS
    JoinUI -->|"DirectJoin / NetConnect"| LS
    LS <-->|"GlobalChannel & LanConnections"| NetLayer
    VBridge <-->|"bounded mpsc channels"| Worker
    WT --- Mod
    Mod <-->|"//go:wasmimport"| HostAPI
    HostAPI <-->|"OS UDP (STUN/WG) & TCP/TLS (DERP)"| Internet["Internet / DERP / Remote Peer"]
```

### Key Architectural Boundaries

1. **Zero LAN Protocol Duplication:** `LanService`, `GlobalChannel`, `LanConnections`, checksum framing, lobby setup, map transfer, and lockstep command exchange stay untouched. They only observe normal `SocketAddr` endpoints in the virtual `10.200.0.0/16` subnet, mirroring VERA20K's existing browser WebRTC adapter (`src/net/web_rtc.rs`, which maps peers to `10.20.0.N`).
2. **Coexistence with Native LAN:** `SocketSet` stays bound alongside the virtual transport bridge. Normal IPv4/IPv6 LAN discovery and Direct Connect remain available whenever the transport checkbox is unchecked, and a Tailcat host can accept virtual `10.200.x.y` peers without breaking IPv4 LAN compatibility.
3. **Engine / Mod Ownership Separation:**
   - **VERA20K owns:** UI controls, OS clipboard access (`OsClipboard`), `[NetTransport]` manifest validation, user consent persistence, the Wasmtime 51 worker runtime, socket capability enforcement, and `10.200.0.0/16` datagram routing.
   - **`Mods/tailcat/` owns:** Tailcat address generation/parsing, DERP map fetching, DERP relay connections, WireGuard encryption, `magicsock` NAT traversal, and multiplexing VERA20K's primary (`1234`) and alternate (`1236`) UDP flows per peer.

---

## 2. Phase 1 Design — Standalone LAN Clipboard Controls

### 2.1 Host Room: "Copy Address"

- **Screen:** `MODERN_HOST_PAGE` (`DialogResourceId(0xBC)` in `src/ui/multiplayer_setup.rs`).
- **Button Geometry:**
  - Stacked directly under `GAME_OPTIONS` (`dlu_top = 205`) at `dlu_top = 234` (same 29-DLU step used between `START`, `CHOOSE_MAP`, and `GAME_OPTIONS`), well above `BACK` (`346`).
  - Hidden when `!CLIPBOARD_SUPPORTED` (`wasm32` / `android`) and on WOL/guest pages.
- **Address Discovery (`LanService::lan_share_address`):**
  1. If an active `[NetTransport]` session has published a share address, return it (Phase 2/3 seam).
  2. Otherwise read the primary bound port from `LanUdpTransport` (default `1234`).
  3. Determine the host's primary local interface IP via a non-transmitting UDP `connect()` route lookup (IPv4 `1.1.1.1:80` preferred; IPv6 `2606:4700:4700::1111:80` fallback on IPv6-only hosts; `127.0.0.1` fallback if unrouted).
  4. Format without port when `port == 1234`; otherwise `<ipv4>:<port>` or `[<ipv6>]:<port>`.
- **Feedback:** Copies via `platform.clipboard.copy_text(&addr)` and appends a local chat line (`VERA:AddressCopied` or `VERA:ClipboardUnavailable`). Never displays or logs the address string in UI/chat.

### 2.2 Direct Connect Modal: "From Clipboard"

- **Screen:** `LanDirectConnectLayout` (`src/ui/shell/modal.rs`) + modal lifecycle (`src/app/shell_lan.rs`).
- **Layout Geometry (`wol_create_game_layout`, `291 × ~155` DLU):**

```text
+--------------------------------------------------+
|  Address or hostname                  (34,28)    |
|  [__________________________________] (34,47)    |
|  [ From Clipboard ]  [ ] Connect using Tailcat   |
|       (34,68,83,15)       (138,69,130,14)        |
|                                                  |
|    [ OK ] (33,128)        [ Cancel ] (184,128)   |
+--------------------------------------------------+
```

- **Interaction:**
  - Clicking **From Clipboard** calls `platform.clipboard.text()`, extracts the first non-empty line trimmed of whitespace and control characters, writes it into `DIRECT_CONNECT_ADDRESS`, moves the caret to the end, and retains edit focus.
  - Does not close the dialog or initiate a join until the player confirms with **OK** / Enter.

---

## 3. Phase 2 Design — Pluggable Wasm Net Transport (`net.wasm`)

### 3.1 Runtime & Threading Model

- **Worker Thread (`NetTransportWorker`):** Spawned lazily when entering the LAN lobby with an approved `[NetTransport]` mod; torn down cleanly when leaving LAN or exiting the process.
- **Command & Datagram Queues:**
  - `ControlTx` (UI/`LanService` → Worker): `StartHost { primary_port, alternate_port }`, `Connect { address, reply_tx }`, `Stop`.
  - `OutboundTx` (`UdpIo` → Worker): bounded ring/channel of `(peer_v4: Ipv4Addr, src_port: u16, dst_port: u16, payload: Vec<u8>)`. Dropping on overflow matches native UDP drop semantics.
  - `InboundRx` (Worker → `UdpIo`): bounded channel of `(peer_v4: Ipv4Addr, src_port: u16, dst_port: u16, payload: Vec<u8>)`.
  - `StatusSlot` (Worker → UI): atomic/mutex-guarded state (`Idle`, `Bootstrapping`, `Ready { share_address }`, `Error(reason)`).
- **Wasmtime 51 Execution:**
  - Reuses the workspace's `wasmtime = "51"` dependency (Cranelift JIT on Windows/Linux; Pulley interpreter on hardened macOS).
  - Epoch interruption runs on shutdown: `Stop` sets an interrupt flag and bumps the engine epoch so a blocked or spinning guest cannot stall process exit.
  - `net_wait(timeout_ms)` parks the worker thread on host socket readiness + `ControlTx`/`OutboundTx` wake notifications so idle CPU usage stays near zero.

### 3.2 Host Capability Surface (`vera:net@1.0` + Minimal WASI Preview 1)

`net.wasm` is granted strictly network-transport primitives and nothing else:

1. **Minimal `wasi_snapshot_preview1` (Go `wasip1` runtime boot):**
   - `clock_time_get`, `random_get`, `poll_oneoff` (clock subscriptions only), `fd_write` (fd 1/2 routed to bounded `log` target `net_transport`), `args_sizes_get`/`args_get` (empty), `environ_sizes_get`/`environ_get` (empty), `sched_yield`, `proc_exit`.
   - All filesystem, preopen, directory, and WASI socket calls are unimplemented (`ENOSYS`/`EBADF`).
2. **`vera:net@1.0` Transport Imports:**
   - **UDP handles (`udp_bind`, `udp_local_addr`, `udp_send_to`, `udp_recv_from`, `udp_close`):** Non-blocking IPv4/IPv6 OS UDP sockets for STUN, disco hole-punching, and direct WireGuard datagrams. Ephemeral ports only (`port == 0` enforced or unprivileged range).
   - **TCP/TLS stream handles (`tcp_connect`, `tcp_poll_ready`, `tcp_read`, `tcp_write`, `tcp_close`):** Non-blocking outbound TCP with optional host-side TLS (`use_tls = 1`, verified via system/baked roots in Rust so Go doesn't need OS CA files) for fetching `derpmap.json` and holding DERP HTTPS/WebSocket/upgrade connections.
   - **Game datagram bridge (`game_deliver_datagram`, `game_poll_outbound`):** Moves raw VERA20K game datagrams (`<= 2048` bytes) between `net.wasm` and `UdpIo` without touching host loopback ports.
   - **Lifecycle & wakeup (`net_wait`, `net_set_share_address`, `net_report_status`).**

### 3.3 Virtual IPv4 Routing (`10.200.0.0/16`)

- `UdpIo` treats any destination `SocketAddr::V4` in `10.200.0.0/16` as a virtual-transport peer and routes sends to `OutboundTx` rather than `SocketSet`.
- During each `UdpIo` I/O service pass, `InboundRx` is drained into the exact same receive path (respecting `IO_PUMP_RECEIVE_BUDGET`) as `SocketSet::recv_from`, preserving VERA20K's 4-byte UDP checksum check, `GlobalChannel`, and `LanConnections` admission.
- **Address-family compatibility (`#7134`):** Because every virtual peer uses IPv4 (`10.200.x.y`), all peers in a Tailcat room automatically satisfy `#7134`'s room address-family consistency rule.
- **Port handling:** VERA20K binds primary (`1234`) and alternate (`1236`) UDP channels. Each game datagram carries `(src_port, dst_port)` across `vera:net@1.0`, so `net.wasm` maps port `1234` and `1236` cleanly over the tunnel.

### 3.4 Consent, Manifest & Multi-Mod Integration

- **Manifest (`src/assets/mod_definition.rs`):** Parse `[NetTransport]` (`Module`, `Name`, optional `AddressPrefix`). Reject paths/wildcards in `Module` (same basename validation as `[Files]`).
- **Opt-In Model:** Enabling the mod in **Options → Mods** (which presents `About=` and `Terms=` and restarts the game) serves as user opt-in; no separate runtime modal or `VERA.INI` consent store is required.
- **Direct Channel Bridge & Non-Broadcast Unicast:** `UdpIo` binds directly to `NetTransportIo` (`VirtualTransportIo` trait) so its background `IoPump` exchanges datagrams across lobby, setup, map transfer, synchronous loading, and live lockstep with zero main-thread copying. `setup_room.rs` (`GameQuery`) and `loading.rs` (`progress_packets`) unicast to `10.200.0.0/16` peers alongside IPv6 peers, and `same_lan_route` prevents mixing real IPv4 LAN peers and virtual `10.200.0.0/16` peers in one room.
- **Rules Digest & Multi-Mod (`src/app/mod_files.rs`, `src/app/multi_mod.rs`, `src/app/mod_additions.rs`):**
  - Exclude `net.wasm` from `FileList::digest` (`UNCOMPARED`).
  - Prevent a `[NetTransport]`-only mod folder from being misclassified as a map-additions INI folder.
  - Propagate `[NetTransport]` across hard-linked Multi-Mod stacks (`#7137`), refusing >1 `[NetTransport]` mod with an explicit conflict error, and staging only the transport `.wasm` for pure transport mods (verified to contain no loose gameplay files).

---

## 4. Phase 3 Design — Self-Contained Tailcat Mod (`Mods/tailcat/`)

### 4.1 Hosting & Joining Sequence

```mermaid
sequenceDiagram
    participant HostUI as Host (Network -> New)
    participant HostW as Host net.wasm (tailcat.Server)
    participant DERP as DERP / STUN
    participant GuestW as Guest net.wasm (tailcat.Client)
    participant GuestUI as Guest (Direct Connect)

    HostUI->>HostW: vera_net_host_start(1234)
    HostW->>DERP: Bootstrap DERP region (via vera:net tcp_connect)
    HostW-->>HostUI: net_set_share_address("tcomFw...")
    HostUI->>HostUI: User clicks "Copy Address" -> OsClipboard (never shown)
    Note over HostUI,GuestUI: Out-of-band paste (Discord / chat)
    GuestUI->>GuestUI: User clicks "From Clipboard" + checks "Connect using Tailcat" + OK
    GuestUI->>GuestW: vera_net_connect("tcomFw...")
    GuestW->>DERP: Fetch derpmap.json & WireGuard handshake
    GuestW-->>GuestUI: Virtual endpoint 10.200.0.1:1234
    GuestUI->>HostUI: Existing VERA20K unicast DirectJoin UDP (over WG tunnel)
    HostW<<->>GuestW: magicsock STUN/disco upgrades DERP -> Direct P2P UDP
    HostUI<<->>GuestUI: Normal LAN lobby + synchronized match
```

### 4.2 Incremental Milestones for `Mods/tailcat/net.wasm`

1. **Milestone 3a — DERP-First Vertical Slice:**
   - Build tags: `netstack` (+ `bakedroots` if Go terminates TLS, or `use_tls=1` host TLS).
   - Validates Go `wasip1/wasm` runtime boot, `derpmap.json` fetch, `tailcat.Server`/`tailcat.Client` WireGuard tunnel establishment, UDP flow multiplexing on ports `1234`/`1236`, and a full playable two-client VERA20K match over DERP.
2. **Milestone 3b — Direct P2P UDP Upgrade:**
   - Add Tailcat's `nattraversal` feature tag (`udptransport`, STUN, disco hole-punching) wired to `vera:net@1.0`'s `udp_*` host imports via a custom `net.PacketConn` adapter in `netshim.go`.
   - Connections bootstrap via DERP and automatically upgrade to low-latency direct peer-to-peer UDP whenever NAT traversal succeeds, falling back to DERP seamlessly if blocked.

---

## 5. Technical Risk Register & Mitigations

| Risk | Likelihood | Impact | Mitigation / Fallback |
| --- | --- | --- | --- |
| **`tailscale.com` `GOOS=wasip1` compile gaps:** Upstream `tailscale/tailcat` currently builds Wasm only for `GOOS=js` (`pickregion_js.go`). | Low (resolved) | Low | **Resolved:** `github.com/tailscale/tailcat v0.8.1`, `tailscale.com`, `wireguard-go`, and `gvisor` compile cleanly on Go 1.27.4 `GOOS=wasip1 GOARCH=wasm` (`-buildmode=c-shared` reactor, `27.6 MiB`) using two tiny vendor shims (`shims/pprof_wasip1.go` and `shims/netns_wasip1.go`) plus Mozilla fallback roots (`x509roots/fallback`). Go 1.27's `wasip1` stdlib statically imports 16 fs/fd `wasi_snapshot_preview1` symbols, which `crates/wasm-net` stubs to `EBADF`/`ENOENT` (zero filesystem access). |
| **Go `wasip1` binary size & memory footprint:** Upstream `js/wasm` `main.wasm` is ~27 MB uncompressed (~6–8 MB compressed) and uses gVisor netstack. | Medium | Medium | Strip unused Tailscale features via `ts_omit_*` tags (`ssh`, `gro`, `androidbin`, `useproxy`, `qrcodes`) and `-ldflags="-s -w"`; enforce `128 MiB` linear memory via `wasmtime::StoreLimitsBuilder` (separate from `rules.wasm`'s 32 MiB cap), and cache compiled `(Engine, Module)` in-process so re-entering Network is instant. |
| **Hardened macOS Pulley throughput:** macOS interprets Cranelift Pulley bytecode for Wasmtime 51. WireGuard crypto inside Pulley could increase CPU per packet. | Low (measured) | Medium | Adaptive worker sleep (`0 ms` during active I/O, `4 ms` idle), reusable host scratch buffers, and `1–4 ms` backoff in `netshim.go` deliver 32–64 packet bursts in `76–132 ms` and private lockstep ticks in `~43–198 ms` on Apple Silicon Pulley64. |
| **Async connect latency vs. Direct Connect timeout:** Cold Pulley compilation (~10–15 s) + `derpmap.json` fetch + DERP handshake may exceed 10 s on first visit. | Low (resolved) | Low | Reuse `shell_lan.rs`'s non-blocking `direct_resolve` worker + `Esc`-cancel flow with a `45 s` `TRANSPORT_CONNECT_TIMEOUT` and background compilation started on entering the LAN lobby. |
| **Dual UDP port mapping (`1234` + `1236`):** VERA20K binds both primary and alternate UDP sockets. | Low | Medium | Preserve `(src_port, dst_port)` on every `vera:net@1.0` game datagram so `Mods/tailcat` routes both `1234` and `1236` over the peer's WireGuard tunnel. |
