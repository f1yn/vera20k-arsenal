# VERA20K Arsenal

A collection of community mods, zero-asset-redistribution compatibility setups, and modding tools for **[VERA20K](https://github.com/YuriPlanet/vera20k)** — the open-source *Command & Conquer: Red Alert 2 — Yuri's Revenge* engine reimplementation.

- **Parent Engine:** [YuriPlanet/vera20k](https://github.com/YuriPlanet/vera20k)
- **Official Modding Guide:** [VERA20K Modding Docs](https://github.com/YuriPlanet/vera20k/blob/main/docs/en/modding.md)

## Mods

| Name | Type | License | Description |
| --- | --- | --- | --- |
| [DeeZire 20K](deezire20K/) | Conversion | [GPL-3.0](deezire20K/LICENSE) | Local compatibility setup and deterministic normalizer for running *Red Alert 2 DeeZire v8.0* in VERA20K (transforms a user-supplied copy locally; no game or mod assets bundled). |

### Mod Types

- **Native**: Built specifically for VERA20K (including VERA20K-native features or sandboxed Wasm modules).
- **Conversion**: Compatibility ports, normalizers, or adaptation setups for running existing *Red Alert 2* / *Yuri's Revenge* mods in VERA20K.
- **Basic**: Lightweight INI, rules, or data-only mods.

## Tools

Shared VERA20K utilities and modding tools will be listed here as they are added. Existing compatibility and verification tooling currently lives alongside its target mod (for example, [deezire20K/scripts/](deezire20K/scripts/)).

## Quick Start

1. Clone this repository into your [VERA20K](https://github.com/YuriPlanet/vera20k) installation as `Mods` (or copy individual mod directories into your existing `Mods/` folder):
   ```sh
   git clone https://github.com/f1yn/vera20k-arsenal.git Mods
   ```
2. If a mod is a **Conversion** or compatibility setup (such as [DeeZire 20K](deezire20K/)), follow its subdirectory `README.md` to prepare your local copy.
3. Launch VERA20K, open **Options → Mods**, select the mod, and click **Use This Mod**.
4. Select **No mod** at any time to return to the unmodded game. Your original game files are never modified.

## Licensing & Legal

Root repository files are licensed under the [MIT License](LICENSE), while individual mods carry their own licenses (GPL-3.0, MPL-2.0, etc.). These mods are compliant with [VERA20K](https://github.com/YuriPlanet/vera20k), Electronic Arts, and original mod author terms (no retail or third-party assets are redistributed) — see [LEGAL.md](LEGAL.md) for more details.
