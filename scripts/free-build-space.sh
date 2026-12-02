#!/bin/sh
# Reclaim build space without touching sources or the dependency cache.
#
#   sh scripts/free-build-space.sh          # incremental + stale fixture/checkout targets
#   sh scripts/free-build-space.sh --all    # also drop the shared target dir (last resort)
#
# The shared target dir is the global one in the dev container
# (`~/.cache/cargo-target`, mirrored in `~/.cargo/config.toml`). Never run
# `cargo clean`: it deletes the shared dependency cache that every checkout and
# worktree reuses.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-/home/stvll/environments/rust/.cache/cargo-target}
threshold=${FERRIS_MIN_FREE_GIB:-20}
hard=0
[ "${1:-}" = "--all" ] && hard=1

free_gib() {
    df -Pk "$root" | awk 'NR==2 { print int($4 / 1048576) }'
}

echo "target: $target"
echo "free:   $(free_gib) GiB (threshold ${threshold} GiB)"

# Incremental caches are pure build state and safe to drop.
if [ -d "$target" ]; then
    find "$target" -type d -name incremental -prune -exec rm -rf {} + 2>/dev/null || true
fi

# Targets left under a checkout or a fixture before the global dir was set.
rm -rf "$root/target" 2>/dev/null || true
rm -rf "$root"/ferris-wasm/tests/fixtures/*/target 2>/dev/null || true

free=$(free_gib)
echo "after:  ${free} GiB"
if [ "$free" -lt "$threshold" ]; then
    if [ "$hard" -eq 1 ]; then
        echo "still below ${threshold} GiB: removing the shared target dir (rebuild on next cargo)"
        rm -rf "$target"
    else
        echo "still below ${threshold} GiB; re-run with --all to drop the shared target dir" >&2
    fi
fi

df -h "$root" | tail -1
