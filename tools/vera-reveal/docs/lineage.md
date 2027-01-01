# VERA20K Index & Artifact Lineage Map

This document maps the exact data lineage between upstream **`vera20k`**, **`pr-assess`**, **`vera-eva`**, and **`vera-reveal`**, grounded in the files actually present on disk.

---

## 1. End-to-End Lineage Diagram

```mermaid
flowchart TD
    subgraph Source["Upstream Source of Truth (vera20k — Read-Only)"]
        Rs["src/**/*.rs & crates/*/src/**/*.rs\n(2,886 prod / 4,384 total files)"]
        Cargo["Cargo.toml (57 crates)"]
        Guards["src/architecture_guards/*.rs\n(LAYER_RULES, CLIENT_LAYERS, ECS, POOL)"]
        Docs["docs/en/*.md & docs/stats/rust-grades.json"]
    end

    subgraph Shared["Shared Upstream Cache & Tooling (vera20k)"]
        CodeIndex["tools/code_index.py"]
        Sqlite[".git/vera-index.sqlite\n(37.8 MB · SQLite FTS5)\ntables: meta, files, symbols, vas, docs_fts"]
    end

    subgraph PR["Consumer A: PR Blast Radius (CI)"]
        PrAssess["code_index.py pr-assess\n(pr-blast-radius.yml)"]
        PrOut["blast-radius.md + blast-radius.json\n(Sticky GitHub PR comment)"]
    end

    subgraph EVA["Consumer B: vera-eva (Q&A Runtime)"]
        ExportEva["code_index.py export-eva"]
        EvaCod["EVACOD01\ncode-index.bin + topology.json"]
        EvaSem["EVASEM01\nONNX BGE-small embeddings (fastembed)"]
        EvaWorker["EVA Cloudflare Worker\n(Semantic Q&A + docs search)"]
    end

    subgraph Reveal["Consumer C: vera-reveal (Graph Workbench)"]
        Snap["indexer/snapshot.py\n(mode=ro, PRAGMA query_only=ON;\nin-memory fallback if sqlite absent)"]
        Enrich["indexer/resolver.py (3-pass use + pub use)\nindexer/guards.py (&mut Sim + guard flags)\nindexer/strata.py (X,Y strata layout)"]
        Pack["indexer/binary_pack.py\nindexer/export_reveal.py"]
        Meta["reveal-meta.json\n(~0.40 MB · C1/C2/C3 tree, grades, docs)"]
        Top["reveal-graph.bin (VERATOP1)\n(~5.60 MB · forward/rev CSR, syms, VA table,\nflags, strata)"]
        Bm25["reveal-bm25.bin (VERABM25)\n(~4.34 MB · multi-field postings +\ncentrality scalars)"]
        RevealWorker["VERA Reveal Cloudflare Worker\n(WebGL2 + off-thread ELK.js + BM25)"]
    end

    Rs --> CodeIndex
    Cargo --> CodeIndex
    Guards --> CodeIndex
    Docs --> CodeIndex
    CodeIndex --> Sqlite

    Sqlite --> PrAssess
    PrAssess --> PrOut

    Sqlite --> ExportEva
    ExportEva --> EvaCod
    Docs --> EvaSem
    EvaCod --> EvaWorker
    EvaSem --> EvaWorker

    Sqlite -. "read-only fast path\n(size + mtime_ns check)" .-> Snap
    Rs --> Snap
    Cargo --> Snap
    Guards --> Enrich
    Docs --> Enrich
    Snap --> Enrich
    Enrich --> Pack
    Pack --> Meta
    Pack --> Top
    Pack --> Bm25
    Meta --> RevealWorker
    Top --> RevealWorker
    Bm25 --> RevealWorker

    PrOut -. "Import PR BR\n(paste / URL deep-link)" .-> RevealWorker
```

---

## 2. What Each Consumer Actually Reads & Emits

| Artifact | Producer | Reads From | Format / Magic | Purpose |
| --- | --- | --- | --- | --- |
| `.git/vera-index.sqlite` | `vera20k/tools/code_index.py` | `src/`, `Cargo.toml`, `docs/` | SQLite FTS5 (`37.8 MB`) | Shared local cache for `pr-assess`, `export-eva`, and `vera-reveal` (`mode=ro`) |
| `blast-radius.md` / `.json` | `code_index.py pr-assess` | `.git/vera-index.sqlite` | Markdown / JSON | Advisory PR risk tier, top review targets, downstream crates |
| `code-index.bin` + `topology.json` | `code_index.py export-eva` | `.git/vera-index.sqlite` | **`EVACOD01`** | Compact search/VA/topology index for `vera-eva` Q&A |
| semantic embeddings | `vera-eva` (`fastembed` ONNX) | `docs/en/**`, `README.md` | **`EVASEM01`** | Dense vector search for `vera-eva` |
| `reveal-meta.json` | `indexer/export_reveal.py` | `snapshot.py` + `guards.py` | JSON (`0.40 MB`, schema v1) | C1/C2/C3 tree, crate/subsystem metadata, grades, paired docs |
| `reveal-graph.bin` | `indexer/export_reveal.py` | `resolver.py` + `strata.py` | **`VERATOP1`** (`5.60 MB`) | Forward/reverse CSR graph, facade chains, C4 symbols, VA table (same sorted layout convention as `EVACOD01#va`), flags, strata |
| `reveal-bm25.bin` | `indexer/export_reveal.py` | `snapshot.py` + graph centrality | **`VERABM25`** (`4.34 MB`) | Multi-field BM25 postings (`VA`, `pub`, stem, tokens, docs) + centrality scalars aligned to `VERATOP1` dense IDs |

---

## 3. Overlap vs. Divergence Summary

- **Shared upstream cache:** Both `vera-eva` and `vera-reveal` consume `.git/vera-index.sqlite` (`vera-reveal` opens it strictly read-only in `indexer/snapshot.py` via `mode=ro` + `PRAGMA query_only = ON`, verifying `size` and `mtime_ns` per file).
- **Graceful standalone fallback:** If `.git/vera-index.sqlite` is absent (e.g. a shallow CI clone), `snapshot.py` scans the checkout in memory using Python 3.12 stdlib with zero upstream mutation (`INV-01`).
- **Why outputs diverge:** Browsers and Cloudflare Workers cannot ship/query the `37.8 MB` SQLite file directly.
  - `vera-eva` optimizes for **docs/Q&A search** (`EVACOD01` + `EVASEM01`).
  - `vera-reveal` optimizes for **interactive multi-scale coupling graphs** (`VERATOP1` + `VERABM25`, `10.34 MB` total), adding 3-pass `pub use` facade resolution, `&mut Simulation` borrow classification, `architecture_guards` bitmasks, and precomputed `(X, Y)` strata that do not exist in `.git/vera-index.sqlite` or `EVACOD01`.
- **Zero duplicate heavy pipelines:** `vera-reveal` requires no `pip install`, no ONNX models, and no embedding cache; a cold export takes ~6 seconds.
- **Cross-tool link:** `vera-reveal`'s **Import PR BR** modal directly consumes `pr-assess`'s `blast-radius.md` / `blast-radius.json` output and projects it onto `VERATOP1`.
