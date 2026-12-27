#!/usr/bin/env python3
"""Verification script for the Dogs of War VERA20K mod."""

from __future__ import annotations

import argparse
import json
import pathlib
import struct
import subprocess
import sys


MOD_DIR = pathlib.Path(__file__).resolve().parent.parent
REPO_ROOT = MOD_DIR.parent.parent
DEFAULT_ASSET_BIN = (
    REPO_ROOT / "target" / "owned-worktrees" / "3f9507e2a8d665aa" / "debug" / "asset"
)

CAMEOS = [
    "superdog_allied.png",
    "superdog_soviet.png",
    "superdog_yuri.png",
    "dog_base_yuri.png",
]

PALETTES = [
    "ydogtem.pal",
    "ydogsno.pal",
    "ydogurb.pal",
    "ydogdes.pal",
    "ydoglun.pal",
    "ydogubn.pal",
]

UNITS = {
    "SADOG": ("ADOG", "superdog_allied.png", "SuperDogSequence", None),
    "SDOG": ("DOG", "superdog_soviet.png", "SuperDogSequence", None),
    "SYDOG": ("ADOG", "superdog_yuri.png", "SuperDogSequence", "ydog"),
    "YBASEDOG": ("ADOG", "dog_base_yuri.png", "DogSequence", "ydog"),
}

FORBIDDEN_GIT_SUFFIXES = (".mix", ".shp")
FORBIDDEN_GIT_BASENAMES = {"rulesmd.ini", "artmd.ini", "SYDOG.png", "SYDOG.mask.png"}


def read_vera_gamedir(vera_ini: pathlib.Path) -> str | None:
    if not vera_ini.is_file():
        return None
    in_paths = False
    for raw in vera_ini.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith(";"):
            continue
        if line.startswith("[") and line.endswith("]"):
            in_paths = line[1:-1].strip().lower() == "paths"
            continue
        if in_paths and "=" in line:
            k, v = line.split("=", 1)
            if k.strip().lower() == "gamedir":
                return v.strip()
    return None


def check_png_60x48_rgba(path: pathlib.Path) -> tuple[int, int, int]:
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path.name}: not a valid PNG")
    length, chunk_type = struct.unpack(">I4s", data[8:16])
    if chunk_type != b"IHDR" or length < 13:
        raise ValueError(f"{path.name}: missing IHDR chunk")
    width, height, bit_depth, color_type = struct.unpack(">IIBB", data[16:26])
    if (width, height) != (60, 48):
        raise ValueError(f"{path.name}: expected 60x48, got {width}x{height}")
    if color_type != 6:
        raise ValueError(f"{path.name}: expected RGBA (color_type=6), got {color_type}")
    return width, height, bit_depth


def run_cmd(cmd: list[str]) -> str:
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(
            f"Command failed ({res.returncode}): {' '.join(cmd)}\n"
            f"stdout: {res.stdout}\nstderr: {res.stderr}"
        )
    return res.stdout


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify Dogs of War mod deliverables.")
    parser.add_argument("--asset-bin", type=pathlib.Path, default=DEFAULT_ASSET_BIN)
    parser.add_argument("--ra2-dir", type=str, default=None)
    args = parser.parse_args()

    asset_bin: pathlib.Path = args.asset_bin
    if not asset_bin.is_file():
        print(f"ERROR: asset binary not found at {asset_bin}", file=sys.stderr)
        return 1

    ra2_dir = args.ra2_dir or read_vera_gamedir(REPO_ROOT / "VERA.INI")
    if not ra2_dir or not pathlib.Path(ra2_dir).is_dir():
        print(f"ERROR: retail RA2/YR GameDir not found: {ra2_dir}", file=sys.stderr)
        return 1

    # 1. Check 60x48 RGBA cameos and 768-byte ydog theater palettes at mod root
    print("[1/5] Checking root cameo PNGs and ydog palettes...")
    for name in CAMEOS:
        p = MOD_DIR / name
        if not p.is_file():
            print(f"ERROR: missing cameo {p}", file=sys.stderr)
            return 1
        w, h, bpp = check_png_60x48_rgba(p)
        print(f"  OK {name}: {w}x{h} RGBA ({bpp}-bit)")
    for name in PALETTES:
        p = MOD_DIR / name
        if not p.is_file() or p.stat().st_size != 768:
            print(f"ERROR: missing or invalid palette {p} (expected 768 bytes)", file=sys.stderr)
            return 1
    print(f"  OK ydog*.pal: {len(PALETTES)} theater palettes (768 bytes each)")

    # 2. Strict INI expansion
    print("[2/5] Running asset ini-expand --strict...")
    for ini_file in ("dow-rules.ini", "dow-art.ini"):
        run_cmd([
            str(asset_bin),
            "ini-expand",
            ini_file,
            "--mod-dir",
            str(MOD_DIR),
            "--ra2-dir",
            ra2_dir,
            "--strict",
        ])
        print(f"  OK {ini_file}")

    # 3. Art resolution for SADOG, SDOG, SYDOG, YBASEDOG
    print("[3/5] Checking art resolution (ini-get + art-for)...")
    for unit, (expected_img, expected_cameo, expected_seq, expected_pal) in UNITS.items():
        checks = [
            ("Image", expected_img),
            ("CameoPicture", expected_cameo),
            ("Sequence", expected_seq),
        ]
        if expected_pal is not None:
            checks.append(("Palette", expected_pal))
        for key, expected in checks:
            out = run_cmd([
                str(asset_bin),
                "ini-get",
                unit,
                key,
                "--domain",
                "art",
                "--reader",
                "raw",
                "--mod-dir",
                str(MOD_DIR),
                "--ra2-dir",
                ra2_dir,
            ])
            val = json.loads(out)["accessor_result"]
            if val != expected:
                print(
                    f"ERROR: [{unit}] {key}={val!r}, expected {expected!r}",
                    file=sys.stderr,
                )
                return 1

        art_out = run_cmd([
            str(asset_bin),
            "art-for",
            unit,
            "--image",
            expected_img,
            "--mod-dir",
            str(MOD_DIR),
            "--ra2-dir",
            ra2_dir,
        ])
        art_data = json.loads(art_out)
        shp_hits = [c["name"] for c in art_data["shp_candidates"] if c.get("exists")]
        if not shp_hits:
            print(f"ERROR: {unit} ({expected_img}) has no existing SHP candidate", file=sys.stderr)
            return 1
        print(
            f"  OK {unit}: Image={expected_img} ({shp_hits[0]}), "
            f"Cameo={expected_cameo}, Sequence={expected_seq}"
        )

    # 4. Wasm validation
    print("[4/5] Checking rules.wasm with asset wasm-check...")
    wasm_path = MOD_DIR / "rules.wasm"
    if not wasm_path.is_file():
        print(f"ERROR: missing {wasm_path}", file=sys.stderr)
        return 1
    wasm_out = run_cmd([str(asset_bin), "wasm-check", str(wasm_path)]).strip()
    wasm_json = json.loads(wasm_out)
    if not wasm_json.get("ok"):
        print(f"ERROR: wasm-check failed: {wasm_out}", file=sys.stderr)
        return 1
    print(f"  OK rules.wasm: {wasm_out}")

    # 5. Git hygiene check (tracked + untracked non-ignored files)
    print("[5/5] Checking Git-visible files for retail EA assets...")
    git_res = subprocess.run(
        ["git", "-C", str(MOD_DIR), "ls-files", "--cached", "--others", "--exclude-standard"],
        capture_output=True,
        text=True,
    )
    if git_res.returncode == 0:
        for rel in git_res.stdout.splitlines():
            base = pathlib.Path(rel).name
            if base in FORBIDDEN_GIT_BASENAMES or base.lower().endswith(FORBIDDEN_GIT_SUFFIXES):
                print(f"ERROR: forbidden retail/derived file tracked by Git: {rel}", file=sys.stderr)
                return 1
        print("  OK zero retail EA files tracked by Git")
    else:
        print("  SKIP (not a git working tree)")

    print("ALL CHECKS PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
