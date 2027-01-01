PYTHON ?= python3
NPM ?= npm
OXFMT := ./node_modules/.bin/oxfmt
OXLINT := ./node_modules/.bin/oxlint
TSC := ./node_modules/.bin/tsc
VITEST := ./node_modules/.bin/vitest
VINEXT := ./node_modules/.bin/vinext
WRANGLER := ./node_modules/.bin/wrangler
UPSTREAM ?= $(if $(wildcard ../../../Cargo.toml),../../..,../..)

.PHONY: test-p1-t1 test-p1-t2 test-p1-t3 test-p1-t4 test-indexer export-local \
	format format-check lint typecheck verify-ts \
	verify-p2-t1 verify-p2-t2 verify-p2-t3 verify-p2-t4 verify-p2-t5 \
	verify-p3-t1 verify-p3-t2 verify-p3-t3 verify-p3-t4 \
	verify-p4-t1 verify-p4-t2 verify-p4-t3 verify-p4-t4 \
	verify-p5-t1 verify-p5-t2 verify-p5-t3 verify-p5-t4 verify-p5-t5 \
	verify-p6-t1 verify-p6-t2 verify-p6-t3 verify-p6-t4 verify-p6-t5 verify-p6-t6 \
	build dry-run check-all

test-p1-t1:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) -m unittest discover -s indexer/tests -p "test_guards_and_snapshot.py" -v

test-p1-t2:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) -m unittest discover -s indexer/tests -p "test_resolver.py" -v

test-p1-t3:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) -m unittest discover -s indexer/tests -p "test_export_reveal.py" -v

test-p1-t4:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) -m unittest discover -s indexer/tests -p "test_local_bridge.py" -v

test-indexer:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) -m unittest discover -s indexer/tests -v

export-local:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) indexer/export_reveal.py --root "$(UPSTREAM)" --out assets/reveal --json

format:
	$(OXFMT) .

format-check:
	$(OXFMT) --check .

lint:
	$(OXLINT) .

typecheck:
	$(TSC) --noEmit

verify-ts: format-check lint typecheck

verify-p2-t1: verify-ts
	$(VITEST) run tests/contracts.test.ts

verify-p2-t2: verify-ts
	$(VITEST) run tests/api-routes.test.ts

verify-p2-t3: verify-ts
	$(VITEST) run tests/binary-engine.test.ts

verify-p2-t4: verify-ts
	$(VITEST) run tests/graph-algebra.test.ts

verify-p2-t5: verify-ts
	$(VITEST) run
	$(VINEXT) build

verify-p3-t1: verify-ts
	$(VITEST) run tests/spatial-and-camera.test.ts

verify-p3-t2: verify-ts

verify-p3-t3: verify-ts
	$(VINEXT) build

verify-p3-t4: verify-ts
	$(VITEST) run

verify-p4-t1: verify-ts
	$(VITEST) run tests/elk-layout.test.ts

verify-p4-t2: verify-ts
	$(VINEXT) build

verify-p4-t3: verify-ts
	$(VINEXT) build

verify-p4-t4: verify-ts
	$(VITEST) run tests/exporters.test.ts

verify-p5-t1: verify-ts
	$(VINEXT) build

verify-p5-t2: verify-ts
	$(VINEXT) build

verify-p5-t3: verify-ts
	$(VITEST) run tests/atlas-packet.test.ts

verify-p5-t4: verify-ts
	$(VINEXT) build

verify-p5-t5: check-all

verify-p6-t1: verify-ts
	$(VITEST) run tests/rust-highlight.test.ts

verify-p6-t2: verify-ts
	$(VITEST) run tests/vbem-lint.test.ts
	$(VINEXT) build

verify-p6-t3: verify-ts
	$(VITEST) run tests/url-state.test.ts

verify-p6-t4: verify-ts
	$(VITEST) run tests/api-routes.test.ts tests/url-state.test.ts tests/i18n.test.ts
	$(VINEXT) build

verify-p6-t5: verify-ts
	$(VITEST) run tests/layout-and-clustering.test.ts tests/elk-layout.test.ts

verify-p6-t6: verify-ts
	$(VITEST) run tests/vbem-lint.test.ts tests/i18n.test.ts tests/exporters.test.ts
	$(VINEXT) build

build:
	$(VINEXT) build
	@if [ -f assets/reveal/reveal-meta.json ]; then rm -rf dist/client/reveal && mkdir -p dist/client/reveal && cp assets/reveal/reveal-meta.json assets/reveal/reveal-graph.bin assets/reveal/reveal-bm25.bin dist/client/reveal/; fi

dry-run:
	$(WRANGLER) deploy --dry-run

check-all: test-indexer verify-ts
	$(VITEST) run
	$(MAKE) build
	$(WRANGLER) deploy --dry-run
