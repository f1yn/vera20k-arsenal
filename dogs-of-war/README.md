# Dogs of War

**Dogs of War** is a native VERA20K mod for *Command & Conquer: Red Alert 2 — Yuri's Revenge* that enables full 3-tier veterancy on base Attack Dogs and introduces Tier-3 Battle Lab **Super Dogs** for Allies, Soviets, and Yuri.

## Overview

- **Promotable Base Attack Dogs:** Allied (`ADOG`) and Soviet (`DOG`) Attack Dogs promote from Rookie → Veteran (1 chevron) → Elite (3 chevrons).
- **Tier-3 Super Dogs (`SADOG`, `SDOG`, `SYDOG`):**
  - Unlocked at each faction's Barracks once its Battle Lab (`GATECH`, `NATECH`, `YATECH`) is built.
  - Baseline combat stats (`Strength=300`, `Speed=9`, `Damage=33`, `ROF=18`) with ramping Ares self-healing (`+2` / `+4` / `+6 HP` per 14 frames across Rookie / Veteran / Elite).
  - Cost `$1000` with Ares `BuildTime.Cost=600` (`3×` base dog training time).
- **Faction Deploy Abilities (Press `D`):**
  - **Allied & Soviet Super Dogs (`SuperDogBark`):** Sonic Disruption Bark (`5.5`-cell disruption radius / `CellSpread=5`, `Anim=RING` white pulse, terrain ripple, local ground shake, `DeploySound=DogSelect` + `Report=DogAttack` layered bark) via `rules.wasm` (`superDogBlast` + `DeployAllowed` re-deploy lock) that ungarrisons enemy-occupied buildings and bunkers (`NATBNK`, `YABNK`, civilian structures), forces deployed enemy infantry and simple-deployer vehicles (`SCHP`) to undeploy and holds them out of deploy stance for `150` frames, and deals minor stackable tremor damage to enemy vehicles (`Damage=45`, `100%/90%/80%` vs light/medium/heavy armor, `0%` vs infantry/buildings), while sparing Construction Yards/MCVs, Bio Reactors, and friendlies.
  - **Yuri Super Dog (`YuriDogPsiWave`):** Psychic Blast (`3`-cell radius, `250` damage vs infantry) that deducts an exact `33%` max-HP psionic recoil (`yuriDogRecoil` in `rules.wasm`) across all veterancy ranks.
- **INI Toggles (`dogs-of-war-rules.ini`):**
  - **Yuri Base Attack Dog (`[YBASEDOG]`):** Disabled by default (`TechLevel=-1`) so Yuri Super Dog is preferred; set `TechLevel=2` to enable at `YABRCK`.
  - **Battle Lab Replacement Mode:** Additive unlock is active by default; uncomment the `Prerequisite.Negative=` lines on `[ADOG]`/`[DOG]` (and `TeamMember.ConsideredAs=` on `[SADOG]`/`[SDOG]`) to replace base dogs while the Battle Lab stands.

## Verification

```sh
python3 scripts/verify_mod.py
```

See [docs-of-war/canon.md](docs-of-war/canon.md), [docs-of-war/super-dogs.md](docs-of-war/super-dogs.md), and [docs-of-war/spec.md](docs-of-war/spec.md) for the complete canon, per-faction mechanics, and engineering specification.

## License

Licensed under the [Mozilla Public License 2.0](LICENSE) (`MPL-2.0`). Requires your own copy of *Command & Conquer: Red Alert 2 — Yuri's Revenge*; no retail game assets are distributed.
