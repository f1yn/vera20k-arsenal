# VERA Reveal Contributor Contract

VERA Reveal (`Mods/tools/vera-reveal/`) is a read-only Software Topography and HLD Atlas for
VERA20K. `docs/` is the source of truth for architecture, contracts, and invariants
(`INV-01`–`INV-22`).

## Strict boundaries

- **Never mutate upstream.** `../../..` (`vera20k`) is strictly read-only; SQLite
  `.git/vera-index.sqlite` opens with `mode=ro` only (`INV-01`).
- **Web-standard server code.** `src/server/` and `src/app/api/` must not import Node
  built-ins (`node:fs`, `node:child_process`, `node:path`). Local dev flows through the
  loopback Python bridge (`INV-14`).
- **Zero import-time side effects.** No network, timers, watchers, sockets, or Worker
  spawns on module import (`INV-21`).

## Toolchain & style

- Format with **`oxfmt`** (`.oxfmtrc.json`, `"useTabs": true`) and lint with **`oxlint`**
  (`.oxlintrc.json`). Never use Biome.
- Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`);
  TSDoc (`/** */`) on every exported declaration and interface member; `interface` for
  object contracts, `type` for unions/aliases; factories/closures over class hierarchies;
  named `function` declarations; `import type`; tagged narrowable `RevealError` +
  `isRevealError`.
- CSS uses strict vBEM (`vbem.dev`) 4-Part Block Structure with flat
  `.reveal-<block>__<element>--<modifier>` selectors (`INV-20`).

## Verification

Run all gates as single atomic commands (never chain with `&&`, `;`, `||`, or `cd`):

- `make -C tools/vera-reveal test-indexer`
- `make -C tools/vera-reveal verify-p2-t1` … `verify-p2-t5`
- `make -C tools/vera-reveal verify-p3-t1` … `verify-p3-t4`
- `make -C tools/vera-reveal check-all`
