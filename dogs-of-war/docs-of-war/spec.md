# Dogs of War — Engineering Specification (`spec.md`)

**Target Engine:** VERA20K (official builds with built-in Ares, Phobos, Picture Art, and `vera:sim@1.0` Wasm runtime)
**Mod Directory:** `Mods/dogs-of-war/`
**Mod Type:** Native (INI delta overlay + `rules.wasm` + `60×48` cameos)

---

## 1. File Layout

```text
Mods/dogs-of-war/
├── .gitignore                  # Ignores assets/, wasm/target/, .DS_Store
├── LICENSE                     # Mozilla Public License 2.0 (MPL-2.0)
├── README.md                   # Mod overview, toggles, and verification command
├── mod.ini                     # VERA20K manifest ([Mod], [Files], [Extensions])
├── dow-rules.ini               # Entry rules file: [$Include] rulesmd.ini + dogs-of-war-rules.ini
├── dogs-of-war-rules.ini       # Pure delta rules (promotions, SADOG/SDOG/SYDOG, YBASEDOG, Wasm.Tags)
├── dow-art.ini                 # Entry art file: [$Include] artmd.ini + dogs-of-war-art.ini
├── dogs-of-war-art.ini         # Pure delta art (SuperDogSequence, CameoPicture, Palette=ydog)
├── strings.ini                 # UTF-8 display names and tooltips
├── rules.wasm                  # Compiled sandboxed Wasm simulation module (3,842 bytes)
├── superdog_allied.png         # 60x48 RGBA Allied Super Dog cameo
├── superdog_soviet.png         # 60x48 RGBA Soviet Super Dog cameo
├── superdog_yuri.png           # 60x48 RGBA Yuri Super Dog cameo
├── dog_base_yuri.png           # 60x48 RGBA optional Yuri Base Attack Dog cameo
├── ydogtem.pal                 # 768-byte Temperate custom palette for SYDOG / YBASEDOG
├── ydogsno.pal                 # 768-byte Snow custom palette for SYDOG / YBASEDOG
├── ydogurb.pal                 # 768-byte Urban custom palette for SYDOG / YBASEDOG
├── ydogdes.pal                 # 768-byte Desert custom palette for SYDOG / YBASEDOG
├── ydoglun.pal                 # 768-byte Lunar custom palette for SYDOG / YBASEDOG
├── ydogubn.pal                 # 768-byte New Urban custom palette for SYDOG / YBASEDOG
├── docs-of-war/
│   ├── README.md
│   ├── canon.md
│   ├── super-dogs.md
│   └── spec.md                 # This specification
├── wasm/                       # Zero-dependency #![no_std] Rust crate targeting vera:sim@1.0
│   ├── Cargo.toml
│   ├── Cargo.lock
│   ├── .cargo/config.toml      # wasm32-unknown-unknown with -C target-feature=-reference-types
│   └── src/lib.rs
└── scripts/
    └── verify_mod.py           # Automated cameo, palette, INI expansion, art, and wasm-check verifier
```

---

## 2. Manifest (`mod.ini`)

```ini
[Mod]
Name=Dogs of War
Version=0.1.0
Author=Flynn (https://github.com/f1yn)
About=Dogs, but ready for war! Enables dog promotions and Tier-3 Battle Lab Super Dogs for Allies, Soviets, and Yuri with enhanced abilities.
Terms=Licensed under MPL-2.0 (see LICENSE). Mod scripts, INI deltas, Wasm module, and custom cameos are open-source; requires your own copy of Red Alert 2: Yuri's Revenge.

[Files]
Rules=dow-rules.ini
Art=dow-art.ini

[Extensions]
Ares=yes
Phobos=yes
```

---

## 3. Rules Layering (`dow-rules.ini` + `dogs-of-war-rules.ini`)

### 3.1 `dow-rules.ini`

```ini
[$Include]
1=rulesmd.ini
2=dogs-of-war-rules.ini
```

### 3.2 `dogs-of-war-rules.ini`

- **Phobos Visual Swap:**
  - `[General] ArtImageSwap=yes` enables `artmd.ini` `Image=` redirects for infantry (`SADOG`/`SDOG`/`SYDOG`/`YBASEDOG` → `ADOG.SHP`/`DOG.SHP`) while keeping each unit's own `CameoPicture=`, `Sequence=`, and `Palette=`.
- **Type & Warhead Registrations:**
  - `[InfantryTypes]`: `200=SADOG`, `201=SDOG`, `202=SYDOG`, `203=YBASEDOG`.
  - `[Warheads]`: `200=SuperDogBarkWH`, `201=YuriDogPsiPulse`.
- **Base Dog Rules:**
  - `[ADOG]` and `[DOG]`: `Trainable=yes` (with commented `Prerequisite.Negative=GATECH` / `NATECH` replacement toggles).
  - `[YADOG]` and `[YDOG]`: `TechLevel=-1`.
  - `[YBASEDOG]`: `$Inherits=ADOG`, `Prerequisite=YABRCK`, `Owner=YuriCountry`, `Trainable=yes`, `TechLevel=-1` (change to `TechLevel=2` to enable).
- **Super Dog Shared Base (`[SuperDogBase]`):**
  - `$Inherits=ADOG`, `Trainable=yes`, `Strength=300`, `Speed=9`, `Sight=9`, `GuardRange=5`, `AreaGuardRange=5`, `TechLevel=7`, `Cost=1000`, `Soylent=500`, `Points=25`, `BuildTime.Cost=600`, `SelfHealing=yes`, `SelfHealing.Rate=0.016`, `SelfHealing.RookieAmount=2`, `SelfHealing.VeteranAmount=4`, `SelfHealing.EliteAmount=6`, `SelfHealing.Max=100%`, `SelfHealing.CombatDelay=0`, `Deployer=yes`, `DeployFire=yes`, `DeployFireWeapon=1`, `UndeployDelay=150`, `ImmuneToPsionics=yes`, `ImmuneToPsionicWeapons=no`.
- **Faction Super Dogs:**
  - `[SADOG]`: `Prerequisite=GAPILE,GATECH`, `Primary=SuperGoodTeeth`, `Secondary=SuperDogBark`, `DeploySound=DogSelect`.
  - `[SDOG]`: `Prerequisite=NAHAND,NATECH`, `Primary=SuperBadTeeth`, `Secondary=SuperDogBark`, `DeploySound=DogSelect`.
  - `[SYDOG]`: `Prerequisite=YABRCK,YATECH`, `TechLevel=8`, `Primary=SuperYuriTeeth`, `Secondary=YuriDogPsiWave`.
- **Weapons, Warheads & Triggers:**
  - `SuperGoodTeeth` / `SuperBadTeeth` / `SuperYuriTeeth`: inherit `GoodTeeth`/`BadTeeth` with `Damage=33`, `ROF=18`.
  - `SuperDogBark` → `SuperDogBarkWH` (`Damage=45`, `CellSpread=5`, `PercentAtMax=0.5`, `Verses=0%,0%,0%,100%,90%,80%,0%,0%,0%,0%,0%`, `AllowZeroDamage=yes`, `AffectsAllies=no`, `Rocker=yes`, `Ripple.Radius=80`, `ShakeXlo/Xhi/Ylo/Yhi=5..8`, `ShakeIsLocal=yes`, `Anim=RING`, `Report=DogAttack`) with `Wasm.Tags=SuperDogBarkTag` (`Event=Fire` → `Action1=Wasm:superDogBlast`, `Repeat=Repeating`).
  - `YuriDogPsiWave` → `YuriDogPsiPulse` (`Damage=250`, `CellSpread=3`, `PercentAtMax=.85`, `InfDeath=6`, `PsychicDamage=yes`, `AffectsAllies=no`, `Anim=RING1`) with `Wasm.Tags=YuriDogRecoilTag` (`Event=Fire` → `Action1=Wasm:yuriDogRecoil`, `Repeat=Repeating`).
  - `[VeraWasm]`: `Api=1.0`, `Budget=200000`.

---

## 4. Art & Strings Layering

### 4.1 `dow-art.ini`

```ini
[$Include]
1=artmd.ini
2=dogs-of-war-art.ini
```

### 4.2 `dogs-of-war-art.ini`

- Retail placeholder guards for `ArtImageSwap=yes`: `[CAML] Image=CAML` and `[BFRT] Image=BFRT`.
- `[SuperDogSequence]`: `$Inherits=DogSequence`, `Deploy=164,3,0`, `Deployed=167,1,0`, `Undeploy=168,4,0`.
- `[SADOG]`: `Image=ADOG`, `CameoPicture=superdog_allied.png`, `Sequence=SuperDogSequence`.
- `[SDOG]`: `Image=DOG`, `CameoPicture=superdog_soviet.png`, `Sequence=SuperDogSequence`.
- `[SYDOG]`: `Image=ADOG`, `Palette=ydog`, `CameoPicture=superdog_yuri.png`, `Sequence=SuperDogSequence`.
- `[YBASEDOG]`: `Image=ADOG`, `Palette=ydog`, `CameoPicture=dog_base_yuri.png`, `Sequence=DogSequence`.

### 4.3 `strings.ini`

Defines UTF-8 `NAME:` and `STT:` labels for `SADOG`, `SDOG`, `SYDOG`, and `YBASEDOG`.

---

## 5. Sandboxed Simulation Module (`rules.wasm`)

### 5.1 Build & ABI Contract (`wasm/src/lib.rs`)

- Zero-dependency `#![no_std]` Rust `cdylib` compiled for `wasm32-unknown-unknown` with `-C target-feature=-reference-types` (validated via `asset wasm-check`).
- Host imports from `vera:sim@1.0`: `frame`, `lookup`, `get`, `set`, `var_get`, `var_set`, `find`, `action`, `trigger_create`, `trigger_bind`.
- Custom sections:
  - `vera.vars`: `format=1`, `("barkNoDeployUntil", Object, Private, 0)`, `("deployVetoTrigger", Global, Private, 0)`.
  - `vera.actions`: `format=1`, `("superDogBlast", 1)`, `("yuriDogRecoil", 2)`.
  - `vera.delivery`: `format=1`, `offset=16`, `bytes=2048` (8-byte aligned low linear memory region).
- Exports:
  - `vera_init()`: resolves property IDs (`Type`, `Owner`, `Category`, `Health`, `Strength`, `X`, `Y`, `Cell`, `PassengerCount`, `Relation`, `Deployed`, `OnMap`), action IDs (`Kill`, `SetMission`), variable IDs (`barkNoDeployUntil`, `deployVetoTrigger`), and excluded `TechnoType` IDs (`GACNST`, `NACNST`, `YACNST`, `AMCV`, `SMCV`, `PCV`, `YABIO`, `YAGRND`).
  - `on_events(ptr, count)`: reads 120-byte `EventRecord` structs from the delivery buffer and dispatches `key == 1` → `super_dog_blast(subject)` and `key == 2` → `yuri_dog_recoil(subject)`.
  - `on_decide(ptr, count)`: reads 160-byte `DecideRecord` structs for `key == 3` (`EVENT_DEPLOY_ALLOWED = 1050`) and vetoes (`result = 0`, `handled = 1`) whenever `frame() < barkNoDeployUntil` on the subject.

### 5.2 Action Logic

1. **`super_dog_blast(subject)`:**
   - Confirms `OnMap == 1`, reads `X`, `Y`, `Owner`, and `Cell`.
   - Lazily creates a repeating `EVENT_DEPLOY_ALLOWED` (`1050`) decision trigger (`decide_key = 3`) stored in `deployVetoTrigger`.
   - Pages through `find(Scope::Objects, Area::Circle(cell, 1664), viewpoint=owner, clauses=[OnMap == 1, Relation == Enemy])`.
   - Filters each candidate `obj != subject` by exact Euclidean distance `dx² + dy² <= 1408²` (`5.5` cells) and excludes `EXCLUDED_TYPES`.
   - For `Category == Building` with `PassengerCount > 0`: calls `SetMission(obj, Mission::Unload)` (`arg = 16`).
   - For `Category == Infantry` or `Category == Vehicle`: sets `barkNoDeployUntil = frame() + 150`, binds the `DeployAllowed` veto trigger to `obj`, and if `Deployed == 1` calls `SetMission(obj, Mission::Unload)`.
2. **`yuri_dog_recoil(subject)`:**
   - Confirms `OnMap == 1`, reads `Strength` and `Health`.
   - Computes `recoil = (strength + 1) / 3` (`100 HP` on `300 HP`).
   - Calls `Action::Kill(subject, other=subject)` if `health <= recoil`, otherwise `set(subject, Health, health - recoil)`.

---

## 6. Cameo Icons

Four native `60×48` RGBA PNG cameos live at the root of `Mods/dogs-of-war/` for VERA20K `CameoPicture=` lookup:

| File | Dimensions | Label | Unit |
| --- | --- | --- | --- |
| `superdog_allied.png` | `60 × 48` RGBA | `SUPER DOG` | `SADOG` |
| `superdog_soviet.png` | `60 × 48` RGBA | `SUPER DOG` | `SDOG` |
| `superdog_yuri.png` | `60 × 48` RGBA | `SUPER DOG` | `SYDOG` |
| `dog_base_yuri.png` | `60 × 48` RGBA | `ATTACK DOG` | `YBASEDOG` |

---

## 7. Verification (`scripts/verify_mod.py`)

```sh
python3 scripts/verify_mod.py
```

Checks:
1. All four root cameos are valid `60×48` RGBA PNGs, and all six `ydog*.pal` theater palettes are valid 768-byte VGA palettes.
2. `asset ini-expand dow-rules.ini --strict` and `dow-art.ini --strict` succeed.
3. `asset ini-get --domain art` and `asset art-for` verify `Image`, `CameoPicture`, `Sequence`, `Palette=ydog` (for `SYDOG`/`YBASEDOG`), and underlying SHP resolution for `SADOG`, `SDOG`, `SYDOG`, and `YBASEDOG`.
4. `asset wasm-check rules.wasm` returns `{"ok": true}`.
5. Git hygiene confirms zero retail or forbidden derived files appear in `git ls-files --cached --others --exclude-standard`.

Runtime startup verification (`vera20k --probe --mod dogs-of-war`) is run separately against the VERA20K binary.
