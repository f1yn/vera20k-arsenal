"""Deterministic stratified topography coordinates (View A)."""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from indexer.resolver import CouplingResolution
    from indexer.snapshot import RepoSnapshot


@dataclass(frozen=True)
class StrataLayout:
    """Normalized deterministic node coordinates for all dense file IDs."""

    node_x: tuple[float, ...]
    node_y: tuple[float, ...]
    node_radius: tuple[float, ...]
    node_stratum: tuple[int, ...]


def _clamp01(value: float) -> float:
    if not math.isfinite(value):
        return 0.0
    if value < 0.0:
        return 0.0
    if value > 1.0:
        return 1.0
    return float(value)


def compute_strata_layout(
    snapshot: RepoSnapshot,
    resolution: CouplingResolution,
) -> StrataLayout:
    """Compute deterministic (x, y, radius, stratum) per dense file ID."""
    del resolution  # strata derive from hierarchy + SLOC only
    files = snapshot.files
    n = len(files)
    if n == 0:
        return StrataLayout((), (), (), ())

    max_crate_stratum = max((c.stratum for c in snapshot.crates.values()), default=0)
    has_client_layers = any(lf.client_layer_id >= 0 for lf in files)
    rank_cap = max(max_crate_stratum, 14) if has_client_layers else max(1, max_crate_stratum)

    def file_rank(lf) -> int:
        if lf.client_layer_id >= 0:
            fraction = (14 - lf.client_layer_id) / 14.0
            return int(round(fraction * rank_cap))
        if max_crate_stratum <= 0:
            return 0
        base = snapshot.crates.get(lf.crate_pkg)
        stratum = base.stratum if base is not None else 0
        return int(round((stratum / max_crate_stratum) * rank_cap))

    ranks = [max(0, min(rank_cap, file_rank(lf))) for lf in files]
    max_rank = max(ranks) if ranks else 0
    cells = max_rank + 1

    # X: horizontal stratum with deterministic sub-cell ordering.
    by_rank: dict[int, list[int]] = {}
    for file_id, rank in enumerate(ranks):
        by_rank.setdefault(rank, []).append(file_id)
    node_x = [0.0] * n
    cell_w = 1.0 / cells
    for rank in sorted(by_rank):
        group = sorted(
            by_rank[rank],
            key=lambda fid: (
                files[fid].domain_id,
                files[fid].subsystem,
                -files[fid].prod_sloc,
                fid,
            ),
        )
        center = (rank + 0.5) * cell_w
        count = len(group)
        for idx, fid in enumerate(group):
            offset = ((idx + 0.5) / count - 0.5) * cell_w * 0.7
            node_x[fid] = _clamp01(center + offset)

    # Y: deterministic domain -> C2 subsystem strip packing weighted by log2(8+sloc).
    def weight(lf) -> float:
        return math.log2(8.0 + max(0, lf.prod_sloc))

    domain_ids = sorted(
        {lf.domain_id for lf in files},
        key=lambda did: (
            sorted(ranks[fid] for fid, lf in enumerate(files) if lf.domain_id == did)[
                len([fid for fid, lf in enumerate(files) if lf.domain_id == did]) // 2
            ],
            did,
        ),
    )
    node_y = [0.0] * n
    domain_weights = {
        did: sum(weight(files[fid]) for fid in range(n) if files[fid].domain_id == did)
        for did in domain_ids
    }
    total_domain_weight = sum(domain_weights.values()) or 1.0
    domain_cursor = 0.0
    for did in domain_ids:
        domain_height = domain_weights[did] / total_domain_weight
        group_ids = [fid for fid in range(n) if files[fid].domain_id == did]
        subsystems = sorted({files[fid].subsystem for fid in group_ids})
        sub_weights = {
            sub: sum(weight(files[fid]) for fid in group_ids if files[fid].subsystem == sub)
            for sub in subsystems
        }
        sub_total = sum(sub_weights.values()) or 1.0
        sub_cursor = domain_cursor
        for sub in subsystems:
            sub_height = domain_height * (sub_weights[sub] / sub_total)
            sub_files = sorted(
                (fid for fid in group_ids if files[fid].subsystem == sub),
                key=lambda fid: (-files[fid].prod_sloc, fid),
            )
            count = len(sub_files)
            for idx, fid in enumerate(sub_files):
                node_y[fid] = _clamp01(
                    sub_cursor + ((idx + 0.5) / count) * sub_height
                )
            sub_cursor += sub_height
        domain_cursor += domain_height

    # Radius: normalized log-SLOC footprint.
    log_slocs = [math.log2(8.0 + max(0, lf.prod_sloc)) for lf in files]
    max_log = max(log_slocs) if log_slocs else 0.0
    if max_log <= 0.0:
        node_radius = [0.5] * n
    else:
        node_radius = [
            _clamp01(0.08 + 0.92 * (ls / max_log)) for ls in log_slocs
        ]

    return StrataLayout(
        node_x=tuple(node_x),
        node_y=tuple(node_y),
        node_radius=tuple(node_radius),
        node_stratum=tuple(int(r) for r in ranks),
    )
