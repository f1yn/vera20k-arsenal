#!/usr/bin/env python3
"""Deterministic VERA20K rollup mod composer.

Assembles a playable VERA20K mod folder in-place from a declarative ``pack.toml``
manifest combining an optional full-replacement base mod (e.g. ``deezire20K``)
with one or more layered delta mods (e.g. ``dogs-of-war``).

Uses only the Python 3.11+ standard library so end users can run a pack's
``install.py`` directly with ``python3`` without installing extra packages.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import tomllib
from pathlib import Path
from typing import Any

MANIFEST_STATE_FILE = ".rollup-manifest.json"

REGISTRY_SECTIONS = {
    "InfantryTypes",
    "VehicleTypes",
    "AircraftTypes",
    "BuildingTypes",
    "Warheads",
    "Animations",
    "SuperWeaponTypes",
    "OverlayTypes",
    "SmudgeTypes",
    "VoxelAnims",
    "Particles",
    "ParticleSystems",
}

# Comma-separated list keys that should be unioned if multiple delta layers
# edit the same section rather than silently overwriting earlier layers.
UNION_LIST_KEYS = {"Wasm.Tags"}

# Files and directories inside source mods that are repo/tooling metadata rather
# than runtime VERA20K mod payload.
META_FILENAMES = {
    "mod.ini",
    "mod-files.txt",
    "readme.md",
    "license",
    "legal.md",
    ".gitignore",
    ".ds_store",
    "pack.toml",
    "install.py",
    MANIFEST_STATE_FILE,
}

META_EXTENSIONS = {".md", ".exe", ".bak"}

# Subdirectories that VERA20K actually loads at runtime.
RUNTIME_SUBDIRS = {"widescreen", "hd_art", "taunts", "campaigns"}

# Standard root INI names that VERA20K resolves from the mod folder (or retail).
STOCK_INI_NAMES = {
    "rules": "rulesmd.ini",
    "art": "artmd.ini",
    "ai": "aimd.ini",
    "sound": "soundmd.ini",
    "eva": "evamd.ini",
}


class RollupError(RuntimeError):
    """User-facing build failure with actionable guidance."""


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_ini_sections(path: Path, encoding: str = "latin-1") -> dict[str, list[tuple[str, str]]]:
    """Parse an INI file preserving key order and duplicate keys."""
    sections: dict[str, list[tuple[str, str]]] = {}
    current: list[tuple[str, str]] | None = None
    for raw in path.read_text(encoding=encoding).splitlines():
        line = raw.strip()
        if not line or line.startswith(";"):
            continue
        if line.startswith("[") and "]" in line:
            header = line[1 : line.index("]")].strip()
            current = sections.setdefault(header, [])
            continue
        if current is not None and "=" in line:
            key, val = line.split("=", 1)
            key = key.strip()
            # Preserve inline value content up to comment delimiter
            val = val.split(";", 1)[0].strip()
            current.append((key, val))
    return sections


def parse_mod_ini(path: Path) -> dict[str, dict[str, str]]:
    """Parse VERA20K's case-insensitive UTF-8 mod.ini."""
    out: dict[str, dict[str, str]] = {}
    if not path.is_file():
        return out
    current: dict[str, str] | None = None
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.split(";", 1)[0].strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            current = out.setdefault(line[1:-1].strip().lower(), {})
            continue
        if current is not None and "=" in line:
            k, v = line.split("=", 1)
            current[k.strip().lower()] = v.strip()
    return out


def parse_strings_ini(path: Path) -> list[tuple[str, str]]:
    """Parse [Strings] entries from a UTF-8 strings*.ini (keeping ';' in values)."""
    entries: list[tuple[str, str]] = []
    in_strings = False
    for raw in path.read_text(encoding="utf-8").splitlines():
        stripped = raw.strip()
        if not stripped or stripped.startswith(";"):
            continue
        if stripped.startswith("[") and stripped.endswith("]"):
            in_strings = stripped[1:-1].strip().lower() == "strings"
            continue
        if in_strings and "=" in raw:
            key, val = raw.split("=", 1)
            entries.append((key.strip(), val.strip()))
    return entries


def is_truthy(val: str | None) -> bool:
    return (val or "").strip().lower() in {"yes", "true", "1"}


def extract_delta_includes(mod_dir: Path, root_name: str, stock_name: str) -> tuple[list[str], set[str]]:
    """Return ordered delta INI filenames referenced by a layer's root INI.

    Returns ``(delta_filenames, wrapper_filenames_to_skip)``.
    """
    root_path = mod_dir / root_name
    if not root_path.is_file():
        raise RollupError(f"Layer '{mod_dir.name}' declares '{root_name}' in mod.ini, but file does not exist.")

    sections = parse_ini_sections(root_path)
    include_entries = sections.get("$Include") or sections.get("#include")
    if include_entries:
        deltas: list[str] = []
        for _, target in include_entries:
            if target.lower() == stock_name.lower():
                continue
            deltas.append(target)
        return deltas, {root_name.lower()}

    # Direct delta INI without an [$Include] wrapper.
    return [root_name], set()


def is_runtime_file(path: Path) -> bool:
    name_low = path.name.lower()
    if name_low in META_FILENAMES or name_low.startswith("."):
        return False
    if path.suffix.lower() in META_EXTENSIONS:
        return False
    return True


def clean_previous_generated(pack_dir: Path, preserve: set[str]) -> int:
    """Remove previously generated files recorded in the manifest state."""
    state_path = pack_dir / MANIFEST_STATE_FILE
    removed = 0
    if state_path.is_file():
        try:
            prev = json.loads(state_path.read_text(encoding="utf-8"))
            for rel in sorted(prev.get("generated_files", []), reverse=True):
                if rel.lower() in preserve:
                    continue
                target = pack_dir / rel
                if target.is_file() or target.is_symlink():
                    target.unlink()
                    removed += 1
            # Clean up any empty subdirectories left behind by previous installs.
            for rel_dir in sorted(prev.get("generated_dirs", []), reverse=True):
                if rel_dir.lower() in preserve:
                    continue
                d = pack_dir / rel_dir
                if d.is_dir():
                    try:
                        d.rmdir()
                    except OSError:
                        pass
        except (OSError, json.JSONDecodeError):
            pass
    return removed


def copy_file_checked(
    src: Path,
    dest: Path,
    owner: str,
    provenance: dict[str, tuple[str, str]],
    pack_dir: Path,
    *,
    allow_overwrite: bool = False,
) -> None:
    rel = dest.relative_to(pack_dir).as_posix()
    rel_key = rel.lower()
    digest = sha256_file(src)
    if rel_key in provenance and not allow_overwrite:
        prev_owner, prev_digest = provenance[rel_key]
        if prev_digest != digest:
            raise RollupError(
                f"Asset collision on '{rel}': provided by both '{prev_owner}' and '{owner}' with different contents."
            )
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dest)
    provenance[rel_key] = (owner, digest)


def validate_registry_slots(
    base_rules: Path | None,
    layer_deltas: list[tuple[str, Path]],
) -> None:
    """Detect colliding numeric registry indices across base and delta rules INIs."""
    seen: dict[str, dict[str, tuple[str, str]]] = {s: {} for s in REGISTRY_SECTIONS}

    def ingest(source_label: str, ini_path: Path, is_base: bool) -> None:
        sections = parse_ini_sections(ini_path)
        for sec_name in REGISTRY_SECTIONS:
            for key, val in sections.get(sec_name, []):
                if key == "+" or not key:
                    continue
                k_low = key.lower()
                if k_low in seen[sec_name]:
                    prev_src, prev_val = seen[sec_name][k_low]
                    if prev_val.lower() != val.lower():
                        raise RollupError(
                            f"Registry slot collision in [{sec_name}] key '{key}': "
                            f"'{prev_src}' defines '{prev_val}' while '{source_label}' defines '{val}'. "
                            f"Switch delta mods to Ares '+=' syntax or assign non-overlapping slots."
                        )
                else:
                    seen[sec_name][k_low] = (source_label, val)

    if base_rules is not None and base_rules.is_file():
        ingest("base:rulesmd.ini", base_rules, is_base=True)
    for mod_name, delta_path in layer_deltas:
        ingest(f"{mod_name}/{delta_path.name}", delta_path, is_base=False)


def collect_union_list_merges(layer_deltas: list[tuple[str, Path]]) -> dict[str, dict[str, list[str]]]:
    """Find sections where 2+ delta layers set a unionable comma-list key (e.g. Wasm.Tags)."""
    per_section: dict[str, dict[str, list[tuple[str, list[str]]]]] = {}
    for mod_name, delta_path in layer_deltas:
        sections = parse_ini_sections(delta_path)
        for sec_name, pairs in sections.items():
            for key, val in pairs:
                if key in UNION_LIST_KEYS and val:
                    items = [x.strip() for x in val.split(",") if x.strip()]
                    per_section.setdefault(sec_name, {}).setdefault(key, []).append((mod_name, items))

    merges: dict[str, dict[str, list[str]]] = {}
    for sec_name, key_map in per_section.items():
        for key, sources in key_map.items():
            if len(sources) > 1:
                combined: list[str] = []
                for _, items in sources:
                    for item in items:
                        if item not in combined:
                            combined.append(item)
                merges.setdefault(sec_name, {})[key] = combined
    return merges


def compose_pack(pack_dir: Path, *, mods_root: Path | None = None, dry_run: bool = False) -> dict[str, Any]:
    pack_dir = pack_dir.resolve()
    manifest_path = pack_dir / "pack.toml"
    if not manifest_path.is_file():
        raise RollupError(f"Missing pack manifest: {manifest_path}")

    cfg = tomllib.loads(manifest_path.read_text(encoding="utf-8"))
    pack_meta = cfg.get("pack", {})
    base_cfg = cfg.get("base")
    layers_cfg = cfg.get("layers", [])

    if mods_root is None:
        mods_root = pack_dir.parent
    mods_root = mods_root.resolve()

    pack_name = pack_meta.get("name") or pack_dir.name
    pack_version = str(pack_meta.get("version", "0.1.0"))
    pack_author = pack_meta.get("author", "")
    pack_about = pack_meta.get("about", "")
    pack_terms = pack_meta.get("terms", "")
    pack_needs = pack_meta.get("needs", "")
    rules_root_name = pack_meta.get("rules_file", "pack-rules.ini")
    art_root_name = pack_meta.get("art_file", "pack-art.ini")

    for field_name, value in (("About", pack_about), ("Terms", pack_terms)):
        if len(value) > 300:
            raise RollupError(
                f"pack.toml [pack] {field_name.lower()} is {len(value)} chars (VERA20K mod.ini truncates display fields at 300 chars)."
            )

    # 1. Validate base mod (if configured).
    base_dir: Path | None = None
    base_mod_ini: dict[str, dict[str, str]] = {}
    if base_cfg:
        base_slug = base_cfg["mod"]
        base_dir = mods_root / base_slug
        required_files = list(base_cfg.get("required_files", []))
        missing: list[str] = []
        if not base_dir.is_dir():
            missing = required_files or [f"{base_slug}/ directory"]
        else:
            missing = [f for f in required_files if not (base_dir / f).is_file()]

        if missing:
            setup_doc = base_cfg.get("setup_doc", f"{base_slug}/README.md")
            setup_cmd = base_cfg.get("setup_command", "")
            lines = [
                f"Required base mod '{base_slug}' is not prepared in {base_dir}.",
                f"Missing: {', '.join(missing)}",
                "",
                "Prepare it locally first:",
                f"  1. Follow {mods_root / setup_doc}",
            ]
            if setup_cmd:
                lines.append(f"  2. Run: {setup_cmd}")
            lines.append(f"  3. Re-run: python3 {pack_dir / 'install.py'}")
            raise RollupError("\n".join(lines))
        base_mod_ini = parse_mod_ini(base_dir / "mod.ini")

    # 2. Validate layer mods and collect metadata before mutating disk.
    resolved_layers: list[dict[str, Any]] = []
    for entry in layers_cfg:
        slug = entry["mod"]
        layer_dir = mods_root / slug
        if not layer_dir.is_dir():
            raise RollupError(f"Layer mod '{slug}' not found at {layer_dir}.")
        mod_ini = parse_mod_ini(layer_dir / "mod.ini")
        files_sec = mod_ini.get("files", {})
        ext_sec = mod_ini.get("extensions", {})
        hud_sec = mod_ini.get("hud", {})

        skip_names: set[str] = set()
        rules_deltas: list[str] = []
        art_deltas: list[str] = []

        if "rules" in files_sec:
            rules_deltas, skipped = extract_delta_includes(layer_dir, files_sec["rules"], STOCK_INI_NAMES["rules"])
            skip_names |= skipped
        elif (layer_dir / "rulesmd.ini").is_file():
            raise RollupError(
                f"Layer '{slug}' ships a full 'rulesmd.ini' without a layered [Files] Rules wrapper; "
                "only the [base] mod may replace rulesmd.ini wholesale."
            )

        if "art" in files_sec:
            art_deltas, skipped = extract_delta_includes(layer_dir, files_sec["art"], STOCK_INI_NAMES["art"])
            skip_names |= skipped
        elif (layer_dir / "artmd.ini").is_file():
            raise RollupError(
                f"Layer '{slug}' ships a full 'artmd.ini' without a layered [Files] Art wrapper; "
                "only the [base] mod may replace artmd.ini wholesale."
            )

        resolved_layers.append(
            {
                "slug": slug,
                "dir": layer_dir,
                "mod_ini": mod_ini,
                "extensions": ext_sec,
                "hud": hud_sec,
                "rules_deltas": rules_deltas,
                "art_deltas": art_deltas,
                "skip_names": skip_names,
            }
        )

    # 3. Validate Wasm module count (single rules.wasm / ui.wasm per VERA20K mod).
    wasm_sources: dict[str, list[tuple[str, Path]]] = {"rules.wasm": [], "ui.wasm": []}
    if base_dir is not None:
        for wname in wasm_sources:
            wp = base_dir / wname
            if wp.is_file():
                wasm_sources[wname].append((base_dir.name, wp))
    for layer in resolved_layers:
        for wname in wasm_sources:
            wp = layer["dir"] / wname
            if wp.is_file():
                wasm_sources[wname].append((layer["slug"], wp))

    for wname, sources in wasm_sources.items():
        if len(sources) > 1:
            names = ", ".join(s for s, _ in sources)
            raise RollupError(
                f"Multiple mods supply '{wname}' ({names}). VERA20K loads only one '{wname}' per mod; "
                "compose their Rust logic crates in a Cargo workspace cdylib before bundling both."
            )

    # 4. Validate INI registry slots and check for unionable list keys.
    all_rule_deltas: list[tuple[str, Path]] = []
    for layer in resolved_layers:
        for delta_name in layer["rules_deltas"]:
            delta_path = layer["dir"] / delta_name
            if not delta_path.is_file():
                raise RollupError(f"Layer '{layer['slug']}' references missing rules delta '{delta_name}'.")
            all_rule_deltas.append((layer["slug"], delta_path))

    base_rules_path = (base_dir / "rulesmd.ini") if base_dir is not None else None
    validate_registry_slots(base_rules_path, all_rule_deltas)
    union_merges = collect_union_list_merges(all_rule_deltas)

    # 5. Merge strings.ini and strings.<lang>.ini across base + layers.
    merged_strings: dict[str, list[tuple[str, str, str]]] = {}
    string_sources: list[tuple[str, Path]] = []
    if base_dir is not None:
        string_sources.append((base_dir.name, base_dir))
    for layer in resolved_layers:
        string_sources.append((layer["slug"], layer["dir"]))

    for owner, sdir in string_sources:
        for p in sorted(sdir.iterdir()):
            if not p.is_file():
                continue
            low = p.name.lower()
            if low == "strings.ini" or (low.startswith("strings.") and low.endswith(".ini")):
                entries = parse_strings_ini(p)
                bucket = merged_strings.setdefault(low, [])
                existing = {k.lower(): (o, v) for o, k, v in bucket}
                for k, v in entries:
                    if k.lower() in existing:
                        prev_owner, prev_val = existing[k.lower()]
                        if prev_val != v:
                            raise RollupError(
                                f"String key collision in '{low}' for key '{k}': "
                                f"'{prev_owner}' has {prev_val!r} vs '{owner}' has {v!r}."
                            )
                    else:
                        bucket.append((owner, k, v))
                        existing[k.lower()] = (owner, v)

    # 6. Collect extensions and HUD unions.
    extensions: dict[str, bool] = {}
    hud: dict[str, bool] = {}
    for ini_map in [base_mod_ini, *(l["mod_ini"] for l in resolved_layers)]:
        for k, v in ini_map.get("extensions", {}).items():
            if is_truthy(v):
                extensions[k] = True
        for k, v in ini_map.get("hud", {}).items():
            if is_truthy(v):
                hud[k] = True

    if dry_run:
        return {
            "pack": pack_name,
            "base": base_dir.name if base_dir else None,
            "layers": [l["slug"] for l in resolved_layers],
            "extensions": sorted(extensions),
            "wasm": {k: [s for s, _ in v] for k, v in wasm_sources.items() if v},
            "dry_run": True,
        }

    # 7. Clean previously generated artifacts before writing fresh deterministic output.
    preserve = {"readme.md", ".gitignore", "license", "pack.toml", "install.py", MANIFEST_STATE_FILE}
    clean_previous_generated(pack_dir, preserve)

    provenance: dict[str, tuple[str, str]] = {}
    generated_dirs: set[str] = set()

    def stage_dir_payload(owner: str, src_dir: Path, skip_extra: set[str]) -> None:
        for entry in sorted(src_dir.iterdir(), key=lambda p: p.name.lower()):
            name_low = entry.name.lower()
            if entry.is_file():
                if not is_runtime_file(entry):
                    continue
                if name_low in skip_extra:
                    continue
                if name_low in {"rules.wasm", "ui.wasm", "strings.ini"} or (
                    name_low.startswith("strings.") and name_low.endswith(".ini")
                ):
                    continue
                copy_file_checked(entry, pack_dir / entry.name, owner, provenance, pack_dir)
            elif entry.is_dir() and name_low in RUNTIME_SUBDIRS:
                for sub in sorted(entry.rglob("*")):
                    if sub.is_file() and not sub.name.startswith("."):
                        rel = sub.relative_to(src_dir)
                        for parent in rel.parents:
                            if parent != Path("."):
                                generated_dirs.add(parent.as_posix())
                        copy_file_checked(sub, pack_dir / rel, owner, provenance, pack_dir)

    # Stage base mod files first.
    if base_dir is not None:
        stage_dir_payload(base_dir.name, base_dir, set())

    # Stage each delta layer's files and record include chains.
    rules_includes: list[str] = [STOCK_INI_NAMES["rules"]]
    art_includes: list[str] = [STOCK_INI_NAMES["art"]]

    for layer in resolved_layers:
        stage_dir_payload(layer["slug"], layer["dir"], layer["skip_names"])
        for delta_name in layer["rules_deltas"]:
            if delta_name.lower() not in {x.lower() for x in rules_includes}:
                rules_includes.append(delta_name)
        for delta_name in layer["art_deltas"]:
            if delta_name.lower() not in {x.lower() for x in art_includes}:
                art_includes.append(delta_name)

    # Write union-list merge tail INI if multiple delta layers share Wasm.Tags on a section.
    if union_merges:
        merges_name = "arsenal-merges.ini"
        lines = ["; Auto-generated comma-list key merges across rollup layers.", ""]
        for sec_name in sorted(union_merges):
            lines.append(f"[{sec_name}]")
            for key in sorted(union_merges[sec_name]):
                lines.append(f"{key}={','.join(union_merges[sec_name][key])}")
            lines.append("")
        merges_path = pack_dir / merges_name
        merges_path.write_text("\n".join(lines), encoding="utf-8")
        provenance[merges_name.lower()] = ("rollup:generated", sha256_file(merges_path))
        rules_includes.append(merges_name)

    # Copy single rules.wasm / ui.wasm if present.
    for wname, sources in wasm_sources.items():
        if len(sources) == 1:
            owner, src_wasm = sources[0]
            copy_file_checked(src_wasm, pack_dir / wname, owner, provenance, pack_dir)

    # Write merged strings*.ini files.
    for sname, entries in sorted(merged_strings.items()):
        lines = [f"; Generated {sname} for {pack_name} — do not edit by hand.", "[Strings]"]
        for _, k, v in entries:
            lines.append(f"{k}={v}")
        out_path = pack_dir / sname
        out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        provenance[sname.lower()] = ("rollup:generated", sha256_file(out_path))

    # Write root [$Include] wrappers.
    def write_include_root(filename: str, targets: list[str]) -> None:
        lines = [
            f"; Generated {filename} for {pack_name} — do not edit by hand.",
            "[$Include]",
        ]
        for idx, target in enumerate(targets, start=1):
            lines.append(f"{idx}={target}")
        out_path = pack_dir / filename
        out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        provenance[filename.lower()] = ("rollup:generated", sha256_file(out_path))

    write_include_root(rules_root_name, rules_includes)
    write_include_root(art_root_name, art_includes)

    # Write unified mod.ini.
    mod_lines = [
        "[Mod]",
        f"Name={pack_name}",
        f"Version={pack_version}",
    ]
    if pack_author:
        mod_lines.append(f"Author={pack_author}")
    if pack_about:
        mod_lines.append(f"About={pack_about}")
    if pack_terms:
        mod_lines.append(f"Terms={pack_terms}")
    if pack_needs:
        mod_lines.append(f"Needs={pack_needs}")

    mod_lines.extend(["", "[Files]", f"Rules={rules_root_name}", f"Art={art_root_name}"])

    if extensions:
        # Preserve canonical capitalization for VERA20K's supported extension keys.
        ext_names = {"ares": "Ares", "phobos": "Phobos", "kratos": "Kratos"}
        mod_lines.extend(["", "[Extensions]"])
        for k in sorted(extensions):
            mod_lines.append(f"{ext_names.get(k.lower(), k)}=yes")

    if hud:
        hud_names = {
            "unitcommandpanel": "UnitCommandPanel",
            "radarcoverage": "RadarCoverage",
        }
        mod_lines.extend(["", "[HUD]"])
        for k in sorted(hud):
            mod_lines.append(f"{hud_names.get(k.lower(), k)}=yes")

    mod_ini_path = pack_dir / "mod.ini"
    mod_ini_path.write_text("\n".join(mod_lines) + "\n", encoding="utf-8")
    provenance["mod.ini"] = ("rollup:generated", sha256_file(mod_ini_path))

    # Write deterministic state manifest (for clean idempotent re-runs & verification).
    generated_files = sorted(
        p.relative_to(pack_dir).as_posix()
        for p in pack_dir.rglob("*")
        if p.is_file() and p.relative_to(pack_dir).as_posix().lower() in provenance
    )
    state = {
        "pack": pack_name,
        "version": pack_version,
        "base": base_dir.name if base_dir else None,
        "layers": [l["slug"] for l in resolved_layers],
        "rules_includes": rules_includes,
        "art_includes": art_includes,
        "extensions": sorted(extensions),
        "generated_files": generated_files,
        "generated_dirs": sorted(generated_dirs),
    }
    (pack_dir / MANIFEST_STATE_FILE).write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    return state


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Assemble a VERA20K rollup mod from a pack.toml manifest.")
    parser.add_argument("pack_dir", type=Path, help="Path to the rollup mod folder containing pack.toml.")
    parser.add_argument(
        "--mods-root",
        type=Path,
        default=None,
        help="Parent Mods/ directory containing source mods (defaults to pack_dir's parent).",
    )
    parser.add_argument("--dry-run", action="store_true", help="Validate inputs and collisions without writing files.")
    args = parser.parse_args(argv)

    try:
        result = compose_pack(args.pack_dir, mods_root=args.mods_root, dry_run=args.dry_run)
    except RollupError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if args.dry_run:
        print(json.dumps(result, indent=2))
        return 0

    print(f"Assembled '{result['pack']}' v{result['version']} in {args.pack_dir.resolve()}")
    if result["base"]:
        print(f"  Base:   {result['base']}")
    print(f"  Layers: {', '.join(result['layers']) or '(none)'}")
    print(f"  Rules:  {' -> '.join(result['rules_includes'])}")
    print(f"  Art:    {' -> '.join(result['art_includes'])}")
    print(f"  Files:  {len(result['generated_files'])} generated")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
