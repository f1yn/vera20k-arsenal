# Dogs of War — Mod Canon

## 1. Core Design

**Dogs of War** elevates *Yuri's Revenge* attack dogs into promotable frontline scouts and unlocks Tier-3 Battle Lab **Super Dogs** across all three factions (Allies, Soviets, and Yuri).

### Canonical Rules

1. **Promotable Base Attack Dogs (Up to Elite / 3 Chevrons)**
   - Allied (`ADOG`) and Soviet (`DOG`) Attack Dogs have `Trainable=yes`, promoting through all three *Yuri's Revenge* ranks: Rookie → Veteran (1 chevron) → Elite (3 chevrons, `[General] VeteranCap=2`).
2. **Tier-3 Battle Lab Super Dogs (`SADOG`, `SDOG`, `SYDOG`)**
   - Building a faction's Battle Lab (`GATECH`, `NATECH`, or `YATECH`) unlocks that faction's **Super Dog** at its Barracks (`GAPILE`, `NAHAND`, `YABRCK`) alongside base units (additive unlock).
   - Super Dogs start with reinforced durability (`Strength=300`), fully promoted Attack Dog combat speed and bite (`Speed=9`, `Damage=33`, `ROF=18`, `Sight=9`, `GuardRange=5`), active self-healing that ramps up at Veteran and Elite (`+2` / `+4` / `+6 HP` per 14 frames), cost **`$1000`**, and train in **`3×` the time** of a base `$200` dog (`BuildTime.Cost=600`).
   - Super Dogs are themselves `Trainable=yes` and promote through Veteran and Elite.
3. **Yuri Faction Dog Policy**
   - Stock captured-barracks Yuri dogs (`YADOG`, `YDOG`) are disabled (`TechLevel=-1`).
   - A native Yuri Base Attack Dog (`YBASEDOG`, `Prerequisite=YABRCK`, `Trainable=yes`, `CameoPicture=dog_base_yuri.png`) is defined in `dogs-of-war-rules.ini` and **disabled by default (`TechLevel=-1`)** so the **Yuri Super Dog (`SYDOG`)** after `YATECH` is Yuri's sole canine out of the box. Changing `TechLevel=-1` to `TechLevel=2` enables `YBASEDOG`.
4. **Faction-Distinct Deploy Abilities**
   - **Allied & Soviet Super Dogs (Sonic Disruption Bark):** Deploying emits a crisp white sonic pulse (`Anim=RING`), expanding terrain shockwave ripple (`Ripple.Radius=80`), local ground shake (`ShakeX/Y` + `ShakeIsLocal=yes`), vehicle rock, and layered bark audio (`DeploySound=DogSelect` + `Report=DogAttack`) that **ungarrisons enemy-occupied buildings and bunkers** (civilian structures, Battle Bunkers, Tank Bunkers), **forces deployed enemy units to undeploy** (GIs, Guardian GIs, Desolators, Yuri Clones, Siege Choppers, and simple-deployer vehicles) and **prevents them from re-deploying for `150` frames** within a `5.5`-cell radius, and deals **minor stackable tremor damage to enemy vehicles** (`Damage=45`, `CellSpread=5`, `PercentAtMax=0.5`, `100%/90%/80%` vs light/medium/heavy armor, `0%` vs infantry/buildings) so a pack of Super Dogs barking together noticeably rattles and wears down armor, while explicitly sparing Construction Yards / MCVs, Bio Reactors, Grinders, and friendlies.
   - **Yuri Super Dog (Psychic Bark):** Deploying unleashes a **Yuri Psychic Blast** (`Anim=RING1`, `Damage=250`, `CellSpread=3`, `InfDeath=6`) that vaporizes nearby enemy infantry at the cost of **exact `33%` max-HP self-damage** per activation across all ranks (`100 HP` on `300 HP`).
5. **Custom Faction Cameos**
   - Dedicated `60×48` RGBA Westwood-style cameos (`superdog_allied.png`, `superdog_soviet.png`, `superdog_yuri.png`, and `dog_base_yuri.png`) are staged at the mod root and loaded via VERA20K's `CameoPicture=`.

### Non-Goals

- Rebalancing unrelated *Yuri's Revenge* units, buildings, or superweapons.
- Modifying VERA20K engine binaries or requiring external DLL patches (`Ares.dll` / `Phobos.dll`).

---

## 2. Architecture: INI-First + Sandboxed `rules.wasm`

Dogs of War layers purely on top of the player's *Yuri's Revenge* installation via VERA20K's `mod.ini` `[Files]` + `[$Include]` directives, UTF-8 `strings.ini`, built-in **Ares** and **Phobos** extensions, and a compact zero-dependency `#![no_std]` Rust **`rules.wasm`** simulation module (`vera:sim@1.0`).

| Mechanic | Implementation Owner | Mechanism |
| --- | --- | --- |
| Rules & art delta layering | INI (`[$Include]`) | `dow-rules.ini` → `rulesmd.ini` + `dogs-of-war-rules.ini`; `dow-art.ini` → `artmd.ini` + `dogs-of-war-art.ini` |
| Unit names & tooltips | INI (`strings.ini`) | UTF-8 `[Strings]` overrides (`NAME:*`, `STT:*`) |
| Base dog promotions | INI (Stock YR) | `Trainable=yes` on `ADOG` & `DOG` |
| Super Dog baseline stats | INI (`$Inherits`) | `[SuperDogBase]` inheriting `ADOG` (`Strength=300`, `Speed=9`, bite `Damage=33`, `ROF=18`) |
| `$1000` cost + `3×` spawn time | INI (Ares) | `Cost=1000` + `BuildTime.Cost=600` |
| Ramping self-healing | INI (Ares) | `SelfHealing=yes`, `SelfHealing.Rate=0.016`, `Rookie/Veteran/EliteAmount=2/4/6` |
| Battle Lab unlock | INI (Stock YR) | Additive unlock (`Prerequisite=GAPILE,GATECH` / `NAHAND,NATECH` / `YABRCK,YATECH`); optional Ares `Prerequisite.Negative=` toggle documented in INI |
| Yuri base dog policy | INI (Stock YR) | `TechLevel=-1` on `YADOG`, `YDOG`, and `YBASEDOG` (1-line toggle to `TechLevel=2` for `YBASEDOG`) |
| Deploy animation & guard scan | INI (`artmd` / Phobos) | `[SuperDogSequence]` reusing Cheer frames `164..171`; `GuardRange=5` + `AreaGuardRange=5` |
| Allied/Soviet Disruption Bark | INI + `rules.wasm` | INI handles `DeployFire` + `Anim=RING` + `Ripple.Radius=80` + local shake + layered bark (`DeploySound=DogSelect`, `Report=DogAttack`) + minor stackable vehicle tremor damage; `rules.wasm` (`superDogBlast` + `DeployAllowed` veto) runs `Find` + `SetMission(Unload)` + 150-frame re-deploy lock on eligible enemy targets |
| Yuri Psychic Blast + `33%` recoil | INI + `rules.wasm` | INI handles `YuriDogPsiWave`/`YuriDogPsiPulse`; `rules.wasm` (`yuriDogRecoil`) deducts exact `ceil(Strength / 3)` HP regardless of rank |
| Faction cameos | INI (VERA20K) | Native `60×48` RGBA PNGs via `CameoPicture=` |
| Yuri dog palette | INI (Ares) | `Palette=ydog` (`ydog{tem,sno,urb,des,lun,ubn}.pal`) remaps `ADOG.SHP` to black-and-tan Rottweiler tones while keeping house-color remap indices `16–31` intact |

---

## 3. Settled Design Decisions

- **Additive Battle Lab Unlock:** Base `$200` Attack Dogs remain buildable after the Battle Lab is constructed so players keep affordable anti-spy screening and stock skirmish AI TaskForces targeting `DOG`/`ADOG` continue working cleanly. Commented `Prerequisite.Negative=` lines in `dogs-of-war-rules.ini` provide a ready-to-enable replacement toggle.
- **Super Dog Pricing (`$1000`) & Spawn Time (`3×`):** `Cost=1000` with `BuildTime.Cost=600` (`3 × $200` base dog build-time basis).
- **Native `60×48` Cameos:** VERA20K renders sidebar cameos onto `60×48` game pixels, so native `60×48` Lanczos-downscaled PNGs preserve maximum crispness without an extra runtime box-average pass.
- **Yuri Dog Visuals:** `SYDOG` and `YBASEDOG` render `Image=ADOG` through the custom Ares palette `Palette=ydog` (`ydog{tem,sno,urb,des,lun,ubn}.pal`), producing a dark black-and-tan Rottweiler coat with live house-color collar remapping across all six theaters.

---

## 4. Acceptance Gates

1. `python3 scripts/verify_mod.py` passes all checks:
   - All four root cameos are `60×48` RGBA PNGs.
   - `asset ini-expand dow-rules.ini --strict` and `dow-art.ini --strict` succeed with zero diagnostics.
   - `SADOG`, `SDOG`, `SYDOG`, and `YBASEDOG` resolve `Image`, `CameoPicture`, and `Sequence` cleanly.
   - `asset wasm-check rules.wasm` returns `{"ok": true}`.
2. `vera20k --probe --mod dogs-of-war` exits `0` with Ares and Phobos active and valid rules digests across skirmish modes.
3. In-game skirmish verification confirms:
   - Base `ADOG`/`DOG` promote to Veteran and Elite on infantry kills.
   - Battle Lab unlocks `SADOG`/`SDOG`/`SYDOG` with `$1000` cost, `3×` train time, and ramping self-heal.
   - `SADOG`/`SDOG` deploy ungarrisons enemy buildings/bunkers and undeploys enemy GIs/GGIs/Desolators/Siege Choppers while sparing Construction Yards, Bio Reactors, and friendlies.
   - `SYDOG` deploy executes a lethal Psychic Blast and deducts exact `33%` max HP per use (`300 → 200 → 100 → 0`).
   - Yuri has no base dog by default and unlocks `YBASEDOG` when its `TechLevel` toggle is set to `2`.
