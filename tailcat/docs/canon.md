# Tailcat Network Transport — Mod Canon

## 1. Core Design

**Tailcat** (`Mods/tailcat`) is a self-contained VERA20K network transport mod that enables control-plane-free, WireGuard-encrypted peer-to-peer LAN hosting and joining over [`github.com/tailscale/tailcat`](https://github.com/tailscale/tailcat) (DERP bootstrap + `magicsock` direct UDP NAT traversal) without embedding Tailcat or any third-party networking library in the VERA20K engine binary.

### Canonical Behavior

1. **Stream-Safe Host Address Copy (`Network → New`)**
   - On the LAN Host room sidebar (`MODERN_HOST_PAGE`), a **Copy Address** button appears directly beneath **Game Options** (hidden on targets without clipboard support).
   - Clicking **Copy Address** copies the room's join address to the OS clipboard and posts a non-leaky local status notice (`Address copied to clipboard.`).
   - **The host address is never displayed onscreen or echoed in chat.**
   - Without a network transport mod active (Phase 1 baseline), **Copy Address** copies the host's primary local LAN address (IPv4 preferred, IPv6 fallback; omitting `:1234` on the default LAN port).
   - With `Mods/tailcat` (or any `[NetTransport]` mod) enabled, **Copy Address** transparently copies the active transport's opaque share address (e.g., `tcomFw...`) instead of the local LAN IP.
2. **Clipboard-Assisted Direct Connect (`Network → Direct Connect`)**
   - The Direct Connect modal includes a **From Clipboard** button (hidden on targets without clipboard support).
   - Clicking **From Clipboard** pastes the trimmed first non-empty line from the OS clipboard into the address input field so the player can review or edit it before confirming with **OK** / Enter.
3. **Opt-In Transport Toggle (`Network → Direct Connect`)**
   - When a mod declaring `[NetTransport]` is active, a checkbox labeled **`Connect using <Transport Name>`** (for this mod: **`Connect using Tailcat`**) appears below the Direct Connect input.
   - When unchecked, Direct Connect uses VERA20K's native IPv4/IPv6/hostname resolution unchanged.
   - When checked, Direct Connect hands the address string to the mod's `net.wasm` transport, maps the remote peer to a virtual IPv4 endpoint (`10.200.0.0/16`), and joins through VERA20K's existing unicast LAN join handshake.
4. **Zero Engine Embedding & Full Multi-Mod Composability**
   - VERA20K never imports, links, or redistributes Tailcat, WireGuard, or DERP code.
   - `Mods/tailcat` carries no gameplay rules, art, or simulation modules and is excluded from `multiplayer_rules_digest` (`UNCOMPARED`). It runs standalone (vanilla *Yuri's Revenge*) or stacked with gameplay mods (such as *Dogs of War* or *DeeZire 20K*) under VERA20K's Multi-Mod Mode.

### Non-Goals

- Embedding `github.com/tailscale/tailcat`, Tailscale SDKs, or any vendor-specific protocol into the main VERA20K repository.
- Granting network, clock, or OS capabilities to deterministic `rules.wasm` or `ui.wasm` modules.
- Replacing VERA20K Online (`WOL` / Cloudflare relay rooms) or altering LAN lockstep/reliable-UDP wire formats.
- Supporting unmanaged native `.dll`/`.so`/`.dylib` plugins or running external host binaries from `Mods/`.

---

## 2. Three-Phase Architecture Split

| Phase | Target Repo & Branch | Owner | Deliverable |
| --- | --- | --- | --- |
| **Phase 1** | `YuriPlanet/vera20k` (`feature/mod-net-surface-and-lan-ux`, Commit 1) | VERA20K Engine | Standalone **Copy Address** button under **Game Options** on LAN Host (`MODERN_HOST_PAGE`), **From Clipboard** button in the Direct Connect modal, and the `LanService::lan_share_address()` seam. |
| **Phase 2** | `YuriPlanet/vera20k` (`feature/mod-net-surface-and-lan-ux`, Commits 2–4) | VERA20K Engine | Transport-agnostic `[NetTransport]` manifest support, `net.wasm` worker runtime (`vera:net@1.0` + minimal WASI preview1 shim on Wasmtime 51 with OS CSPRNG, memory limits, and epoch interruption), direct `UdpIo` ↔ `NetTransportIo` `10.200.0.0/16` routing, non-broadcast unicast `GameQuery` & loading progress, `UNCOMPARED` / Multi-Mod rules isolation, stream-safe ready/error notices, and the **`Connect using <Name>`** checkbox in Direct Connect. |
| **Phase 3** | `f1yn/vera20k-arsenal` (`Mods/tailcat/`) | Self-Contained Mod | `Mods/tailcat/` packaging `mod.ini`, `LICENSE`, `README.md`, and `net.wasm` compiled from Go `GOOS=wasip1 GOARCH=wasm` (`-buildmode=c-shared` reactor) wrapping upstream `github.com/tailscale/tailcat` (Milestone 3a: DERP-relayed WireGuard + simulated E2E test; Milestone 3b: `magicsock` direct UDP hole-punching). |

---

## 3. Settled Design Decisions

- **No Tailcat in Main App:** Tailcat code and licensing stay strictly inside `Mods/tailcat/`; VERA20K exposes only a generic Wasm transport ABI (`vera:net@1.0`).
- **Scoped Engine Commit Split:** Phase 1 (clipboard controls), Phase 2 (`vera:net@1.0` Wasm net transport runtime), Multi-Mod load-order mismatch notices, and the security hardening pass live as discrete, independently-validated commits on `feature/mod-net-surface-and-lan-ux` with `0` changed public API signatures.
- **Direct Connect "From Clipboard" Behavior:** Pastes the sanitized first non-empty line (capped at 2048 bytes) into the Direct Connect input box so the user can inspect or edit before clicking **OK** (does not auto-submit), and automatically checks **`Connect using <Name>`** when the pasted address matches `[NetTransport] AddressPrefix=`.
- **Direct Connect Layout:** **From Clipboard** sits flush with the left edge of the address input (`(34, 68, 83, 15)` DLU); **`Connect using <Name>`** sits on the same row bound to the right edge of the input (`(138, 69, 130, 14)` DLU).
- **Host "Copy Address" Stream Safety:** Never renders the host's IP or Tailcat address onscreen or in chat. When a `[NetTransport]` mod is declared, Copy Address never falls back to the local LAN IP (even if loading fails) and emits a local-only ready notice once bootstrapping completes.
- **Primary `net.wasm` Build Strategy:** Compile a Go `GOOS=wasip1 GOARCH=wasm` `-buildmode=c-shared` reactor wrapper around upstream `github.com/tailscale/tailcat` (using Go 1.27 `//go:wasmimport` and `//go:wasmexport`), backed by `vera:net@1.0` socket imports, Mozilla fallback root CAs (`x509roots/fallback`), and a minimal WASI preview1 runtime shim (clock, OS CSPRNG via `getrandom`, bounded log, and safe no-filesystem error stubs).
- **Deterministic Sandbox Isolation:** `rules.wasm` and `ui.wasm` are untouched. `net.wasm` runs on a dedicated worker thread, is never hashed into match state or replays, and is opted into by enabling the mod in **Options → Mods** (which displays `About=` and `Terms=` and restarts the game).
- **Transport-Neutral Rules Digest & Multi-Mod Policy:** `net.wasm` is listed in `UNCOMPARED` (`src/app/mod_files.rs`), pure `[NetTransport]` mods stage only their transport module in Multi-Mod stacks, and enabling more than one `[NetTransport]` mod is refused with an explicit conflict error.
- **Default Address Format (No Transport Mod):** Primary local IPv4 (falling back to IPv6 on IPv6-only hosts), omitting `:1234` on the default LAN port.

---

## 4. Security & Trust Invariants

1. **Mod-Selection Opt-In:** A `[NetTransport]` mod only runs after the player explicitly enables it in **Options → Mods** (which presents the mod's `About=` and `Terms=` and restarts the game).
2. **No Host OS Escape:** `net.wasm` receives zero filesystem, environment, argument, or subprocess capabilities. WASI preview1 exposes only clock, OS CSPRNG (`getrandom`), timer polling, bounded stdout/stderr logging, and safe `EBADF`/`ENOENT` no-filesystem stubs required by Go 1.27 static imports.
3. **No Loopback or Unspecified Probing by Default:** Outbound `vera:net@1.0` UDP/TCP dials normalize IPv4-mapped IPv6 and reject loopback (`127.0.0.0/8`, `::1`, `::ffff:127.0.0.1`, `localhost`, `*.localhost`) and unspecified (`0.0.0.0`, `::`) targets both pre- and post-DNS resolution unless an explicit test flag is set; game datagrams travel exclusively across `game_deliver_datagram` / `game_poll_outbound`.
4. **Bounded Resources & Clean Shutdown:** Socket count (`32`), linear memory (`128 MiB` via `wasmtime::StoreLimitsBuilder`), TCP connect timeout (`10 s`), `tcp_write` (`256 KiB`), `fd_write` (`64` iovecs), and datagram sizes (`2048 B`) are strictly enforced, and per-store Wasmtime epoch interruption (`epoch_deadline_callback`) guarantees `net.wasm` stops promptly when leaving LAN.

---

## 5. Acceptance Gates

### Phase 1 (`feature/lan-clipboard-address`)
- Focused Rust tests pass for `LanDirectConnectLayout`, `LanService::lan_share_address`, clipboard paste sanitization, and i18n keys.
- Desktop playtest confirms **Copy Address** copies the host address without rendering it onscreen and **From Clipboard** populates the Direct Connect edit box cleanly.
- Non-clipboard targets (`wasm32`, `android`) compile cleanly with both controls hidden.
- Independent read-only critic review passes with no unresolved findings.

### Phase 2 (`feature/wasm-net-transport`)
- Day-1 Go `wasip1/wasm` compilation spike confirms `tailscale/tailcat` viability (or documents exact required build-tag shims) before freezing `vera:net@1.0`.
- Offline CI integration test with a synthetic loopback `net.wasm` fixture proves two `LanService` instances complete Direct Connect join, lobby negotiation, and match startup over `10.200.0.0/16` virtual endpoints without internet access.
- Consent gating, SHA-256 invalidation, loopback denial, and clean worker shutdown on leave/drop are unit-tested.
- Hardened macOS build (Wasmtime Pulley backend) loads and executes `net.wasm` without JIT entitlements.
- Independent read-only critic review passes.

### Phase 3 (`Mods/tailcat/`)
- `Mods/tailcat/` builds reproducibly into `net.wasm` and passes mod verification checks.
- Two VERA20K clients on separate networks host (`Network → New` → **Copy Address**) and join (`Network → Direct Connect` → **From Clipboard** + **Connect using Tailcat**) and complete a synchronized multiplayer match (first over DERP in Milestone 3a, then upgrading to direct P2P UDP in Milestone 3b).
- Stacking `Mods/tailcat` with `Mods/dogs-of-war` in Multi-Mod Mode starts cleanly with matching rules digests.
- Neither host nor client ever prints the Tailcat address onscreen or into visible chat.
