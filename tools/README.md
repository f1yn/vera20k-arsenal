# VERA20K Arsenal Tools

Shared modding utilities localized in `Mods/tools/` and managed with `uv` (`pyproject.toml` + `uv.lock`).

## `generate_icon`

Turns any artwork image into an authentic *Red Alert 2 / Yuri's Revenge* sidebar cameo PNG compatible with VERA20K's `CameoPicture=` (`60×48` 1× by default, or `120×96` 2× with `--2x`).

- Exact 5px Westwood cameo bitmap font (`A–Z`, `0–9`, common punctuation) with the retail 5-row vertical white-to-silver gradient and 1px right-side drop shadow
- 1-line (rows `41–47`) or 2-line (rows `35–47`) darkened bottom label strip
- Subtle 1px Westwood edge bevel (`--no-bevel` to disable)
- Exact 12-pixel transparent rounded-corner mask (`--no-corners` to disable)

### Usage

```sh
# Directly via the wrapper script (outputs crisp 60x48 1x PNG by default)
./Mods/tools/generate_icon ./source.png --label "SUPER DOG"

# Two-line label, square corners, optional 2x (120x96)
./Mods/tools/generate_icon ./source.png --label "SUPER\nDOG" --no-corners --2x

# Or via uv run directly
uv run --project Mods/tools generate_icon ./source.png -o ./superdog_allied.png --label "SUPER DOG"
```

### Options

| Flag | Default | Description |
| --- | --- | --- |
| `-o, --output PATH` | `<stem>_cameo.png` | Output PNG path |
| `-l, --label TEXT` | *(none)* | Label text (max 2 lines; supports `\n`) |
| `--2x` / `--no-2x` | `60×48` (1×) | Output `120×96` (2×) with `--2x`, or native `60×48` (1×) |
| `--no-corners` | `false` | Keep square corners (skip 12px alpha corner mask) |
| `--no-bevel` | `false` | Skip 1px edge bevel |
| `--no-bar` | `false` | Skip darkened bottom text strip |
| `--bar-opacity FLOAT` | `0.55` | Opacity of the bottom text strip (`0.0–1.0`) |
| `--fit cover\|stretch` | `cover` | Center-crop to 5:4 (`cover`) or stretch |

## `compose_rollup`

Deterministically assembles a single playable VERA20K rollup mod folder from a `pack.toml` manifest combining a base mod (such as `deezire20K`) and one or more layered delta mods (such as `dogs-of-war`).

- Pure Python 3.11+ standard library (zero third-party dependencies required to run)
- Validates required base mod files, registry slot collisions (`[InfantryTypes]`, `[Warheads]`, etc.), asset filename collisions, duplicate `strings.ini` keys, and single-`rules.wasm` constraints
- Automatically unions `[Extensions]` flags, `strings.ini` entries, and shared `Wasm.Tags=` comma-lists across layers
- Tracks generated files in `.rollup-manifest.json` so re-runs are clean and idempotent

No `pack.toml` rollup mod is currently shipped in this repository; the tool is retained for optional on-disk rollups. For playing several installed mods together, use VERA20K's experimental [Multi-Mod Mode](https://github.com/YuriPlanet/vera20k/blob/main/docs/en/multi-mod-mode.md) instead.

### Usage

```sh
./Mods/tools/compose_rollup <path-to-pack-folder>
# Or dry-run validation only:
./Mods/tools/compose_rollup <path-to-pack-folder> --dry-run
```

## `vera-reveal`

Interactive, graph-first **Software Topography & HLD Architecture Workbench** for [YuriPlanet/vera20k](https://github.com/YuriPlanet/vera20k) (`vinext`, Web Worker CSR graph engine, **WebGL2**, off-thread **ELK.js**, and colocated **vBEM SCSS**).

- **Live deployment:** [vera-reveal.flyn.workers.dev](https://vera-reveal.flyn.workers.dev) (static Cloudflare Workers Free build; commit-pinned GitHub raw source windows)
- **Views & layouts:** C1–C4 **HLD Subgraph** (defaults to C1) with pluggable ELK layouts (`Layered`, `Stress`, `Radial`, `Force`, `Compact`), virtual grouping (`Hierarchy`, deterministic Louvain `Clusters`, `Cut-Plane` swimlanes, `Seam Roles`), density/routing controls (`Ortho` / `Poly`), and **WebGL2 Macro Topography**
- **Analysis & sharing:** `⌘K` BM25 + structural salience search, **Import PR BR** mixed-resolution blast-radius slicer (Markdown, compact crate/subsystem fallback, JSON, plain `.rs` paths), **Cut-Plane** & **Why-Path** workbenches, **zero-dep Rust syntax highlighting**, SHA-free semantic deep-link URLs, and **unlimited-default** Harness Atlas Packet exports (opt-in `4K–60K` budget slider)
- **Polish:** official VERA20K `Noto Sans` font (SIL OFL 1.1), Dark & Light blueprint themes, and full `EN / 中文` localization

### Quick Start

```sh
npm --prefix tools/vera-reveal install
make -C tools/vera-reveal export-local
npm --prefix tools/vera-reveal run dev
```

See [vera-reveal/README.md](vera-reveal/README.md) for LAN testing, `Makefile` verification gates (`make -C tools/vera-reveal check-all`), Cloudflare deployment, and documentation links.
