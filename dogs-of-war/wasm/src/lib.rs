//! Dogs of War — VERA20K `vera:sim@1.0` sandboxed simulation module (`rules.wasm`).
//!
//! This zero-dependency `#![no_std]` crate implements the two Super Dog deploy
//! mechanics that cannot be expressed purely in *Yuri's Revenge* INI rules:
//!
//! 1. **Allied & Soviet Super Dog — Sonic Disruption Bark (`superDogBlast`):**
//!    Triggered from `[SuperDogBark]` (`Wasm.Tags=SuperDogBarkTag`, `Event=Fire`).
//!    Scans on-map enemy objects within `5.5` cells (`1408` leptons) of the barking
//!    dog, ejects enemy garrisons from occupied buildings/bunkers (`Mission::Unload`),
//!    forces deployed enemy infantry and simple-deployer vehicles to undeploy, and
//!    attaches a save-safe `150`-frame `DeployAllowed` decision veto (`on_decide`)
//!    so AI and human units cannot immediately re-deploy while stunned. Construction
//!    Yards, MCVs, Bio Reactors, and Grinders are explicitly excluded.
//!
//! 2. **Yuri Super Dog — Psionic Recoil (`yuriDogRecoil`):**
//!    Triggered from `[YuriDogPsiWave]` (`Wasm.Tags=YuriDogRecoilTag`, `Event=Fire`).
//!    Deducts an exact `33%` of the caster's max HP (`(Strength + 1) / 3`, i.e.
//!    `100 HP` on `300 HP`) directly via `Health` / `Action::Kill` so veterancy
//!    armor multipliers (`VeteranArmor=1.5`) never dilute the 3-blast self-damage
//!    limit.
//!
//! ## Build Target & Determinism
//!
//! Built with `cargo build --release --target wasm32-unknown-unknown` using
//! `.cargo/config.toml` (`-C target-feature=-reference-types` and other disabled
//! post-MVP Wasm features required by VERA20K's deterministic sandbox). All
//! persistent match state lives in host-managed `vera.vars` variables so saves,
//! loads, and multiplayer lockstep remain deterministic.

#![no_std]

use core::panic::PanicInfo;

/// Required `#![no_std]` panic handler. VERA20K aborts runaway fuel budgets
/// cleanly if a module ever traps or loops; all hot paths avoid panicking.
#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    loop {}
}

// ============================================================================
// Host ABI Imports (`vera:sim@1.0`)
// ============================================================================

#[link(wasm_import_module = "vera:sim@1.0")]
unsafe extern "C" {
    /// Current deterministic simulation tick (15 FPS base / 30 FPS typical speed).
    fn frame() -> i32;
    /// Resolves a string identifier (`NAME_*` namespace) to its runtime integer ID.
    fn lookup(kind: i32, ptr: *const u8, len: i32, out: *mut i32) -> i32;
    /// Reads an integer property (`PROP_*`) from an object/house/cell handle `r`.
    fn get(r: i64, prop: i32, out: *mut i64) -> i32;
    /// Writes a mutable integer property (e.g. `Health`) on handle `r`.
    fn set(r: i64, prop: i32, value: i64) -> i32;
    /// Reads a host-managed `vera.vars` variable (`scope = 0` for Global, object handle for Object).
    fn var_get(scope: i64, var: i32, out: *mut i64) -> i32;
    /// Writes a host-managed `vera.vars` variable (automatically serialized into match saves).
    fn var_set(scope: i64, var: i32, value: i64) -> i32;
    /// Executes a paginated spatial/predicate query (`Query` wire buffer) into `out[..cap]`.
    fn find(query: *const u8, len: i32, out: *mut i64, cap: i32, res: *mut FindResult) -> i32;
    /// Dispatches a simulation action (`ACT_*`) onto `target` with a 72-byte `ActionParams` payload.
    fn action(kind: i32, target: i64, params: *const u8, len: i32, out: *mut i64) -> i32;
    /// Registers a runtime trigger (`TriggerDef` wire buffer) and returns its opaque handle.
    fn trigger_create(def: *const u8, len: i32, out: *mut i64) -> i32;
    /// Attaches an existing trigger handle `t` onto target object handle `r`.
    fn trigger_bind(t: i64, r: i64) -> i32;
}

// ============================================================================
// ABI Constants & Gameplay Parameters
// ============================================================================

/// Host call succeeded (`vera:sim@1.0` status code).
const STATUS_OK: i32 = 0;

// `lookup(kind, ...)` namespace selectors (RFC 0001 Appendix).
const NAME_TECHNO_TYPE: i32 = 0;
const NAME_VARIABLE: i32 = 15;
const NAME_PROPERTY: i32 = 19;
const NAME_ACTION_KIND: i32 = 21;

// `find(...)` query header enums.
const SCOPE_OBJECTS: i32 = 0;
const AREA_CIRCLE: i32 = 1;
const OP_EQ: u8 = 0;

// Object `Category` property values.
const CAT_INFANTRY: i64 = 0;
const CAT_VEHICLE: i64 = 1;
const CAT_BUILDING: i64 = 3;

// House `Relation` property value from caster's viewpoint.
const RELATION_ENEMY: i64 = 2;

// `Action::SetMission` parameter for `Mission::Unload` (ejects garrisons / undeploys units).
const MISSION_UNLOAD: i32 = 16;

// `TriggerDef` constants for the `DeployAllowed` decision hook.
const EVENT_DEPLOY_ALLOWED: i32 = 1050;
const REPEAT_REPEATING: i32 = 2;
const DIFFICULTY_ALL: i32 = 0b111;

// Spatial and timing tuning (1 RA2/YR cell = 256 leptons).
// Exact disruption radius is 5.5 cells (1408 leptons). Because `Area::Circle`
// anchors on the caster's cell center, we query 6.5 cells (1664 leptons) and
// apply an exact squared-Euclidean lepton check against the caster's (X, Y).
const BARK_RADIUS_LEPTONS_SQ: i64 = 1408 * 1408; // (5.5 * 256)^2
const SEARCH_RADIUS_LEPTONS: i32 = 1664; // 6.5 * 256 (1-cell coarse search margin)

// Duration enemy infantry/vehicles are blocked from re-deploying after a Sonic Bark.
// Prevents VERA AI (`AIAutoDeployFrameDelay=5,15,60`) from instantly re-bagging GIs.
const REDEPLOY_LOCK_FRAMES: i64 = 150; // ~5s at 30 FPS / 10s at 15 FPS

// Host delivery-buffer record sizes and dispatch keys.
const EVENT_RECORD_SIZE: usize = 120;
const DECIDE_RECORD_SIZE: usize = 160;
const ACTION_KEY_BLAST: i32 = 1; // INI `Action1=Wasm:superDogBlast`
const ACTION_KEY_RECOIL: i32 = 2; // INI `Action1=Wasm:yuriDogRecoil`
const DECIDE_KEY_DEPLOY: i32 = 3; // Runtime `DeployAllowed` veto hook

/// Output metadata written by `find(...)` for paginated object queries.
#[repr(C)]
struct FindResult {
    /// Number of valid handles written into the caller's output slice.
    count: i32,
    /// ABI padding / reserved field.
    reserved: i32,
    /// Opaque pagination cursor (`0` when no more pages remain).
    next: i64,
}

// ============================================================================
// Wasm Custom Sections (Read by VERA20K at Match Load)
// ============================================================================

/// Custom section `vera.vars` — declares host-persisted match variables.
///
/// Binary layout (`format = 1`):
/// - `[u8]`   format version (`1`)
/// - `[u32le]` variable count (`2`)
/// - Per variable:
///   - `[u16le]` name byte length + UTF-8 name bytes
///   - `[u8]`    scope (`0 = Global`, `2 = Object`)
///   - `[u8]`    visibility (`0 = Private`)
///   - `[i64le]` default initial value (`0`)
///
/// Variables:
/// - `barkNoDeployUntil` (Object): frame number until which `DeployAllowed` is vetoed.
/// - `deployVetoTrigger` (Global): cached handle of the lazily-created decision trigger
///   (persisted in a Global var so it survives save/load without duplicating triggers).
#[unsafe(link_section = "vera.vars")]
#[used]
static VERA_VARS: [u8; 63] = [
    1, // format = 1
    2, 0, 0, 0, // count = 2
    // Entry 0: ("barkNoDeployUntil", scope=Object(2), visibility=Private(0), default=0)
    17, 0, b'b', b'a', b'r', b'k', b'N', b'o', b'D', b'e', b'p', b'l', b'o', b'y', b'U', b'n',
    b't', b'i', b'l', 2, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    // Entry 1: ("deployVetoTrigger", scope=Global(0), visibility=Private(0), default=0)
    17, 0, b'd', b'e', b'p', b'l', b'o', b'y', b'V', b'e', b't', b'o', b'T', b'r', b'i', b'g',
    b'g', b'e', b'r', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];

/// Custom section `vera.actions` — binds INI `Wasm:<name>` actions to numeric keys.
///
/// Binary layout (`format = 1`):
/// - `[u8]`    format version (`1`)
/// - `[u32le]` entry count (`2`)
/// - Per entry: `[u16le]` name len + UTF-8 name bytes + `[i32le]` dispatch key
#[unsafe(link_section = "vera.actions")]
#[used]
static VERA_ACTIONS: [u8; 43] = [
    1, // format = 1
    2, 0, 0, 0, // count = 2
    // ("superDogBlast", ACTION_KEY_BLAST = 1)
    13, 0, b's', b'u', b'p', b'e', b'r', b'D', b'o', b'g', b'B', b'l', b'a', b's', b't', 1, 0, 0,
    0,
    // ("yuriDogRecoil", ACTION_KEY_RECOIL = 2)
    13, 0, b'y', b'u', b'r', b'i', b'D', b'o', b'g', b'R', b'e', b'c', b'o', b'i', b'l', 2, 0, 0,
    0,
];

/// Custom section `vera.delivery` — designates the low-memory scratch buffer the
/// host writes `EventRecord` / `DecideRecord` batches into before invoking
/// `on_events` or `on_decide`.
///
/// Binary layout (`format = 1`): `[u8] format`, `[u32le] offset (16)`, `[u32le] bytes (2048)`.
#[unsafe(link_section = "vera.delivery")]
#[used]
static VERA_DELIVERY: [u8; 9] = [
    1, // format = 1
    16, 0, 0, 0, // offset = 16 (8-byte aligned, below stack/data)
    0, 8, 0, 0, // bytes = 2048
];

// ============================================================================
// Runtime ID Cache (Refreshed via `lookup` in `vera_init`)
// ============================================================================
// Defaults match RFC 0001 Appendix v1.0 IDs; `vera_init` re-resolves every name
// dynamically so ID shifts across VERA20K updates stay forward-compatible.

static mut PROP_TYPE: i32 = 0;
static mut PROP_OWNER: i32 = 1;
static mut PROP_CATEGORY: i32 = 2;
static mut PROP_HEALTH: i32 = 3;
static mut PROP_STRENGTH: i32 = 4;
static mut PROP_X: i32 = 6;
static mut PROP_Y: i32 = 7;
static mut PROP_CELL: i32 = 9;
static mut PROP_PASSENGER_COUNT: i32 = 19;
static mut PROP_RELATION: i32 = 32;
static mut PROP_DEPLOYED: i32 = 183;
static mut PROP_ON_MAP: i32 = 239;

static mut ACT_KILL: i32 = 1005;
static mut ACT_SET_MISSION: i32 = 1009;

static mut VAR_NO_DEPLOY_UNTIL: i32 = -1;
static mut VAR_DEPLOY_VETO_TRIGGER: i32 = -1;

/// TechnoType IDs spared from `super_dog_blast` (populated in `vera_init`):
/// Construction Yards (`GACNST`, `NACNST`, `YACNST`), MCVs (`AMCV`, `SMCV`, `PCV`),
/// Bio Reactors (`YABIO`), and Grinders (`YAGRND`).
static mut EXCLUDED_TYPES: [i32; 8] = [-1; 8];

// ============================================================================
// Safe Thin Wrappers Around Host Imports
// ============================================================================

/// Resolves an ASCII identifier in `kind` (`NAME_*`) to its runtime ID.
fn lookup_id(kind: i32, name: &[u8]) -> Option<i32> {
    let mut out: i32 = -1;
    let status = unsafe { lookup(kind, name.as_ptr(), name.len() as i32, &mut out) };
    if status == STATUS_OK {
        Some(out)
    } else {
        None
    }
}

/// Reads integer property `prop` on handle `r`, returning `None` if unavailable.
fn get_prop(r: i64, prop: i32) -> Option<i64> {
    let mut out: i64 = 0;
    let status = unsafe { get(r, prop, &mut out) };
    if status == STATUS_OK {
        Some(out)
    } else {
        None
    }
}

/// Writes integer property `prop = value` on handle `r`.
fn set_prop(r: i64, prop: i32, value: i64) {
    let _ = unsafe { set(r, prop, value) };
}

/// Reads a `vera.vars` entry for `scope` (`0` for Global, object handle for Object).
fn get_var(scope: i64, var: i32) -> Option<i64> {
    if var < 0 {
        return None;
    }
    let mut out: i64 = 0;
    let status = unsafe { var_get(scope, var, &mut out) };
    if status == STATUS_OK {
        Some(out)
    } else {
        None
    }
}

/// Writes a `vera.vars` entry for `scope`.
fn set_var(scope: i64, var: i32, value: i64) {
    if var < 0 {
        return;
    }
    let _ = unsafe { var_set(scope, var, value) };
}

/// Returns the shared `EVENT_DEPLOY_ALLOWED` decision trigger handle, creating
/// and caching it in global variable `deployVetoTrigger` on first use.
///
/// Storing the handle in a host-managed global variable (rather than a Rust
/// `static`) ensures the trigger handle survives save/load cleanly.
fn ensure_deploy_veto_trigger() -> i64 {
    let var_trig = unsafe { VAR_DEPLOY_VETO_TRIGGER };
    if let Some(existing) = get_var(0, var_trig) {
        if existing != 0 {
            return existing;
        }
    }

    // `TriggerDef` wire format (64 bytes total):
    //   Header (32 bytes):
    //     [0..8]   house       = 0 (any)
    //     [8..12]  repeat      = REPEAT_REPEATING (2)
    //     [12..16] difficulty  = DIFFICULTY_ALL (0b111)
    //     [16..20] flags       = 0
    //     [20..24] decide_key  = DECIDE_KEY_DEPLOY (3) -> routed to `on_decide`
    //     [24..28] event_count = 1
    //     [28..32] action_count = 0
    //   EventDef[0] (32 bytes):
    //     [32..36] kind        = EVENT_DEPLOY_ALLOWED (1050)
    //     [36..64] op/interval/id/value/clauses/reserved = 0
    let mut def = [0u8; 64];
    def[8..12].copy_from_slice(&REPEAT_REPEATING.to_le_bytes());
    def[12..16].copy_from_slice(&DIFFICULTY_ALL.to_le_bytes());
    def[20..24].copy_from_slice(&DECIDE_KEY_DEPLOY.to_le_bytes());
    def[24..28].copy_from_slice(&1i32.to_le_bytes());
    def[32..36].copy_from_slice(&EVENT_DEPLOY_ALLOWED.to_le_bytes());

    let mut handle: i64 = 0;
    let status = unsafe { trigger_create(def.as_ptr(), def.len() as i32, &mut handle) };
    if status == STATUS_OK && handle != 0 {
        set_var(0, var_trig, handle);
        handle
    } else {
        0
    }
}

/// Orders `obj` into `Mission::Unload`, ejecting building/bunker occupants or
/// forcing deployed infantry/vehicles to undeploy.
fn set_mission_unload(obj: i64) {
    // 72-byte `ActionParams`: offset 4..8 carries `mission: i32`.
    let mut params = [0u8; 72];
    params[4..8].copy_from_slice(&MISSION_UNLOAD.to_le_bytes());
    let mut out: i64 = 0;
    let act = unsafe { ACT_SET_MISSION };
    let _ = unsafe { action(act, obj, params.as_ptr(), 72, &mut out) };
}

/// Kills `obj` cleanly with itself attributed as the killer (used when Yuri
/// Super Dog's psionic recoil exceeds or equals its remaining HP).
fn kill_self(obj: i64) {
    // 72-byte `ActionParams`: offset 48..56 carries `other: ObjectRef`.
    let mut params = [0u8; 72];
    params[48..56].copy_from_slice(&obj.to_le_bytes());
    let mut out: i64 = 0;
    let act = unsafe { ACT_KILL };
    let _ = unsafe { action(act, obj, params.as_ptr(), 72, &mut out) };
}

/// Returns `true` if `type_ref` matches any protected TechnoType in `EXCLUDED_TYPES`.
///
/// VERA20K encodes TechnoType IDs in the low 32 bits of the 64-bit `Type` property.
fn is_excluded_type(type_ref: i64) -> bool {
    let type_id = (type_ref & 0xFFFF_FFFF) as i32;
    if type_id < 0 {
        return false;
    }
    let excluded = unsafe { EXCLUDED_TYPES };
    for &id in excluded.iter() {
        if id >= 0 && id == type_id {
            return true;
        }
    }
    false
}

// ============================================================================
// Core Gameplay Handlers
// ============================================================================

/// Executes the Allied / Soviet Super Dog Sonic Disruption Bark (`superDogBlast`).
///
/// Called whenever `[SADOG]` or `[SDOG]` fires `[SuperDogBark]`:
/// 1. Queries all on-map enemy objects within `SEARCH_RADIUS_LEPTONS` (paginated).
/// 2. Refines candidates to an exact `5.5`-cell (`1408` lepton) Euclidean circle
///    and skips the caster plus all `EXCLUDED_TYPES`.
/// 3. Ejects occupants from enemy buildings/bunkers (`PassengerCount > 0`).
/// 4. Stamps `barkNoDeployUntil = frame() + 150` + binds the `DeployAllowed` veto
///    on enemy infantry and vehicles, and calls `Mission::Unload` if `Deployed == 1`.
fn super_dog_blast(subject: i64) {
    if subject == 0 {
        return;
    }
    let (
        prop_on_map,
        prop_x,
        prop_y,
        prop_owner,
        prop_cell,
        prop_relation,
        prop_type,
        prop_cat,
        prop_passengers,
        prop_deployed,
        var_no_deploy,
    ) = unsafe {
        (
            PROP_ON_MAP,
            PROP_X,
            PROP_Y,
            PROP_OWNER,
            PROP_CELL,
            PROP_RELATION,
            PROP_TYPE,
            PROP_CATEGORY,
            PROP_PASSENGER_COUNT,
            PROP_DEPLOYED,
            VAR_NO_DEPLOY_UNTIL,
        )
    };

    if get_prop(subject, prop_on_map) != Some(1) {
        return;
    }
    let Some(caster_x) = get_prop(subject, prop_x) else {
        return;
    };
    let Some(caster_y) = get_prop(subject, prop_y) else {
        return;
    };
    let Some(caster_house) = get_prop(subject, prop_owner) else {
        return;
    };
    let Some(caster_cell) = get_prop(subject, prop_cell) else {
        return;
    };

    let veto_trigger = ensure_deploy_veto_trigger();
    let lock_until = i64::from(unsafe { frame() }) + REDEPLOY_LOCK_FRAMES;

    // `Query` wire format (64-byte header + 2 * 16-byte Clause = 96 bytes):
    //   Header:
    //     [0..4]   scope        = SCOPE_OBJECTS (0)
    //     [4..8]   area_kind    = AREA_CIRCLE (1)
    //     [8..16]  origin_cell  = caster_cell
    //     [16..20] radius       = SEARCH_RADIUS_LEPTONS (1664)
    //     [40..48] viewpoint    = caster_house (evaluates `Relation`)
    //     [48..56] after_cursor = pagination cursor (updated each page)
    //     [56..60] clause_count = 2
    //   Clause (16 bytes each):
    //     [0]      target_side  = 0 (Subject)
    //     [1]      op           = OP_EQ (0)
    //     [4..8]   property_id  = PROP_*
    //     [8..16]  value        = expected i64
    let mut query = [0u8; 96];
    query[0..4].copy_from_slice(&SCOPE_OBJECTS.to_le_bytes());
    query[4..8].copy_from_slice(&AREA_CIRCLE.to_le_bytes());
    query[8..16].copy_from_slice(&caster_cell.to_le_bytes());
    query[16..20].copy_from_slice(&SEARCH_RADIUS_LEPTONS.to_le_bytes());
    query[40..48].copy_from_slice(&caster_house.to_le_bytes());
    query[56..60].copy_from_slice(&2i32.to_le_bytes());

    // Clause 0: Subject.OnMap == 1
    query[64] = 0;
    query[65] = OP_EQ;
    query[68..72].copy_from_slice(&prop_on_map.to_le_bytes());
    query[72..80].copy_from_slice(&1i64.to_le_bytes());

    // Clause 1: Subject.Relation == Enemy (relative to caster_house)
    query[80] = 0;
    query[81] = OP_EQ;
    query[84..88].copy_from_slice(&prop_relation.to_le_bytes());
    query[88..96].copy_from_slice(&RELATION_ENEMY.to_le_bytes());

    let mut out = [0i64; 64];
    let mut after: i64 = 0;

    loop {
        query[48..56].copy_from_slice(&after.to_le_bytes());
        let mut res = FindResult {
            count: 0,
            reserved: 0,
            next: 0,
        };
        let status = unsafe {
            find(
                query.as_ptr(),
                query.len() as i32,
                out.as_mut_ptr(),
                out.len() as i32,
                &mut res,
            )
        };
        if status != STATUS_OK {
            break;
        }
        let n = (res.count as usize).min(out.len());
        for &obj in &out[..n] {
            if obj == 0 || obj == subject {
                continue;
            }
            let (Some(ox), Some(oy)) = (get_prop(obj, prop_x), get_prop(obj, prop_y)) else {
                continue;
            };
            let dx = ox - caster_x;
            let dy = oy - caster_y;
            if dx * dx + dy * dy > BARK_RADIUS_LEPTONS_SQ {
                continue;
            }
            let Some(type_ref) = get_prop(obj, prop_type) else {
                continue;
            };
            if is_excluded_type(type_ref) {
                continue;
            }
            let Some(cat) = get_prop(obj, prop_cat) else {
                continue;
            };
            if cat == CAT_BUILDING {
                // Eject enemy infantry from garrisoned buildings/bunkers and tanks from Tank Bunkers.
                if get_prop(obj, prop_passengers).unwrap_or(0) > 0 {
                    set_mission_unload(obj);
                }
            } else if cat == CAT_INFANTRY || cat == CAT_VEHICLE {
                // Bind re-deploy veto first so stunned AI/human units cannot re-bag immediately,
                // then unpack any unit currently in deployed stance.
                if veto_trigger != 0 {
                    set_var(obj, var_no_deploy, lock_until);
                    let _ = unsafe { trigger_bind(veto_trigger, obj) };
                }
                if get_prop(obj, prop_deployed).unwrap_or(0) == 1 {
                    set_mission_unload(obj);
                }
            }
        }
        if res.next == 0 {
            break;
        }
        after = res.next;
    }
}

/// Executes the Yuri Super Dog's exact `33%` max-HP psionic recoil (`yuriDogRecoil`).
///
/// Called whenever `[SYDOG]` fires `[YuriDogPsiWave]`. Adjusts `Health` directly
/// (or invokes `Action::Kill` when fatal) rather than applying a self-damage
/// warhead so `VeteranArmor=1.5` does not reduce recoil on Veteran/Elite dogs.
/// `(strength + 1) / 3` rounds `300 -> 100 HP` (3 unhealed blasts = overload).
fn yuri_dog_recoil(subject: i64) {
    if subject == 0 {
        return;
    }
    let (prop_on_map, prop_strength, prop_health) =
        unsafe { (PROP_ON_MAP, PROP_STRENGTH, PROP_HEALTH) };

    if get_prop(subject, prop_on_map) != Some(1) {
        return;
    }
    let Some(strength) = get_prop(subject, prop_strength) else {
        return;
    };
    let Some(health) = get_prop(subject, prop_health) else {
        return;
    };
    if strength <= 0 {
        return;
    }
    let recoil = (strength + 1) / 3;
    if health <= recoil {
        kill_self(subject);
    } else {
        set_prop(subject, prop_health, health - recoil);
    }
}

// ============================================================================
// Exported Wasm Entry Points (Invoked by VERA20K)
// ============================================================================

/// Initializes cached property, action, variable, and excluded TechnoType IDs.
/// Invoked once by VERA20K when the module is loaded (including on save restore).
#[unsafe(no_mangle)]
pub extern "C" fn vera_init() {
    unsafe {
        if let Some(id) = lookup_id(NAME_PROPERTY, b"Type") {
            PROP_TYPE = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"Owner") {
            PROP_OWNER = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"Category") {
            PROP_CATEGORY = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"Health") {
            PROP_HEALTH = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"Strength") {
            PROP_STRENGTH = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"X") {
            PROP_X = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"Y") {
            PROP_Y = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"Cell") {
            PROP_CELL = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"PassengerCount") {
            PROP_PASSENGER_COUNT = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"Relation") {
            PROP_RELATION = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"Deployed") {
            PROP_DEPLOYED = id;
        }
        if let Some(id) = lookup_id(NAME_PROPERTY, b"OnMap") {
            PROP_ON_MAP = id;
        }

        if let Some(id) = lookup_id(NAME_ACTION_KIND, b"Kill") {
            ACT_KILL = id;
        }
        if let Some(id) = lookup_id(NAME_ACTION_KIND, b"SetMission") {
            ACT_SET_MISSION = id;
        }

        if let Some(id) = lookup_id(NAME_VARIABLE, b"barkNoDeployUntil") {
            VAR_NO_DEPLOY_UNTIL = id;
        }
        if let Some(id) = lookup_id(NAME_VARIABLE, b"deployVetoTrigger") {
            VAR_DEPLOY_VETO_TRIGGER = id;
        }

        let excluded: [&[u8]; 8] = [
            b"GACNST", b"NACNST", b"YACNST", b"AMCV", b"SMCV", b"PCV", b"YABIO", b"YAGRND",
        ];
        for (i, name) in excluded.iter().enumerate() {
            EXCLUDED_TYPES[i] = lookup_id(NAME_TECHNO_TYPE, name).unwrap_or(-1);
        }
    }
}

/// Dispatches batched INI-triggered Wasm actions written into `vera.delivery`.
///
/// Each `EventRecord` is 120 bytes:
/// - `[0..4]`   `key: i32` (`ACTION_KEY_BLAST = 1` or `ACTION_KEY_RECOIL = 2`)
/// - `[24..32]` `subject: ObjectRef` (the firing Super Dog)
#[unsafe(no_mangle)]
pub extern "C" fn on_events(ptr: *const u8, count: i32) {
    if ptr.is_null() || count <= 0 {
        return;
    }
    for i in 0..(count as usize) {
        let rec = unsafe {
            core::slice::from_raw_parts(ptr.add(i * EVENT_RECORD_SIZE), EVENT_RECORD_SIZE)
        };
        let key = i32::from_le_bytes([rec[0], rec[1], rec[2], rec[3]]);
        let subject = i64::from_le_bytes([
            rec[24], rec[25], rec[26], rec[27], rec[28], rec[29], rec[30], rec[31],
        ]);
        match key {
            ACTION_KEY_BLAST => super_dog_blast(subject),
            ACTION_KEY_RECOIL => yuri_dog_recoil(subject),
            _ => {}
        }
    }
}

/// Evaluates batched `DeployAllowed` decision queries for units bound to
/// `deployVetoTrigger`.
///
/// Each `DecideRecord` is 160 bytes:
/// - `[0..4]`     `key: i32` (`DECIDE_KEY_DEPLOY = 3`)
/// - `[24..32]`   `subject: ObjectRef` (unit attempting to deploy)
/// - `[136..144]` `result: i64` (written `0` to refuse deploy)
/// - `[144..148]` `handled: i32` (written `1` to override engine default)
#[unsafe(no_mangle)]
pub extern "C" fn on_decide(ptr: *mut u8, count: i32) {
    if ptr.is_null() || count <= 0 {
        return;
    }
    let var_no_deploy = unsafe { VAR_NO_DEPLOY_UNTIL };
    let now = i64::from(unsafe { frame() });
    for i in 0..(count as usize) {
        let rec = unsafe {
            core::slice::from_raw_parts_mut(ptr.add(i * DECIDE_RECORD_SIZE), DECIDE_RECORD_SIZE)
        };
        let key = i32::from_le_bytes([rec[0], rec[1], rec[2], rec[3]]);
        if key == DECIDE_KEY_DEPLOY {
            let subject = i64::from_le_bytes([
                rec[24], rec[25], rec[26], rec[27], rec[28], rec[29], rec[30], rec[31],
            ]);
            if let Some(until) = get_var(subject, var_no_deploy) {
                if now < until {
                    rec[136..144].copy_from_slice(&0i64.to_le_bytes()); // result = 0 (refuse)
                    rec[144..148].copy_from_slice(&1i32.to_le_bytes()); // handled = 1
                }
            }
        }
    }
}
