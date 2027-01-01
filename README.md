# VERA20K Arsenal

Custom mods, zero-asset-redistribution compatibility setups, and shared modding tools for **[VERA20K](https://github.com/YuriPlanet/vera20k)** — the open-source _Command & Conquer: Red Alert 2 — Yuri's Revenge_ engine reimplementation.

- **Parent Engine:** [YuriPlanet/vera20k](https://github.com/YuriPlanet/vera20k)
- **Official Modding Guide:** [VERA20K Modding Docs](https://github.com/YuriPlanet/vera20k/blob/main/docs/en/modding.md)
- **Mod Mixing:** [VERA20K Mod Mixing Docs](https://github.com/YuriPlanet/vera20k/blob/main/docs/en/modding.md#mix-mods) ([technical reference](https://github.com/YuriPlanet/vera20k/blob/main/docs/en/multi-mod-mode.md))

## Mods

| Name | Type | License | Description |
| --- | --- | --- | --- |
| [Dogs of War](dogs-of-war/) | Native | [MPL-2.0](dogs-of-war/LICENSE) | Enables 3-tier veterancy on base Attack Dogs and adds Tier-3 Battle Lab Super Dogs for Allies, Soviets, and Yuri with custom cameos, Ares palettes, and sandboxed Wasm abilities. |
| [Tailcat](tailcat/) | Network Transport | [MIT / BSD-3-Clause](tailcat/LICENSE) | Self-contained Wasm network transport (`net.wasm`) wrapping [`github.com/tailscale/tailcat`](https://github.com/tailscale/tailcat) for control-plane-free WireGuard P2P LAN hosting and Direct Connect. |
| [DeeZire 20K](deezire20K/) | Conversion | [GPL-3.0](deezire20K/LICENSE) | Local compatibility setup and deterministic normalizer for running _Red Alert 2 DeeZire v8.0_ in VERA20K (transforms a user-supplied copy locally; no game or mod assets bundled). |

### Mod Types

- **Native**: Built specifically for VERA20K (including VERA20K-native features, layered `[$Include]` deltas, and sandboxed Wasm modules). Ready to play directly after cloning.
- **Network Transport**: Supplies a self-contained `net.wasm` plugin declared via `[NetTransport]` in `mod.ini` for VERA20K's `vera:net@1.0` transport surface. Excluded from gameplay rules digests so it works standalone or stacked via Mod Mixing.
- **Conversion**: Compatibility ports, normalizers, or adaptation setups for running existing _Red Alert 2_ / _Yuri's Revenge_ mods in VERA20K from a user-supplied local download.
- **Basic**: Lightweight INI, rules, or data-only mods.

## Tools

Shared utilities live in [tools/](tools/) (see [tools/README.md](tools/README.md)):

| Tool | Description |
| --- | --- |
| [`generate_icon`](tools/README.md#generate_icon) | Generates authentic `60×48` (or optional `120×96` 2×) Westwood-style sidebar cameo PNGs with exact 5px cameo lettering, edge bevel, and rounded corners (`uv`-managed in `tools/uv.lock`). |
| [`compose_rollup`](tools/README.md#compose_rollup) | Pure-Python deterministic rollup builder that composes a `pack.toml` base + delta layers into one playable VERA20K mod with collision checks and `strings.ini`/`[Extensions]` merging. Retained for optional on-disk rollups; not currently used by any mod in this repository. |
| [`vera-reveal`](tools/vera-reveal/) | Graph-first **Software Topography & HLD Architecture Workbench** for VERA20K (`vinext`, WebGL2, off-thread ELK.js, Rust syntax highlighting, PR Blast Radius slicing, Cut-Plane workbench, and unlimited-default Atlas Packets). Live demo: [vera-reveal.flyn.workers.dev](https://vera-reveal.flyn.workers.dev) · [overview](tools/README.md#vera-reveal). |

Mod-specific scripts live alongside their target mod ([deezire20K/scripts/](deezire20K/scripts/) and [dogs-of-war/scripts/](dogs-of-war/scripts/)).

## Quick Start

1. Clone this repository into your [VERA20K](https://github.com/YuriPlanet/vera20k) installation as `Mods` (or copy individual mod directories into your existing `Mods/` folder):
   ```sh
   git clone https://github.com/f1yn/vera20k-arsenal.git Mods
   ```
2. Choose how you want to play:
   - **Standalone Native mods** (such as [Dogs of War](dogs-of-war/)): ready to use immediately — no extra setup required.
   - **Conversion mods** (such as [DeeZire 20K](deezire20K/)): follow the mod's `README.md` to prepare your local download first (`python3 Mods/deezire20K/scripts/deezire_compat.py`).
3. Launch VERA20K, open **Options → Mods**, select a mod, and click **Use This Mod**.
   - To combine several installed mods (for example [DeeZire 20K](deezire20K/) plus [Dogs of War](dogs-of-war/)) in a chosen load order without building an on-disk rollup, use VERA20K's [Mod Mixing](https://github.com/YuriPlanet/vera20k/blob/main/docs/en/modding.md#mix-mods) directly in **Options → Mods**.
4. Select **No mod** at any time to return to the unmodded game. Your original game files are never modified.

## Licensing & Legal

Root repository files and shared tools are licensed under the [MIT License](LICENSE), while each mod carries its own license ([MPL-2.0](dogs-of-war/LICENSE) for [Dogs of War](dogs-of-war/), [MIT / BSD-3-Clause](tailcat/LICENSE) for [Tailcat](tailcat/), and [GPL-3.0](deezire20K/LICENSE) for [DeeZire 20K](deezire20K/)). Original _Red Alert 2 DeeZire v8.0_ assets remain freeware with all rights reserved by DeeZire. No retail EA/Westwood or third-party mod assets are redistributed — see [LEGAL.md](LEGAL.md) for full details.
