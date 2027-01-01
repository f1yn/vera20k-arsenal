"""Read-only VERA Reveal indexer package."""

from __future__ import annotations

from enum import IntFlag

REVEAL_SCHEMA_VERSION = 1
VERATOP1_MAGIC = b"VERATOP1"
VERABM25_MAGIC = b"VERABM25"

SYMBOL_KIND_IDS: dict[str, int] = {
    "fn": 0,
    "struct": 1,
    "enum": 2,
    "trait": 3,
    "type": 4,
    "const": 5,
    "static": 6,
    "mod": 7,
}


class NodeGuardFlags(IntFlag):
    """Node-level guard flags matching docs/contracts.md section 1.2."""

    IS_TEST = 1 << 0
    IS_MONOLITH = 1 << 1
    HAS_LAYER_VIOLATION = 1 << 2
    HAS_LAYER_PIN_DEBT = 1 << 3
    IS_HOT_PARALLEL_ECS = 1 << 4
    IS_COLD_ORCHESTRATOR = 1 << 5
    IS_POOL_ENTRY_PIN = 1 << 6
    HAS_SIM_SCALE = 1 << 7
    HAS_VA_ANCHOR = 1 << 8
    EXPOSES_PUB_TRAIT = 1 << 9
    TAKES_SIM_MUT = 1 << 10
    IS_FACADE_REEXPORTER = 1 << 11
    IS_PROTECTED_PATH = 1 << 12


class EdgeFlags(IntFlag):
    """Edge-level provenance and coupling flags matching docs/contracts.md section 1.2."""

    CROSSES_CRATE = 1 << 0
    CROSSES_SUBSYSTEM = 1 << 1
    CROSSES_DOMAIN = 1 << 2
    IS_LAYER_VIOLATION = 1 << 3
    IS_LAYER_PIN_DEBT = 1 << 4
    USES_SIM_MUT_SYMBOL = 1 << 5
    CROSSES_ECS_HOT = 1 << 6
    IS_FACADE_SYNTAX = 1 << 7
    IS_FACADE_UNWRAPPED = 1 << 8
    IS_GLOB_IMPORT = 1 << 9
    IS_APPROX_MATCH = 1 << 10
    IMPORTS_TRAIT = 1 << 11
