# VERA Reveal

**VERA Reveal** is a high-performance, graph-first **Software Topography & HLD Architecture Workbench** for [YuriPlanet/vera20k](https://github.com/YuriPlanet/vera20k) (`$VERA20K_ROOT`), built on `vinext`, a Web Worker CSR graph engine, **WebGL2**, **off-thread ELK.js**, and colocated **vBEM SCSS**.

## Prerequisites

- **Node.js 22+** and **npm 10+**
- **Python 3.12+** (stdlib only — zero pip dependencies)
- Read-only checkout of `vera20k` configured via `VERA20K_ROOT` (defaults to `../../..` when nested inside `vera20k/Mods`)

## Quick Start

```sh
# 1. Install JS dependencies
npm --prefix tools/vera-reveal install

# 2. Export deterministic static bundle from $VERA20K_ROOT (read-only)
make -C tools/vera-reveal export-local

# 3. Start local dev server + loopback-only Python bridge
npm --prefix tools/vera-reveal run dev
```

To test from a phone or tablet on your LAN while keeping `local_bridge.py` strictly on `127.0.0.1:9742`:

```sh
VERA_REVEAL_DEV_HOST=0.0.0.0 npm --prefix tools/vera-reveal run dev
```

## Verification Gates (`Makefile`)

Every multi-step check runs as one atomic command with zero shell chaining:

```sh
# Full offline gate (Python unittest, oxfmt --check, oxlint, tsc, vitest, vinext build, wrangler dry-run)
make -C tools/vera-reveal check-all

# Individual concerns
make -C tools/vera-reveal test-indexer
make -C tools/vera-reveal verify-ts
make -C tools/vera-reveal build
make -C tools/vera-reveal dry-run
```

## Deploy (Cloudflare Workers Free)

```sh
make -C tools/vera-reveal export-local
make -C tools/vera-reveal build
npx --prefix tools/vera-reveal wrangler deploy
```

Static deployments read `assets/reveal/` from `env.ASSETS` and fetch C4 Rust source windows pinned to the exact 40-char indexed `commit_sha` from `raw.githubusercontent.com`.

## Keyboard Shortcuts & Controls

- **`⌘K` / `Ctrl+K`**: Focus global BM25 + structural salience search bar (`crate:`, `sub:`, `domain:`, `guard:`, `has:va`, `kind:`).
- **`Shift + Drag`** (View A): Rectangular brush select files to isolate in View B.
- **Double-click C1/C2** (View B): Expand or collapse compound containers in-place.
- **`EN / 中文`**: Switch UI chrome language (code identifiers, paths, and Mermaid exports remain canonical).
- **Export Packet**: Generate a deterministic, token-budgeted **Harness Atlas Packet** (`.md`) ready for `.pi/plans/*.md`.

## Documentation Canon

- [docs/README.md](docs/README.md) — Overview, grounding baseline, and core principles
- [docs/hld.md](docs/hld.md) — High-Level Design, 6-operator graph algebra, and two-renderer architecture
- [docs/contracts.md](docs/contracts.md) — `VERATOP1` / `VERABM25` binary formats, Worker RPC, API surface, and colocated vBEM SCSS contract
- [docs/spec-and-invariants.md](docs/spec-and-invariants.md) — Hard invariants (`INV-01`–`INV-22`), operator math, and verification protocol
- [docs/indexer-and-coupling-plan.md](docs/indexer-and-coupling-plan.md) — Read-only 3-pass Python coupling resolver & loopback bridge
