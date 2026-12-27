#!/usr/bin/env python3
"""Optional deterministic installer for Vera20K Arsenal (Flynn's VERA20K Mod Arsenal)."""
from __future__ import annotations

import sys
from pathlib import Path

PACK_DIR = Path(__file__).resolve().parent
MODS_ROOT = PACK_DIR.parent
TOOLS_ROOT = MODS_ROOT / "tools"

if str(TOOLS_ROOT) not in sys.path:
    sys.path.insert(0, str(TOOLS_ROOT))

from vera_tools.compose_rollup import main as compose_main

# Neutral startup splash and shell chrome overrides so the rollup presents a
# clean loading/menu screen while VERA20K's own UI displays the active mod.
SPLASH_TIDY_STRINGS: tuple[tuple[str, str], ...] = (
    ("GUI:LoadingEx", "Loading..."),
    ("GUI:Version", "Version"),
)


def splash_tidy(pack_dir: Path) -> None:
    """Restore neutral splash and loading-screen UI strings in the rollup's strings.ini."""
    strings_path = pack_dir / "strings.ini"
    existing_lines: list[str] = []
    if strings_path.is_file():
        existing_lines = strings_path.read_text(encoding="utf-8").splitlines()

    tidy_keys = {k.lower() for k, _ in SPLASH_TIDY_STRINGS}
    filtered: list[str] = []
    in_strings = False
    has_strings_header = False

    for line in existing_lines:
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            in_strings = stripped[1:-1].strip().lower() == "strings"
            if in_strings:
                has_strings_header = True
            filtered.append(line)
            continue
        if in_strings and "=" in line and not stripped.startswith(";"):
            key = line.split("=", 1)[0].strip().lower()
            if key in tidy_keys:
                continue
        filtered.append(line)

    if not has_strings_header:
        if filtered:
            filtered.append("")
        filtered.append("[Strings]")

    for key, value in SPLASH_TIDY_STRINGS:
        filtered.append(f"{key}={value}")

    strings_path.write_text("\n".join(filtered) + "\n", encoding="utf-8")


def main() -> int:
    argv = sys.argv[1:]
    code = compose_main([str(PACK_DIR), "--mods-root", str(MODS_ROOT), *argv])
    if code == 0 and "--dry-run" not in argv:
        splash_tidy(PACK_DIR)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
