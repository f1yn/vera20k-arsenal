# Vera20K Arsenal — Rollup Canon

## 1. Purpose

**Vera20K Arsenal** (*Flynn's VERA20K Mod Arsenal*, by [`@f1yn`](https://github.com/f1yn)) is a deterministic local rollup mod for VERA20K. Because VERA20K mounts one mod folder per session, `Mods/vera20k-arsenal/` composes the repository's base conversion and layered native mods into a single playable mod directory on disk.

- **Display title:** `Vera20K Arsenal` (compact so VERA20K's main menu banner never compresses).
- **Zero redistribution:** Only `LICENSE`, `README.md`, `docs/`, `pack.toml`, `install.py`, and `.gitignore` are tracked in Git. All assembled `.mix`, `.csf`, INI, cameo, palette, and Wasm payload files are generated locally and gitignored.
- **Required base:** `deezire20K` (locally converted *Red Alert 2 DeeZire v8.0*; freeware, all original rights reserved by DeeZire). `install.py` fails with setup guidance if `deezire20K` has not been prepared locally.

---

## 2. Composition Contract

`install.py` delegates assembly to `Mods/tools/vera_tools/compose_rollup.py` using [pack.toml](../pack.toml), then applies `splash_tidy()` locally inside `install.py`:

1. **Base layer (`[base]`):** Copies `deezire20K`'s prepared runtime files (`rulesmd.ini`, `artmd.ini`, `aimd.ini`, `soundmd.ini`, `evamd.ini`, `ra2md.csf`, theater/mode INIs, `.mix` archives) without modifying `Mods/deezire20K/`.
2. **Delta layers (`[[layers]]`):** Copies each layered mod's delta INIs and prefixed assets in declared order and generates `arsenal-rules.ini` and `arsenal-art.ini` using `[$Include]` (`1=rulesmd.ini` resolves to the rollup's loose DeeZire copy, followed by each layer's delta).
3. **Metadata & strings:**
   - Generates `mod.ini` from `[pack]` metadata, `[Files]` pointing to `arsenal-rules.ini`/`arsenal-art.ini`, and the union of all layers' `[Extensions]` (`Ares=yes`, `Phobos=yes`) and `[HUD]` flags.
   - Merges `strings.ini` across layers (overriding `ra2md.csf` key-by-key without modifying `.csf` files).
   - `splash_tidy()` in `install.py` restores neutral startup splash and shell version strings (`GUI:LoadingEx=Loading...`, `GUI:Version=Version`) in the rollup's `strings.ini` so VERA20K's own active-mod banner identifies the pack cleanly.
4. **Collision & Wasm guards:**
   - Fails loudly on colliding registry slots (`[InfantryTypes]`, `[Warheads]`, etc.), colliding asset filenames with differing bytes, or conflicting `strings.ini` values.
   - Automatically unions shared `Wasm.Tags=` lists on common sections via an appended merge INI.
   - Copies a single `rules.wasm` (currently `dogs-of-war/rules.wasm`); refuses silently clobbering if 2+ layers supply `rules.wasm` until composed through a shared Rust Cargo workspace `cdylib`.
5. **Idempotency:** Generated files are recorded in `.rollup-manifest.json` (gitignored) and cleaned before each rebuild.

---

## 3. Known Cross-Mod Interactions

- **`deezire20K` + `dogs-of-war` (`Assaulter=yes`):** DeeZire's `[ADOG]` sets `Assaulter=yes`. Because `[SuperDogBase]` uses `$Inherits=ADOG`, Allied/Soviet/Yuri Super Dogs inside the rollup inherit `Assaulter=yes` alongside their `SuperDogBark` / `YuriDogPsiWave` deploy abilities, staying consistent with DeeZire's base dogs.
- **Extensions:** Enabling `Ares=yes` and `Phobos=yes` (required by `dogs-of-war`) on top of `deezire20K` is verified clean under `asset ini-expand --strict` and `vera20k --probe --mod vera20k-arsenal`.

---

## 4. Acceptance Gates

1. `python3 Mods/vera20k-arsenal/install.py` succeeds deterministically across repeated runs and fails with actionable setup instructions when `Mods/deezire20K` is missing.
2. `git status --short -uall vera20k-arsenal/` shows only tracked recipe/doc files — never generated payloads.
3. `asset ini-expand arsenal-rules.ini --mod-dir Mods/vera20k-arsenal --strict` and `arsenal-art.ini` report zero diagnostics.
4. `asset wasm-check Mods/vera20k-arsenal/rules.wasm` returns `{"ok": true}`.
5. `vera20k --probe --mod vera20k-arsenal` exits `0` with `start_probe: true`, `art_check: true`, and `mod_check: null`.
