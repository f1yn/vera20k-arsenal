# Tailcat Network Transport — Documentation (`docs`)

Source-of-truth design and engineering documentation for the **Tailcat** mod (`Mods/tailcat`), a self-contained VERA20K network transport mod wrapping [`github.com/tailscale/tailcat`](https://github.com/tailscale/tailcat) as a sandboxed Wasm transport module (`net.wasm`), together with its prerequisite VERA20K engine surface (`feature/mod-net-surface-and-lan-ux`).

## Documents

- [canon.md](canon.md) — Canonical product requirements, scope and non-goals, three-phase architecture split, settled decisions, security invariants, and acceptance gates.
- [hld.md](hld.md) — High-Level Design (HLD): system architecture, UI and transport flows, `vera:net@1.0` + minimal WASI preview1 capability model, virtual IPv4 datagram bridge, Go `wasip1/wasm` wrapping strategy, Multi-Mod isolation, and risk register.
- [spec.md](spec.md) — Engineering specification: `Mods/tailcat/` layout, `mod.ini` `[NetTransport]` schema, VERA20K Phase 1 & Phase 2 touchpoints, `vera:net@1.0` ABI contract, build pipeline, licensing, and verification checks.
