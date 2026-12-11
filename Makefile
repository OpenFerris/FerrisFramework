# FerrisFramework — build and development entry point.
#
# Everything runs inside the project container (AGENTS.md §0):
#
#   docker compose run --rm ferris make build
#   docker compose run --rm ferris make test
#   docker compose run --rm ferris make smoke
#
# The host has no Rust/Node toolchain; the targets below are thin wrappers
# around cargo, bun and wasm-bindgen from the pinned image.

SHELL := /bin/sh
.DEFAULT_GOAL := help

# The directory holding this Makefile; recipes assume it is the cwd (the
# documented invocation), and the UID check points at it explicitly.
ROOT := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
COMPOSE ?= docker compose

PROFILE ?= debug
ifeq ($(PROFILE),dev)
PROFILE := debug
endif
ifneq ($(filter release,$(PROFILE)),)
CARGO_PROFILE_FLAG := --release
else
CARGO_PROFILE_FLAG :=
endif

CARGO ?= cargo
BUN ?= bun
WASM_BINDGEN ?= wasm-bindgen
DESK := ferris-desk-web
APPD := ferris-appd
JOBS ?= 2
ARGS ?=
DEV_DIR ?= .

# Cargo's resolved target directory: honours CARGO_TARGET_DIR and the
# `.cargo/config.toml` of the checkout. The binaries land in <target>/<profile>.
TARGET_DIR := $(shell $(CARGO) metadata --format-version 1 --no-deps 2>/dev/null \
	| sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p' | head -n 1)
ifeq ($(TARGET_DIR),)
TARGET_DIR := $(if $(CARGO_TARGET_DIR),$(CARGO_TARGET_DIR),target)
endif

BIN_DIR := $(TARGET_DIR)/$(PROFILE)
FERRIS := $(BIN_DIR)/ferris
FERRIS_APPD := $(BIN_DIR)/ferris-appd

.PHONY: help all build image bin appd wasm desk dev dev-release test check lint fmt i18n \
	desk-check ci smoke doctor clean check-user check-rust check-node \
	check-wasm check-toolchain

help:
	@printf '%s\n' \
		'FerrisFramework' \
		'' \
		'  make build       Desk SPA + ferris + ferris-appd (debug)' \
		'  make image       build the compose image with the checkout UID/GID (host)' \
		'  make bin         ferris + ferris-appd only' \
		'  make appd        ferris-appd only' \
		'  make desk        Desk SPA (builds the wasm handles first)' \
		'  make wasm        Desk wasm handles only' \
		'  make dev         build, then run ferris dev (ARGS=..., DEV_DIR=...)' \
		'  make dev-release same, with the release server/appd (low RSS)' \
		'  make smoke       full dev flow on a throwaway bench (init/new/dev)' \
		'  make test        cargo test --workspace (serial, bounded build)' \
		'  make check       cargo check --all-targets + cargo check-cli' \
		'  make lint        fmt check + clippy' \
		'  make fmt         cargo fmt --all' \
		'  make desk-check  Desk typecheck/tests/build + i18n audit' \
		'  make ci          lint + check + test + desk-check' \
		'  make doctor      ferris doctor from DEV_DIR' \
		'  make clean       remove pkg/ and the Desk bundle (never target/)' \
		'' \
		'  PROFILE=release  release build (binaries in <target>/release)' \
		'  Run inside the project container; the host has no toolchain.'

# The toolchain must run as the user that owns the checkout. Root inside a
# rootless Podman/Distrobox container maps to a subuid (100000 here), so its
# files are not writable by the workspace owner. `make` refuses the mismatch.
check-user:
	@owner=$$(stat -c %u "$(ROOT)"); group=$$(stat -c %g "$(ROOT)"); \
	me=$$(id -u); mine=$$(id -g); \
	if [ "$$me" != "$$owner" ] || [ "$$mine" != "$$group" ]; then \
		echo "Error: run make as the workspace owner (uid $$owner, gid $$group), not $$me:$$mine." >&2; \
		echo "  rust_env: podman exec -u $$owner rust_env bash -lc 'make <target>'" >&2; \
		echo "            or: distrobox enter rust_env -- bash -lc 'make <target>'" >&2; \
		echo "  compose:  docker compose run --rm ferris make <target>" >&2; \
		exit 1; \
	fi

check-rust: check-user
	@command -v $(CARGO) >/dev/null 2>&1 || { \
		echo "Error: missing $(CARGO); run inside the project container." >&2; exit 1; }

check-node: check-user
	@command -v $(BUN) >/dev/null 2>&1 || { \
		echo "Error: missing $(BUN); run inside the project container." >&2; exit 1; }

check-wasm: check-user
	@command -v $(WASM_BINDGEN) >/dev/null 2>&1 || { \
		echo "Error: missing $(WASM_BINDGEN); run inside the project container." >&2; exit 1; }

check-toolchain: check-rust check-node check-wasm

image:
	@USER_ID=$$(stat -c %u "$(ROOT)") GROUP_ID=$$(stat -c %g "$(ROOT)") \
		$(COMPOSE) build
	@echo "image built for uid:gid $$(stat -c %u "$(ROOT)"):$$(stat -c %g "$(ROOT)")"

wasm: check-rust check-wasm
	sh $(DESK)/scripts/build-wasm.sh

desk: wasm check-node
	@if [ ! -d "$(DESK)/node_modules" ]; then (cd $(DESK) && $(BUN) install --frozen-lockfile); fi
	(cd $(DESK) && $(BUN) run build)

bin: check-rust
	$(CARGO) build --locked -p ferris-cli --bin ferris --target-dir "$(TARGET_DIR)" --features full $(CARGO_PROFILE_FLAG)
	$(CARGO) build --locked -p $(APPD) --bin $(APPD) --target-dir "$(TARGET_DIR)" $(CARGO_PROFILE_FLAG)
	@echo "==> binarios: $(FERRIS) $(FERRIS_APPD)"

appd: check-rust
	$(CARGO) build --locked -p $(APPD) --bin $(APPD) --target-dir "$(TARGET_DIR)" $(CARGO_PROFILE_FLAG)

all: desk bin
build: all

dev: bin
	cd "$(DEV_DIR)" && "$(abspath $(FERRIS))" dev $(ARGS)

# The release server/appd keep the same dev app build but use ~100 MB less RSS
# than the debug binaries. Useful for a large app/database on a dev machine.
dev-release:
	$(MAKE) PROFILE=release dev DEV_DIR="$(DEV_DIR)" ARGS="$(ARGS)"

doctor: bin
	cd "$(DEV_DIR)" && "$(abspath $(FERRIS))" doctor $(ARGS)

test: bin
	$(CARGO) test --workspace -j $(JOBS) -- --test-threads=1

check: check-rust
	$(CARGO) check --all-targets
	$(CARGO) check-cli

# The version, crate count and toolchain pin are published in five places; this
# is the guard the audit found missing (see docs/audits/arquitectura).
check-facts:
	@python3 scripts/check-contract-facts.py

fmt: check-rust
	$(CARGO) fmt --all

lint: check-rust
	$(CARGO) fmt --all -- --check
	$(CARGO) clippy --all-targets

i18n: check-node
	$(BUN) $(DESK)/scripts/i18n-audit.mjs

desk-check: wasm check-node
	@if [ ! -d "$(DESK)/node_modules" ]; then (cd $(DESK) && $(BUN) install --frozen-lockfile); fi
	(cd $(DESK) && $(BUN) run typecheck)
	(cd $(DESK) && $(BUN) run test)
	(cd $(DESK) && $(BUN) run build)
	$(BUN) $(DESK)/scripts/i18n-audit.mjs

ci: check-toolchain check-facts lint check test desk-check

smoke: bin
	FERRIS="$(abspath $(FERRIS))" FERRIS_APPD="$(abspath $(FERRIS_APPD))" \
		sh scripts/dev-smoke.sh

clean:
	rm -rf pkg "$(DESK)/dist"
	@echo "removed pkg/ and $(DESK)/dist; target/ is never cleaned (AGENTS.md §0)"
