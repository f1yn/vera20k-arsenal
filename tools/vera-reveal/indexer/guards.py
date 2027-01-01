"""Read-only extractors for VERA20K architecture guards and docs.

Adheres to INV-01: every file is opened read-only, nothing is written under
the upstream repository root.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
import re

CLIENT_LAYER_FALLBACK: tuple[str, ...] = (
    "Entry",
    "Capture",
    "Navigation",
    "Pages",
    "Menus",
    "Presentation",
    "Input",
    "Messages",
    "Services",
    "Match",
    "Leaf",
    "Render",
    "Ui",
    "Audio",
    "I18n",
)

_LAYER_RULE_ENTRY_RE = re.compile(r'\(\s*"([a-z_]+)"\s*,\s*&\[([^\]]*)\]\s*\)')
_LAYER_TARGET_RE = re.compile(r'"([a-z_]+)"')
_CLIENT_LAYER_ENTRY_RE = re.compile(r'\(\s*"([^"]+)"\s*,\s*Layer::([A-Za-z0-9_]+)\s*\)')
_LAYER_PIN_ENTRY_RE = re.compile(
    r'\(\s*"([^"]+)"\s*,\s*Layer::([A-Za-z0-9_]+)\s*,\s*([0-9]+)\s*,?\s*\)'
)
_COLD_ORCHESTRATOR_RE = re.compile(r'\(\s*"([^"]+)"\s*,')
_POOL_PIN_RE = re.compile(r'\(\s*"([^"]+)"\s*,\s*([0-9]+)\s*,')
_ENUM_LAYER_VARIANT_RE = re.compile(r"(?m)^[ \t]+([A-Z][A-Za-z0-9_]*)[ \t]*,")
_SIM_BORROW_RE = re.compile(r"&\s*(mut\s+)?(?:[A-Za-z0-9_]+::)*Simulation\b")
_HEADING_RE = re.compile(r"(?m)^(#{1,3})[ \t]+(.+?)[ \t]*#*[ \t]*$")
_RUST_PATH_RE = re.compile(r"(?<![A-Za-z0-9_./-])([A-Za-z0-9_./-]+\.rs)\b")


@dataclass(frozen=True)
class DocRef:
    """A docs/en markdown page and the entities it explicitly references."""

    rel_path: str
    title: str
    headings: tuple[str, ...]
    crate_names: tuple[str, ...]
    subsystem_names: tuple[str, ...]
    file_paths: tuple[str, ...]


@dataclass(frozen=True)
class GuardAnnotations:
    """All architecture-guard annotations extracted read-only from a checkout."""

    layer_rules: dict[str, tuple[str, ...]]
    client_layers: tuple[tuple[str, int], ...]
    client_layer_names: tuple[str, ...]
    layer_pins: dict[str, int]
    hot_parallel_ecs: frozenset[str]
    cold_frame_orchestrators: frozenset[str]
    pool_entry_pins: dict[str, int]

    def src_relative(self, rel_path: str) -> str:
        """Return a path relative to src/ (client guard tables live under src/)."""
        norm = rel_path.replace("\\", "/")
        return norm[4:] if norm.startswith("src/") else norm

    def client_layer_of(self, rel_path: str) -> int:
        """Resolve the longest-prefix CLIENT_LAYERS tier, or -1 if unplaced."""
        src_rel = self.src_relative(rel_path)
        best: tuple[int, int] | None = None
        for prefix, layer in self.client_layers:
            if src_rel.startswith(prefix):
                if best is None or len(prefix) > best[0]:
                    best = (len(prefix), layer)
        return best[1] if best is not None else -1

    def layer_pin_count(self, rel_path: str) -> int:
        """Return the number of pinned upward layer names for a file."""
        norm = rel_path.replace("\\", "/")
        if norm in self.layer_pins:
            return self.layer_pins[norm]
        src_key = "src/" + self.src_relative(norm)
        return self.layer_pins.get(src_key, 0)


def _read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _block_after(text: str, marker: str) -> str:
    start = text.find(marker)
    if start == -1:
        return ""
    end = text.find("];", start)
    if end == -1:
        return text[start:]
    return text[start : end + 2]


def _normalize_src_path(raw: str) -> str:
    norm = raw.replace("\\", "/").lstrip("./")
    return norm if norm.startswith("src/") else f"src/{norm}"


def _parse_layer_names(text: str) -> tuple[str, ...]:
    start = text.find("enum Layer")
    if start != -1:
        end = text.find("\n}", start)
        if end != -1:
            names = tuple(_ENUM_LAYER_VARIANT_RE.findall(text[start:end]))
            if len(names) == len(CLIENT_LAYER_FALLBACK):
                return names
    return CLIENT_LAYER_FALLBACK


def _parse_layer_rules(root: Path) -> dict[str, tuple[str, ...]]:
    text = _read_text(root / "src" / "architecture_guards" / "mod.rs")
    block = _block_after(text, "const LAYER_RULES:")
    rules: dict[str, tuple[str, ...]] = {}
    for match in _LAYER_RULE_ENTRY_RE.finditer(block):
        rules[match.group(1)] = tuple(_LAYER_TARGET_RE.findall(match.group(2)))
    return rules


def _parse_client_layers(root: Path) -> tuple[tuple[tuple[str, int], ...], tuple[str, ...]]:
    text = _read_text(root / "src" / "architecture_guards" / "client_layers.rs")
    names = _parse_layer_names(text)
    indices = {name: idx for idx, name in enumerate(names)}
    block = _block_after(text, "const CLIENT_LAYERS:")
    layers: list[tuple[str, int]] = []
    for match in _CLIENT_LAYER_ENTRY_RE.finditer(block):
        prefix = match.group(1)
        layer_name = match.group(2)
        layer_idx = indices.get(layer_name)
        if layer_idx is not None:
            layers.append((prefix, layer_idx))
    return tuple(layers), names


def _parse_layer_pins(root: Path) -> dict[str, int]:
    text = _read_text(root / "src" / "architecture_guards" / "client_layers.rs")
    block = _block_after(text, "const LAYER_PINS:")
    pins: dict[str, int] = {}
    for match in _LAYER_PIN_ENTRY_RE.finditer(block):
        key = _normalize_src_path(match.group(1))
        pins[key] = pins.get(key, 0) + int(match.group(3))
    return pins


def _parse_string_list_block(text: str, marker: str) -> frozenset[str]:
    block = _block_after(text, marker)
    return frozenset(
        _normalize_src_path(m.group(1))
        for m in re.finditer(r'"([^"]+)"', block)
    )


def _parse_cold_orchestrators(text: str) -> frozenset[str]:
    block = _block_after(text, "const COLD_FRAME_ORCHESTRATORS:")
    return frozenset(
        _normalize_src_path(match.group(1))
        for match in _COLD_ORCHESTRATOR_RE.finditer(block)
    )


def _parse_pool_pins(text: str) -> dict[str, int]:
    block = _block_after(text, "const POOL_ENTRY_PINS:")
    pins: dict[str, int] = {}
    for match in _POOL_PIN_RE.finditer(block):
        key = _normalize_src_path(match.group(1))
        pins[key] = max(pins.get(key, 0), int(match.group(2)))
    return pins


def extract_guard_annotations(root: Path) -> GuardAnnotations:
    """Extract all architecture-guard tables read-only from root."""
    root = Path(root)
    client_layers, layer_names = _parse_client_layers(root)
    ecs_text = _read_text(root / "src" / "architecture_guards" / "ecs_ownership.rs")
    shared_text = _read_text(root / "src" / "architecture_guards" / "shared_state.rs")
    return GuardAnnotations(
        layer_rules=_parse_layer_rules(root),
        client_layers=client_layers,
        client_layer_names=layer_names,
        layer_pins=_parse_layer_pins(root),
        hot_parallel_ecs=_parse_string_list_block(ecs_text, "const HOT_PARALLEL_ECS_MODULES:"),
        cold_frame_orchestrators=_parse_cold_orchestrators(ecs_text),
        pool_entry_pins=_parse_pool_pins(shared_text),
    )


def classify_sim_borrow(sig: str) -> tuple[bool, bool]:
    """Return (takes_ref, takes_mut) for &Simulation / &mut Simulation signatures."""
    takes_ref = False
    takes_mut = False
    for match in _SIM_BORROW_RE.finditer(sig):
        takes_ref = True
        if match.group(1):
            takes_mut = True
    return takes_ref, takes_mut


def load_subsystem_grades(root: Path) -> dict[str, dict[str, object]]:
    """Load docs/stats/rust-grades.json subsystem grades; empty when absent."""
    path = Path(root) / "docs" / "stats" / "rust-grades.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    raw = data.get("subsystems") if isinstance(data, dict) else None
    if not isinstance(raw, dict):
        return {}
    grades: dict[str, dict[str, object]] = {}
    for name in sorted(raw):
        entry = raw[name]
        if not isinstance(entry, dict):
            continue
        pillars = entry.get("pillars")
        score = entry.get("score")
        if not isinstance(pillars, dict) or not isinstance(score, (int, float)):
            continue
        grades[str(name)] = {
            "overall": float(score),
            "pillars": {str(k): float(v) for k, v in pillars.items() if isinstance(v, (int, float))},
        }
    return grades


def extract_doc_refs(
    root: Path,
    crate_names: tuple[str, ...] | list[str] | set[str],
    sub_names: tuple[str, ...] | list[str] | set[str],
    rel_paths: tuple[str, ...] | list[str] | set[str],
) -> list[DocRef]:
    """Scan docs/en/**/*.md titles/headings and cited paths/crates/subsystems."""
    root = Path(root)
    docs_dir = root / "docs" / "en"
    if not docs_dir.is_dir():
        return []
    crate_set = sorted(set(crate_names))
    sub_set = sorted(set(sub_names))
    path_set = set(rel_paths)
    crate_patterns = [
        (name, re.compile(rf"(?<![A-Za-z0-9_-]){re.escape(name)}(?![A-Za-z0-9_-])"))
        for name in crate_set
    ]
    sub_patterns = [(name, re.compile(re.escape(name))) for name in sub_set]
    refs: list[DocRef] = []
    for path in sorted(docs_dir.rglob("*.md")):
        text = _read_text(path)
        rel = path.relative_to(root).as_posix()
        headings: list[str] = []
        title = ""
        for match in _HEADING_RE.finditer(text):
            level = len(match.group(1))
            heading = match.group(2).strip()
            headings.append(heading)
            if level == 1 and not title:
                title = heading
        if not title:
            title = path.stem
        cited_paths = sorted({m.group(1) for m in _RUST_PATH_RE.finditer(text) if m.group(1) in path_set})
        cited_crates = sorted(name for name, pat in crate_patterns if pat.search(text))
        cited_subs = sorted(name for name, pat in sub_patterns if pat.search(text))
        refs.append(
            DocRef(
                rel_path=rel,
                title=title,
                headings=tuple(headings),
                crate_names=tuple(cited_crates),
                subsystem_names=tuple(cited_subs),
                file_paths=tuple(cited_paths),
            )
        )
    return refs
