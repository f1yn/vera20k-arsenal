# Vera20K Arsenal

**Flynn's VERA20K Mod Arsenal** — Made by Flynn ([`@f1yn`](https://github.com/f1yn)).

Deterministic local rollup mod combining a locally converted **Red Alert 2 DeeZire v8.0** (freeware; rights reserved by DeeZire) with Flynn's custom VERA20K mods into one playable mod folder.

Because VERA20K mounts one mod at a time, this optional installer assembles every mod declared in [pack.toml](pack.toml) into `Mods/vera20k-arsenal/` locally with zero asset redistribution. Generated files stay local and are ignored by Git.

## Included Mods

| Order | Mod | Role |
| --- | --- | --- |
| Base | [DeeZire 20K](../deezire20K/) | Locally converted *Red Alert 2 DeeZire v8.0* (required base; freeware, rights reserved by DeeZire) |
| 1 | [Dogs of War](../dogs-of-war/) | Layered delta rules/art, custom cameos/palettes, strings, and sandboxed `rules.wasm` |

## Quick Start

### 1. Prepare DeeZire 20K locally (required)

Follow [deezire20K/README.md](../deezire20K/README.md) and run:

```sh
python3 Mods/deezire20K/scripts/deezire_compat.py
```

### 2. Assemble the rollup

```sh
python3 Mods/vera20k-arsenal/install.py
```

The installer is deterministic and idempotent — re-run it whenever an included mod updates or a new `[[layers]]` entry is added to [pack.toml](pack.toml).

### 3. Play

Open **Options → Mods**, select **Vera20K Arsenal**, and click **Use This Mod** (or launch with `vera20k --mod vera20k-arsenal`).

## Documentation

- [docs/canon.md](docs/canon.md) — Rollup composition contract, base/layer boundaries, cross-mod notes, and acceptance gates.

## License

The rollup recipe, documentation, and installer in this directory are licensed under the [MIT License](LICENSE). Composed mods retain their own licenses and terms (e.g. `MPL-2.0` for [Dogs of War](../dogs-of-war/); `GPL-3.0` for [DeeZire 20K](../deezire20K/) scripts; original *Red Alert 2 DeeZire v8.0* assets are freeware with all rights reserved by DeeZire).
