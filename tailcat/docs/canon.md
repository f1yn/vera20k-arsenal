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
| **Phase 1** | `YuriPlanet/vera20k` (`feature/lan-clipboard-address`) | VERA20K Engine | Standalone **Copy Address** button under **Game Options** on LAN Host (`MODERN_HOST_PAGE`), **From Clipboard** button in the Direct Connect modal, and the `LanService::lan_share_address()` seam. |
| **Phase 2** | `YuriPlanet/vera20k` (`feature/wasm-net-transport`) | VERA20K Engine | Transport-agnostic `[NetTransport]` manifest support, explicit user consent, `net.wasm` worker runtime (`vera:net@1.0` + minimal WASI preview1 shim on Wasmtime 51), `10.200.0.0/16` virtual routing in `UdpIo`, `UNCOMPARED` / Multi-Mod rules isolation, and the **`Connect using <Name>`** checkbox in Direct Connect. |
| **Phase 3** | `f1yn/vera20k-arsenal` (`Mods/tailcat/`) | Self-Contained Mod | `Mods/tailcat/` packaging `mod.ini`, `LICENSE`, and `net.wasm` compiled from Go `GOOS=wasip1 GOARCH=wasm` wrapping upstream `github.com/tailscale/tailcat` (Milestone 3a: DERP-relayed WireGuard; Milestone 3b: `magicsock` direct UDP hole-punching). |

---

## 3. Settled Design Decisions

- **No Tailcat in Main App:** Tailcat code and licensing stay strictly inside `Mods/tailcat/`; VERA20K exposes only a generic Wasm transport ABI (`vera:net@1.0`).
- **Two Separate Engine Feature Branches:** Phase 1 (clipboard controls) lands independently as a low-blast-radius standalone PR; Phase 2 (Wasm net transport runtime) follows on a separate branch.
- **Direct Connect "From Clipboard" Behavior:** Pastes clipboard text into the Direct Connect input box so the user can inspect or edit before clicking **OK** (does not auto-submit).
- **Host "Copy Address" Stream Safety:** Never renders the host's IP or Tailcat address onscreen or in chat.
- **Primary `net.wasm` Build Strategy:** Compile a Go `GOOS=wasip1 GOARCH=wasm` wrapper directly around upstream `github.com/tailscale/tailcat` (using Go 1.24+ `//go:wasmimport` and `//go:wasmexport`), backed by `vera:net@1.0` socket imports and a minimal WASI preview1 runtime shim (clock, CSPRNG, bounded log only — zero filesystem/env/exec).
- **Deterministic Sandbox Isolation:** `rules.wasm` and `ui.wasm` are untouched. `net.wasm` runs on an I/O worker thread, is never hashed into match state or replays, and requires explicit per-mod SHA-256 user consent before making network calls.
- **Transport-Neutral Rules Digest:** `net.wasm` is listed in `UNCOMPARED` (`src/app/mod_files.rs`), so transport mods do not trigger gameplay rules mismatches across peers.

### Open Decisions to Finalize Before Implementation

1. **Phase 1 default address format:** Primary local IPv4 (falling back to IPv6 on IPv6-only hosts), omitting `:1234` on the default LAN port.
2. **Phase 1 "From Clipboard" button placement:** Left-aligned directly under the Direct Connect address input (`y = 68` DLU, leaving `y = 88..120` for Phase 3's transport checkbox), vs. inline to the right of the input.
3. **Phase 3 auto-tick on paste:** Whether clicking **From Clipboard** with a string matching `[NetTransport] AddressPrefix=` (e.g. `tc`) automatically checks **`Connect using Tailcat`** (still editable before clicking **OK**).
4. **Phase 2 Multi-Mod conflict policy:** Whether enabling two mods that both declare `[NetTransport]` refuses startup with an explicit conflict error (recommended) or lets the highest-precedence layer win.

---

## 4. Security & Trust Invariants

1. **Explicit User Consent:** A mod carrying `[NetTransport]` cannot open sockets or execute `net.wasm` until the player explicitly approves `(mod_folder, sha256(net.wasm))`; changing `net.wasm` invalidates prior consent.
2. **No Host OS Escape:** `net.wasm` receives zero filesystem, environment, argument, or subprocess capabilities. WASI preview1 exposes only clock, CSPRNG, timer polling, and bounded stdout/stderr logging.
3. **No Loopback Probing by Default:** Outbound `vera:net@1.0` UDP/TCP dials reject loopback destinations (`127.0.0.0/8`, `::1`) unless an explicit developer/test flag is set; game datagrams travel exclusively across the explicit `game_deliver_datagram` / `game_poll_outbound` ABI.
4. **Bounded Resources & Clean Shutdown:** Socket count, linear memory, and datagram sizes are strictly capped, and Wasmtime epoch interruption guarantees `net.wasm` stops promptly when leaving LAN.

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
