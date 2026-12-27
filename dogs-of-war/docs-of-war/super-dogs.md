# Dogs of War — Super Dog Mechanics by Faction

Exact gameplay mechanics, engine math, and INI / `rules.wasm` implementation for base Attack Dogs and each faction's Super Dog (**Allied**, **Soviet**, and **Yuri**).

---

## 1. Base Attack Dog Promotions

In stock *Yuri's Revenge*, `[ADOG]` and `[DOG]` set `Trainable=no` despite already defining full promotion ability lists:

```ini
VeteranAbilities=STRONGER,FIREPOWER,ROF,SIGHT,FASTER,SCATTER
EliteAbilities=SELF_HEAL,STRONGER,FIREPOWER,ROF
```

Setting `Trainable=yes` unlocks all three engine ranks (`[General] VeteranCap=2`):

| Tier | Engine Rank | Visual Badge | XP Required (`Cost × VeteranRatio 3.0`) |
| --- | --- | --- | --- |
| Level 1 | Rank 0 (`Rookie`) | None | `0` |
| Level 2 | Rank 1 (`Veteran`) | 1 Chevron | `600` credits of kills (`$200` dog) |
| Level 3 | Rank 2 (`Elite`) | **3 Chevrons** | `1,200` total credits of kills (`+600`) |

Kills delivered via `ParasiteDog` (`LimboLaunch=yes`, `Parasite=yes`) pass through `Simulation::record_the_kill` → `award_kill_experience`.

### Exact Effective Stats of a Fully Promoted (Elite) Attack Dog

Under stock `[General]` multipliers (`VeteranArmor=1.5`, `VeteranCombat=1.1`, `VeteranSpeed=1.2`, `VeteranROF=0.6`, `VeteranSight=0.0`, `RepairRate=0.016`), `VeteranAbilities` and `EliteAbilities` are boolean flags inherited from Veteran to Elite (not squared):

| Stat | Rookie Attack Dog | Veteran (1 Chevron) | Elite (3 Chevrons) | Exact Engine Formula |
| --- | --- | --- | --- | --- |
| **Effective HP** | `100` | `150` (`dmg / 1.5`) | `150` (`dmg / 1.5`) | `100 × VeteranArmor (1.5)` |
| **Speed** | `8` | `9` | `9` | `ftol(8 × VeteranSpeed 1.2) = 9` |
| **Sight** | `9` | `9` | `9` | `9 + ftol(9 × 0.0) = 9` |
| **Bite Damage** | `30` (insta-kill inf.) | `33` (insta-kill inf.) | `33` (insta-kill inf.) | `ftol(30 × VeteranCombat 1.1) = 33` |
| **Bite ROF (frames)** | `30` | `18` | `18` | `ftol(30 × VeteranROF 0.6) = 18` |
| **Self-Healing** | None | None | `+1 HP / 14 frames` (~1.07 HP/s) | `Frame % ftol(0.016 × 900) == 0` |
| **Auto-Scatter** | No | Yes | Yes | `SCATTER` flag |

---

## 2. Shared Super Dog Mechanics (All 3 Factions)

Every Super Dog (`SADOG`, `SDOG`, `SYDOG`) inherits from `[SuperDogBase]` (which inherits `[ADOG]`):

### 2.1 Combat Baseline & Promotion Scaling

- **`Strength=300`** (`3×` a base dog for front-line survivability), **`Speed=9`**, **`Sight=9`**, **`DetectDisguise=yes`**.
- **Primary Bite (`SuperGoodTeeth` / `SuperBadTeeth` / `SuperYuriTeeth`):** `Damage=33`, `ROF=18`, `Range=1.5`, `CellRangefinding=yes`, `Speed=30`, `Warhead=ParasiteDog`, `LimboLaunch=yes`, `FireInTransport=no`, `Report=DogAttack`.
- **`Trainable=yes`:** Super Dogs promote further through Veteran and Elite (`450` effective HP, `Speed=10` via `ftol(9 × 1.2)`, `ROF=10` via `ftol(18 × 0.6)`), requiring `3,000` credits of kill value per rank (`1000 × 3.0`).

### 2.2 Economy & Training Time

- **`Cost=1000`**, **`Soylent=500`**, **`Points=25`**.
- **`BuildTime.Cost=600`** (Ares): Decouples build time from credit cost so Super Dogs train in exactly **`3×`** the time of a base `$200` Attack Dog.

### 2.3 Ramping Self-Healing (Ares `SelfHealing.*`)

```ini
SelfHealing=yes
SelfHealing.Rate=0.016        ; 14-frame global cadence (matches stock Elite dog)
SelfHealing.RookieAmount=2    ; Rookie:  +2 HP / 14f (~2.14 HP/s)
SelfHealing.VeteranAmount=4   ; Veteran: +4 HP / 14f (~4.28 HP/s)
SelfHealing.EliteAmount=6     ; Elite:   +6 HP / 14f (~6.43 HP/s)
SelfHealing.Max=100%
SelfHealing.CombatDelay=0
```

- Full 1 → 300 HP recovery: ~139s (Rookie), ~70s (Veteran), ~46s (Elite).
- Recovery of a single Yuri blast's `100 HP` recoil: ~47s (Rookie), ~23s (Veteran), ~15.5s (Elite).

### 2.4 Deploy Sequence & Guard Scan

1. **`[SuperDogSequence]`:** Retail `[DogSequence]` lacks `Deploy`/`Deployed`/`Undeploy` frames. `[SuperDogSequence]` inherits `[DogSequence]` and maps deploy onto the dog's leap/bark `Cheer` frames (`164..171`):
   ```ini
   [SuperDogSequence]
   $Inherits=DogSequence
   Deploy=164,3,0
   Deployed=167,1,0
   Undeploy=168,4,0
   ```
2. **`GuardRange=5` + `AreaGuardRange=5`:** Because `Secondary=` holds the deploy-fire weapon (`DeployFireWeapon=1`) instead of `VirtualScanner`, explicit guard ranges preserve the 5-cell guard scan radius.

---

## 3. Faction Breakdown

### 3.1 Allied Super Dog (`SADOG`)

- **Role:** Anti-garrison and anti-entrenchment shock hound.
- **Ownership & Prerequisites:** `Owner=British,French,Germans,Americans,Alliance`, `Prerequisite=GAPILE,GATECH`, `TechLevel=7`.
- **Visuals & Audio:** `Image=ADOG` (`Sequence=SuperDogSequence`), `CameoPicture=superdog_allied.png`, stock Allied dog voices, primary `SuperGoodTeeth` (`Projectile=ADOGJUMP`).
- **Deploy Ability — Sonic Disruption Bark (`SuperDogBark`):**
  - `Deployer=yes`, `DeployFire=yes`, `DeployFireWeapon=1`, `UndeployDelay=150`, `DeploySound=DogSelect`.
  - `Secondary=SuperDogBark` fires `Anim=RING` (white/silver sonic pulse) + `Report=DogAttack` (layered with `DeploySound=DogSelect` for an unmistakable bark + snarl) with warhead `SuperDogBarkWH` (`Damage=45`, `CellSpread=5`, `PercentAtMax=0.5`, `Verses=0%,0%,0%,100%,90%,80%,0%,0%,0%,0%,0%`, `AllowZeroDamage=yes`, `AffectsAllies=no`, `Rocker=yes`, `Ripple.Radius=80`, `ShakeXlo/Xhi/Ylo/Yhi=5..8`, `ShakeIsLocal=yes`) and triggers `Wasm.Tags=SuperDogBarkTag` (`Event=Fire` → `Wasm:superDogBlast`).
  - **Minor Stackable Vehicle Damage:** Each sonic bark rattles enemy vehicles for `45` (`light`), `40.5` (`medium`), or `36` (`heavy`) damage at point-blank (scaling to `50%` at `5` cells) while dealing `0%` to infantry and buildings. A single dog lightly chips a heavy tank (`36` dmg vs `300 HP` Grizzly / `400 HP` Rhino), while a pack of 5 Super Dogs barking together stacks `180` burst damage.
  - `superDogBlast` scans `OnMap=1` enemies within `5.5` cells (`1408` leptons), executes the targeting matrix in [§4](#4-disruption-bark-targeting-matrix-allied--soviet-super-dogs), and binds a `150`-frame `DeployAllowed` veto lock (`on_decide`) on shaken enemy infantry and vehicles so AI/player units cannot immediately re-bag.

### 3.2 Soviet Super Dog (`SDOG`)

- **Role:** Soviet counterpart to `SADOG` with identical Sonic Disruption Bark mechanics and Soviet Husky art.
- **Ownership & Prerequisites:** `Owner=Russians,Confederation,Africans,Arabs`, `Prerequisite=NAHAND,NATECH`, `TechLevel=7`.
- **Visuals & Audio:** `Image=DOG` (`Sequence=SuperDogSequence`), `CameoPicture=superdog_soviet.png`, stock dog voices, primary `SuperBadTeeth` (`Projectile=DOGJUMP`).
- **Deploy Ability — Sonic Disruption Bark (`SuperDogBark`):** Shares `SuperDogBark`, `SuperDogBarkWH`, and `superDogBlast` with `SADOG`, filtering by relation to the Soviet caster's house.

### 3.3 Yuri Super Dog (`SYDOG`) & Optional Base Dog (`YBASEDOG`)

- **Base Dog Policy:**
  - Stock `[YADOG]` and `[YDOG]` are disabled (`TechLevel=-1`).
  - `[YBASEDOG]` (`Prerequisite=YABRCK`, `Owner=YuriCountry`, `Cost=200`, `Strength=100`, `Speed=8`, `Trainable=yes`, `CameoPicture=dog_base_yuri.png`) ships with **`TechLevel=-1` (disabled by default)**. Changing `TechLevel=-1` to `TechLevel=2` enables it at Yuri Barracks.
- **Yuri Super Dog (`SYDOG`) Ownership & Prerequisites:** `Owner=YuriCountry`, `RequiredHouses=YuriCountry`, `Prerequisite=YABRCK,YATECH`, `TechLevel=8`.
- **Visuals & Audio:** `Image=ADOG` with `Palette=ydog` (`ydog{tem,sno,urb,des,lun,ubn}.pal`, dark black-and-tan Rottweiler coat + live house-color collar), `Sequence=SuperDogSequence`, `CameoPicture=superdog_yuri.png`, stock dog voices + `Report=YuriDeploy`, primary `SuperYuriTeeth` (`Projectile=ADOGJUMP`).
- **Immunities:** `ImmuneToPsionics=yes`, `ImmuneToPsionicWeapons=no`.
- **Deploy Ability — Psychic Blast + `33%` Self-Damage (`YuriDogPsiWave`):**
  - `Secondary=YuriDogPsiWave` (`Damage=250`, `ROF=50`, `Range=1`, `AreaFire=yes`, `FireOnce=yes`, `Projectile=Psychic`, `Anim=RING1`, `Report=YuriDeploy`, `Warhead=YuriDogPsiPulse`).
  - `[YuriDogPsiPulse]`: `CellSpread=3`, `PercentAtMax=.85`, `Verses=100%,100%,100%,0%,0%,0%,0%,0%,0%,0%,0%`, `InfDeath=6`, `PsychicDamage=yes`, `AffectsAllies=no`.
  - `Wasm.Tags=YuriDogRecoilTag` (`Event=Fire` → `Wasm:yuriDogRecoil`) reads `Strength` (`300`) and `Health`, calculates `recoil = (strength + 1) / 3` (`100 HP` = `33.33%`), and either kills the dog via `Action::Kill` if `health <= recoil` or writes `Health = health - recoil`.
  - From full `300 HP`: Blast #1 → `200 HP`, Blast #2 → `100 HP`, Blast #3 (unhealed) → `0 HP` (psionic overload death). Recoil remains exact `33%` across Rookie, Veteran, and Elite ranks (unaffected by `VeteranArmor=1.5`).

---

## 4. Disruption Bark Targeting Matrix (Allied & Soviet Super Dogs)

When `SADOG` or `SDOG` fires `SuperDogBark` (`radius = 5.5 cells = 1408 leptons`):

| Target Class | Examples | Affected? | Mechanism (`rules.wasm`) | Effect |
| --- | --- | --- | --- | --- |
| **Garrisoned Civilian Building** | Occupied house, church, tech building | **Yes** (enemy) | `SetMission(building, Unload)` → `sell_building_occupants(..., Release)` | Ejects all garrisoned infantry safely onto adjacent cells. |
| **Battle Bunker** | `YABNK`, `CABUNK` | **Yes** (enemy) | `SetMission(building, Unload)` → `sell_building_occupants(..., Release)` | Ejects all garrisoned infantry safely outside the bunker. |
| **Tank Bunker** | `NATBNK` (occupied) | **Yes** (enemy) | `SetMission(building, Unload)` → `building_mission_unload_absorber` | Forces the bunkered tank out of the Tank Bunker. |
| **Bio Reactor / Grinder** | `YABIO`, `YAGRND` | **No** (excluded) | Excluded in `EXCLUDED_TYPES` | Prevents unintended power-plant/grinder exploits. |
| **Deployed Infantry** | `E1`, `GGI`, `DESO`, `YURI`, `YURIPR` | **Yes** (enemy, `Deployed == 1`) | `SetMission(infantry, Unload)` + `DeployAllowed` veto (`150` frames) | Immediately stands up / packs sandbags and cannot re-deploy while stunned. |
| **Deployed Simple-Deployer Vehicle** | `SCHP`/`SCHD` (Siege Chopper), `IsSimpleDeployer=yes` tanks | **Yes** (enemy, `Deployed == 1`) | `SetMission(vehicle, Unload)` + `DeployAllowed` veto (`150` frames) | Immediately undeploys and cannot re-deploy while stunned. |
| **Enemy Vehicles (Armor Shake)** | `FV`, `MGTK`, `SREF`, `MTNK`, `HTNK`, `4TNK` | **Yes** (enemy) | INI warhead `SuperDogBarkWH` (`Damage=45`, `100%/90%/80%` vs `light`/`medium`/`heavy`) | Minor stackable tremor damage (`36–45` at close range per barking dog) + `Rocker=yes`. |
| **Construction Yard / MCV** | `GACNST`, `NACNST`, `YACNST`, `AMCV`, `SMCV`, `PCV` | **NEVER** | Excluded in `EXCLUDED_TYPES` | Protected per canon. |
| **Slave Miner (`UndeploysInto=`)** | `YAREFN` ↔ `SMIN` | **No** | `Mission::Unload` does not unpack `UndeploysInto=` buildings | Engine boundary; combat deployers work across human and AI houses. |
| **Allied / Own Units & Garrisons** | Friendly GIs, friendly buildings | **NEVER** | Query filters `Relation == Enemy` | Never disrupts friendly or allied forces. |

---

## 5. Master Stat Comparison

| Property | `ADOG` | `DOG` | `YBASEDOG` *(opt-in)* | `SADOG` | `SDOG` | `SYDOG` |
| --- | --- | --- | --- | --- | --- | --- |
| **Factions** | Allied | Soviet | Yuri | Allied | Soviet | Yuri |
| **Prerequisites** | `Barracks` | `Barracks` | `YABRCK` | `GAPILE,GATECH` | `NAHAND,NATECH` | `YABRCK,YATECH` |
| **Default `TechLevel`** | `2` | `2` | `-1` *(toggle: `2`)* | `7` | `7` | `8` |
| **Trainable** | `yes` | `yes` | `yes` | `yes` | `yes` | `yes` |
| **Cost** | `$200` | `$200` | `$200` | `$1000` | `$1000` | `$1000` |
| **Build Time Basis** | `$200` (`1×`) | `$200` (`1×`) | `$200` (`1×`) | `600` (`3×`) | `600` (`3×`) | `600` (`3×`) |
| **Strength** | `100` | `100` | `100` | `300` | `300` | `300` |
| **Speed** | `8` | `8` | `8` | `9` | `9` | `9` |
| **Sight / GuardRange** | `9` / `5` | `9` / `5` | `9` / `5` | `9` / `5` | `9` / `5` | `9` / `5` |
| **Primary Bite** | `GoodTeeth` (`30`, ROF `30`) | `BadTeeth` (`30`, ROF `30`) | `GoodTeeth` (`30`, ROF `30`) | `SuperGoodTeeth` (`33`, ROF `18`) | `SuperBadTeeth` (`33`, ROF `18`) | `SuperYuriTeeth` (`33`, ROF `18`) |
| **Self-Heal (R / V / E)** | `0` / `0` / `+1` | `0` / `0` / `+1` | `0` / `0` / `+1` | `+2` / `+4` / `+6` | `+2` / `+4` / `+6` | `+2` / `+4` / `+6` |
| **Deploy Ability** | None | None | None | Sonic Disruption Bark (`5.5`-cell ungarrison/undeploy + `150`f re-deploy lock + stackable vehicle shake dmg) | Sonic Disruption Bark (`5.5`-cell ungarrison/undeploy + `150`f re-deploy lock + stackable vehicle shake dmg) | Psychic Blast (`3`-cell `250` dmg vs inf) + `33%` recoil |
| **Cameo (`60×48`)** | `ADOGICON` | `DOGICON` | `dog_base_yuri.png` | `superdog_allied.png` | `superdog_soviet.png` | `superdog_yuri.png` |
