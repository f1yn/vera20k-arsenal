# Tailcat Network Transport — Engineering Specification (`spec.md`)

**Target Engine:** VERA20K (`feature/mod-net-surface-and-lan-ux`)
**Mod Directory:** `Mods/tailcat/`
**Mod Type:** Network Transport (`mod.ini` `[NetTransport]` + `net.wasm`)

---

## 1. Target File Layout (`Mods/tailcat/`)

```text
Mods/tailcat/
├── .gitignore              # Ignores net.wasm, src/build/, src/vendor/, .DS_Store
├── LICENSE                 # MIT (mod wrapper) + Tailscale BSD-3-Clause notice
├── README.md               # Installation, usage, build, E2E verification, DERP/privacy notes
├── mod.ini                 # VERA20K manifest ([Mod] + [NetTransport])
├── net.wasm                # Compiled Go wasip1/wasm reactor (gitignored; built by build.sh & CI)
├── docs/
│   ├── README.md
│   ├── canon.md
│   ├── hld.md
│   └── spec.md             # This specification
├── src/                    # Go wasip1/wasm source wrapping github.com/tailscale/tailcat
│   ├── go.mod
│   ├── go.sum
│   ├── main.go             # //go:wasmexport lifecycle + per-peer 10.200.0.N UDP mux + x509roots
│   ├── netshim.go          # //go:wasmimport vera:net@1.0 TCP/HTTP/netns dialer adapters
│   ├── e2e_test.go         # Simulated two-peer VERA20K E2E test over real Tailcat
│   ├── shims/
│   │   ├── pprof_wasip1.go # tsweb wasip1 compile stub
│   │   └── netns_wasip1.go # netns/derphttp dialer hook routing through vera:net@1.0
│   └── build.sh            # Reproducible GOOS=wasip1 GOARCH=wasm -buildmode=c-shared build script
└── scripts/
    └── verify_mod.py       # Manifest, net.wasm import/export audit, and git hygiene checks
```

---

## 2. Manifest (`mod.ini`)

```ini
[Mod]
Name=Tailcat
Version=0.2.0
Author=Flynn (https://github.com/f1yn)
About=Control-plane-free WireGuard P2P LAN hosting and Direct Connect via Tailcat.
Terms=Mod wrapper licensed under MIT; wraps github.com/tailscale/tailcat (BSD-3-Clause; see LICENSE). Uses Tailscale's public DERP map by default unless configured otherwise.

[NetTransport]
Module=net.wasm
Name=Tailcat
AddressPrefix=tc
```

### Manifest Validation Rules (`src/assets/mod_definition.rs`)

| Key | Required | Validation |
| --- | --- | --- |
| `Module` | Yes | Plain ASCII basename ending in `.wasm` (no path separators, `..`, or wildcards), must exist in the mod root. |
| `Name` | Yes | Non-empty UTF-8 display label, max 32 chars (used in `Connect using {name}`). |
| `AddressPrefix` | No | Optional ASCII prefix, max 16 chars (hint for optional auto-tick on clipboard paste). |

Unknown keys in `[NetTransport]` are rejected at manifest parse time (matching `[Extensions]` strictness).

---

## 3. Phase 1 Engine Touchpoints (`feature/lan-clipboard-address`)

| File | Change |
| --- | --- |
| `src/ui/multiplayer_setup.rs` | Define `pub const COPY_ADDRESS: u16 = 0x7F25;` and `SetupAction::CopyAddress`. Add `COPY_ADDRESS` button to `MODERN_HOST_PAGE` at `dlu_top = 234` (directly beneath `GAME_OPTIONS` at `205`), gated on `CLIPBOARD_SUPPORTED`. |
| `src/app/shell_network_setup/actions.rs` | Handle `SetupAction::CopyAddress`: query `lan_service.lan_share_address()`, write via `platform.clipboard.copy_text(&addr)`, append local-only room chat notice (`VERA:AddressCopied` or `VERA:ClipboardUnavailable`). Never include the address in UI/chat text. |
| `src/app/lan_service.rs` | Add `pub fn lan_share_address(&self) -> Option<String>` (primary outbound IPv4 route probe with IPv6/loopback fallback; appends `:<port>` only when bound port `!= DEFAULT_LAN_PORT`). |
| `src/ui/shell/modal.rs` | Extend `LanDirectConnectLayout` with `pub from_clipboard: RectPx` at `child_window(34, 68, 83, 15)` (scaled via `scaled_rects!`). |
| `src/app/shell_lan.rs` | Add `DIRECT_CONNECT_FROM_CLIPBOARD` button to `direct_connect_spec()` (when `CLIPBOARD_SUPPORTED`), sync its rect in `sync_gui`, and on click paste the trimmed first non-empty line (capped at 2048 bytes) from `platform.clipboard.text()` into `DIRECT_CONNECT_ADDRESS` while keeping focus on the edit box (preserving `pub fn input`'s signature via `input_with_clipboard`). |
| `src/i18n/vera20k.en.ini` | Add `VERA:CopyAddress`, `VERA:CopyAddressTooltip`, `VERA:AddressCopied`, `VERA:ClipboardUnavailable`, `VERA:FromClipboard`, `VERA:FromClipboardTooltip`. |

---

## 4. Phase 2 Engine Touchpoints (`feature/mod-net-surface-and-lan-ux`)

| Area | Files / Crates | Responsibility |
| --- | --- | --- |
| Manifest & Multi-Mod | `src/assets/mod_definition.rs`, `src/app/mod_files.rs`, `src/app/mod_additions.rs`, `src/app/multi_mod.rs` | Parse `[NetTransport]`, add `NET.WASM` to `UNCOMPARED`, skip map-addition misclassification, carry/validate `[NetTransport]` in Multi-Mod stacks (refusing >1 transport mod and verifying pure transport mods have no loose gameplay files). |
| Wasm Net Runtime | `crates/wasm-net` | Wasmtime 51 (`cranelift` / macOS `pulley64`) instance with in-process compiled module cache, `StoreLimitsBuilder` memory cap (`128 MiB`), per-store `epoch_deadline_callback` shutdown, OS CSPRNG (`getrandom`), DNS-validated loopback/unspecified denial, minimal `wasi_snapshot_preview1` + safe no-fs stubs, and `vera:net@1.0` host socket & datagram bridge (`NetTransportIo`). |
| Virtual UDP Bridge & LAN Routing | `src/net/udp.rs`, `src/app/lan_service.rs`, `src/app/lan_service/{lobby,setup_room,loading}.rs` | Direct `UdpIo` ↔ `NetTransportIo` (`VirtualTransportIo`) bridge for `10.200.0.0/16` (falling through to OS UDP when detached), `same_lan_route` isolation between real IPv4 and virtual peers, non-broadcast unicast `GameQuery` and loading progress, stream-safe ready/error notices, and no LAN-IP fallback on transport load failure. |
| Direct Connect Toggle | `src/ui/shell/modal.rs`, `src/app/shell_lan.rs`, `src/app/frontend/online_shell_render/lan_lobby.rs`, `src/i18n/vera20k.en.ini` | Add `use_transport: RectPx` checkbox (`Connect using {name}`) at `child_window(138, 69, 130, 14)` (aligned with `From Clipboard` and bound to the right edge of the input), auto-tick on `AddressPrefix` paste, and route checked OK submissions through `connect_transport` (`45 s` timeout). |

---

## 5. `vera:net@1.0` ABI Contract

All integer error returns use negative errno-style codes (`0` or positive handle/byte count = success; `-11` = `EAGAIN`/would-block; `-22` = `EINVAL`; `-13` = `EACCES`/policy denied; `-104` = `ECONNRESET`; `-110` = `ETIMEDOUT`; `-1` = generic error).

### 5.1 Host Imports (`module = "vera:net@1.0"`)

```wat
;; UDP sockets (non-blocking, ephemeral bind, loopback denied unless debug flag)
(import "vera:net@1.0" "udp_bind"        (func (param i32 i32) (result i32)))               ;; (family: 4|6, port: 0) -> handle
(import "vera:net@1.0" "udp_local_addr"  (func (param i32 i32 i32) (result i32)))           ;; (handle, out_ptr, out_cap) -> len
(import "vera:net@1.0" "udp_send_to"     (func (param i32 i32 i32 i32 i32) (result i32)))   ;; (handle, addr_ptr, addr_len, data_ptr, data_len) -> sent
(import "vera:net@1.0" "udp_recv_from"   (func (param i32 i32 i32 i32 i32) (result i32)))   ;; (handle, addr_out, addr_cap, data_out, data_cap) -> recvd
(import "vera:net@1.0" "udp_close"       (func (param i32) (result i32)))

;; Outbound TCP / TLS streams (non-blocking; use_tls=1 uses host rustls + verified roots)
(import "vera:net@1.0" "tcp_connect"     (func (param i32 i32 i32 i32) (result i32)))       ;; (host_ptr, host_len, port, use_tls) -> handle
(import "vera:net@1.0" "tcp_poll_ready"  (func (param i32) (result i32)))                   ;; (handle) -> 0 ready | -11 pending | <0 err
(import "vera:net@1.0" "tcp_read"        (func (param i32 i32 i32) (result i32)))           ;; (handle, out_ptr, out_cap) -> n (0 = EOF)
(import "vera:net@1.0" "tcp_write"       (func (param i32 i32 i32) (result i32)))           ;; (handle, data_ptr, data_len) -> n
(import "vera:net@1.0" "tcp_close"       (func (param i32) (result i32)))

;; VERA20K game datagram plane (peer_v4 is big-endian u32 in 10.200.0.0/16)
(import "vera:net@1.0" "game_deliver_datagram" (func (param i32 i32 i32 i32 i32) (result i32))) ;; (peer_v4, src_port, dst_port, ptr, len) -> 0
(import "vera:net@1.0" "game_poll_outbound"    (func (param i32 i32 i32) (result i32)))         ;; (hdr_out[12], data_out, data_cap) -> len | -11

;; Worker sleep & host notifications
(import "vera:net@1.0" "net_wait"              (func (param i32) (result i32)))             ;; (timeout_ms) -> wake_mask
(import "vera:net@1.0" "net_set_share_address" (func (param i32 i32) (result i32)))         ;; (ptr, len) -> 0
(import "vera:net@1.0" "net_report_status"     (func (param i32 i32 i32) (result i32)))     ;; (code, msg_ptr, msg_len) -> 0
```

*`hdr_out[12]` layout for `game_poll_outbound`: `[peer_v4: u32 BE][src_port: u16 LE][dst_port: u16 LE][flags: u32 LE]`.*

### 5.2 Minimal `wasi_snapshot_preview1` Imports

- Functional runtime imports: `clock_time_get`, `random_get` (OS CSPRNG via `getrandom`), `poll_oneoff` (writes `*nevents = 0`, 1 ms sleep), `fd_write` (fd 1/2 only, max 64 iovecs, line-buffered to `log` with 4 KiB line cap), `args_sizes_get`, `args_get`, `environ_sizes_get`, `environ_get`, `sched_yield`, `proc_exit`.
- Safe no-filesystem error stubs required by Go 1.27's static `wasip1` stdlib imports (`EBADF`/`ENOENT`, zero host filesystem access): `fd_close`, `fd_fdstat_get`, `fd_fdstat_set_flags`, `fd_filestat_get`, `fd_prestat_dir_name`, `fd_prestat_get`, `fd_read`, `fd_readdir`, `fd_sync`, `path_filestat_get`, `path_open`, `path_readlink`, `path_remove_directory`, `path_rename`, `path_unlink_file`, `sock_shutdown`.
- All other WASI imports are rejected at module load time with a clear diagnostic naming the disallowed import.

### 5.3 Guest Exports (`net.wasm`)

```wat
(export "memory"                (memory 0))
(export "vera_net_alloc"        (func (param i32) (result i32)))          ;; allocate scratch bytes for host->guest strings
(export "vera_net_free"         (func (param i32 i32)))
(export "vera_net_init"         (func (result i32)))                      ;; one-time runtime init
(export "vera_net_host_start"   (func (param i32 i32) (result i32)))      ;; (primary_port, alternate_port) -> 0
(export "vera_net_connect"      (func (param i32 i32) (result i32)))      ;; (addr_ptr, addr_len) -> peer_v4 (10.200.x.y) | <0 err
(export "vera_net_poll"         (func (param i64) (result i32)))          ;; (now_ms) -> 0 | <0 fatal
(export "vera_net_stop"         (func (result i32)))                      ;; graceful teardown
```

---

## 6. Licensing & Legal Hygiene

- VERA20K (`YuriPlanet/vera20k`) remains `GPL-3.0-only` with zero Tailscale/Tailcat code or dependencies added.
- `Mods/tailcat/` ships its own [LICENSE](../LICENSE) file combining the **MIT License** for the mod wrapper with the full upstream **BSD 3-Clause License** copyright notice for `github.com/tailscale/tailcat`.
- `Mods/tailcat/README.md` clearly notes that Tailcat defaults to Tailscale's public rate-limited DERP relay map (`https://tailcat.dev/derpmap.json`) for initial rendezvous/fallback and documents how to point at a self-hosted DERP map if desired.

---

## 7. Verification Suite

1. **Phase 1 (VERA20K):**
   - `python -m tools.cargo_run -- test --lib shell_lan`
   - `python -m tools.cargo_run -- test --lib multiplayer_setup`
   - `python -m tools.cargo_run -- test --lib modal`
   - `python -m tools.cargo_run -- test --lib lan_service`
2. **Phase 2 (VERA20K):**
   - `python -m tools.cargo_run -- test -p vera20k-wasm-net` (capability enforcement, import allowlist rejection, loopback block, epoch shutdown, synthetic loopback `net.wasm` two-peer datagram exchange).
   - `python -m tools.cargo_run -- test --lib mod_definition` / `mod_files` / `multi_mod` (`[NetTransport]` parsing, `UNCOMPARED` digest invariance, Multi-Mod conflict handling).
3. **Phase 3 (`Mods/tailcat/`):**
   - `./tailcat/src/build.sh`: compiles `build/net.wasm` and auto-stages `tailcat/net.wasm`.
   - `python3 tailcat/scripts/verify_mod.py`: validates `mod.ini`, audits `net.wasm` imports/exports against the `vera:net@1.0` + minimal WASI allowlist, and checks git hygiene.
   - `(cd tailcat/src && go test -v -count=1 -mod=vendor -run TestSimulatedVERA20kE2E .)`: simulated two-peer VERA20K UDP `1234`/`1236` host & client E2E over real Tailcat DERP + WireGuard (peer-IP normalization, bidirectional chat, 64×475B map burst).
   - Two-machine live acceptance test: vanilla YR + `Mods/tailcat`, and Multi-Mod stack (`Mods/dogs-of-war` + `Mods/tailcat`), confirming stream-safe **Copy Address**, **From Clipboard** + **Connect using Tailcat**, bidirectional chat, map/INI transfer, loading progress, and synchronized lockstep match play.
