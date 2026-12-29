# Tailcat Network Transport

**Tailcat** (`Mods/tailcat`) is a self-contained VERA20K network transport mod that enables control-plane-free, WireGuard-encrypted peer-to-peer LAN hosting and joining over [`github.com/tailscale/tailcat`](https://github.com/tailscale/tailcat) without embedding Tailcat in the VERA20K engine binary.

> [!NOTE]
> Requires a VERA20K build carrying the `vera:net@1.0` `[NetTransport]` host surface (`Copy Address`, `From Clipboard`, and pluggable Wasm network transports).

## Overview

- **Zero gameplay changes:** Contains no INI rules, art, or simulation modules (`net.wasm` is excluded from `multiplayer_rules_digest`), so it works standalone with vanilla *Yuri's Revenge* or stacked alongside gameplay mods via Multi-Mod Mode.
- **Stream-safe host address copy (`Network → New`):** When Tailcat finishes bootstrapping, room chat logs a local-only ready notice. Clicking **Copy Address** under **Game Options** copies the room's opaque Tailcat address (`tc...`) to the clipboard and confirms in chat — the address is never displayed onscreen or in chat.
- **Clipboard-assisted Direct Connect (`Network → Direct Connect`):** Clicking **From Clipboard** pastes the clipboard text into the input field for review and automatically ticks **Connect using Tailcat** when the address starts with `tc`.
- **Sandboxed Wasm runtime:** Compiled to Go `GOOS=wasip1 GOARCH=wasm` and executed on a dedicated worker thread via Wasmtime 51 (`pulley64` on hardened macOS) with zero filesystem, env, or subprocess access and loopback destinations blocked by default.

## Building `net.wasm`

Requires Go `1.27.4+` (auto-selected via `go.mod`).

```sh
./Mods/tailcat/src/build.sh
```

`build.sh` compiles the Go `wasip1` reactor (`build/net.wasm`) and automatically stages it to `Mods/tailcat/net.wasm`.

## Verification & Simulated E2E

1. **Manifest & Wasm ABI audit:**
   ```sh
   python3 Mods/tailcat/scripts/verify_mod.py
   ```
   Validates `mod.ini`, audits `net.wasm` imports against the strict `vera:net@1.0` + minimal WASI allowlist, and checks all required `vera_net_*` exports.

2. **Simulated two-peer VERA20K E2E test** (mock VERA20K UDP `1234`/`1236` host & client over real Tailcat DERP + WireGuard — verifies peer-IP normalization, bidirectional chat, and a 64-packet map burst):
   ```sh
   (cd Mods/tailcat/src && go test -v -count=1 -mod=vendor -run TestSimulatedVERA20kE2E .)
   ```

## Documentation

- [docs/canon.md](docs/canon.md) — Canonical requirements, scope, three-phase split, security invariants, and acceptance gates.
- [docs/hld.md](docs/hld.md) — High-level design, UI/transport sequence flows, `vera:net@1.0` capability model, and risk register.
- [docs/spec.md](docs/spec.md) — Engineering specification, `[NetTransport]` manifest schema, ABI contract, and verification suite.

## Privacy & Licensing

- By default, Tailcat uses Tailscale's public rate-limited DERP relay map (`https://tailcat.dev/derpmap.json`) for initial rendezvous and relay fallback.
- Mod wrapper is licensed under the **MIT License** and wraps [`github.com/tailscale/tailcat`](https://github.com/tailscale/tailcat) under the **BSD 3-Clause License** (see [LICENSE](LICENSE)). No retail EA/Westwood assets are distributed.
