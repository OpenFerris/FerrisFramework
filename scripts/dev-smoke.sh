#!/bin/sh
# Full development flow on a throwaway bench.
#
#   1. a metadata-only app is projected and released: no `ferris-appd`, and its
#      descriptor stays available through `/plugins/<app>`;
#   2. an app that declares handlers runs in `ferris-appd` without any
#      `isolation` setting: session auth, a real `Task` write over RPC and a
#      worker hot reload.
#
# Everything is loopback and temporary. Run through `make smoke`, which builds
# `ferris` and `ferris-appd` first.
set -eu

FERRIS=${FERRIS:-target/debug/ferris}
FERRIS_APPD=${FERRIS_APPD:-$(dirname "$FERRIS")/ferris-appd}
export RUST_LOG=${RUST_LOG:-info}

for binary in "$FERRIS" "$FERRIS_APPD"; do
    if [ ! -x "$binary" ]; then
        echo "error: $binary is not executable; run \`make smoke\`" >&2
        exit 1
    fi
done
if ! command -v curl >/dev/null 2>&1; then
    echo "error: curl is required by the smoke flow" >&2
    exit 1
fi

bench=$(mktemp -d "${TMPDIR:-/tmp}/ferris-smoke.XXXXXX")
dev_pid=""
dev_log="$bench/dev.log"

stop_dev() {
    if [ -n "$dev_pid" ]; then
        pkill -P "$dev_pid" 2>/dev/null || true
        kill "$dev_pid" 2>/dev/null || true
        wait "$dev_pid" 2>/dev/null || true
        dev_pid=""
    fi
}

cleanup() {
    status=$?
    stop_dev
    if [ "$status" -ne 0 ] && [ -f "$dev_log" ]; then
        echo "--- $dev_log (tail) ---" >&2
        tail -40 "$dev_log" >&2
    fi
    rm -rf "$bench"
    exit "$status"
}
trap cleanup EXIT INT TERM

port_in_use() {
    ss -ltn 2>/dev/null | awk '{print $4}' | grep -q ":$1\$"
}

PORT=${PORT:-8790}
i=0
while [ "$i" -lt 40 ] && port_in_use "$PORT"; do
    PORT=$((PORT + 1))
    i=$((i + 1))
done
if port_in_use "$PORT"; then
    echo "error: no free port near $PORT" >&2
    exit 1
fi
base="http://127.0.0.1:$PORT"

wait_body() {
    want=$1
    app=$2
    cookie=${3:-}
    deadline=$(( $(date +%s) + 240 ))
    last=""
    while [ "$(date +%s)" -lt "$deadline" ]; do
        if [ -n "$cookie" ]; then
            last=$(curl -fsS --max-time 2 -b "$cookie" "$base/apps/$app/ping" 2>/dev/null || true)
        else
            last=$(curl -fsS --max-time 2 "$base/apps/$app/ping" 2>/dev/null || true)
        fi
        if [ "$last" = "$want" ]; then
            return 0
        fi
        sleep 1
    done
    echo "error: timed out waiting for /apps/$app/ping = '$want' (last: '$last')" >&2
    return 1
}

wait_status() {
    want=$1
    app=$2
    deadline=$(( $(date +%s) + 240 ))
    last="000"
    while [ "$(date +%s)" -lt "$deadline" ]; do
        last=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$base/apps/$app/ping" 2>/dev/null || echo 000)
        if [ "$last" = "$want" ]; then
            return 0
        fi
        sleep 1
    done
    echo "error: timed out waiting for /apps/$app/ping status $want (last: $last)" >&2
    return 1
}

wait_listening() {
    deadline=$(( $(date +%s) + 240 ))
    while [ "$(date +%s)" -lt "$deadline" ]; do
        grep -q 'ferris server listening' "$dev_log" 2>/dev/null && return 0
        sleep 1
    done
    echo "error: the server did not start listening" >&2
    return 1
}

start_dev() {
    dev_log="$bench/dev-$1.log"
    "$FERRIS" dev --app "$1" --no-desk --port "$PORT" >"$dev_log" 2>&1 &
    dev_pid=$!
}

login() {
    rm -f "$bench/headers.txt" "$bench/cookies.txt"
    curl -sS -D "$bench/headers.txt" -o /dev/null -c "$bench/cookies.txt" \
        -H 'content-type: application/json' \
        -d '{"username":"admin@local","password":"ferrisAdmin123"}' \
        "$base/api/auth/login"
    token=$(awk 'tolower($1)=="x-csrf-token:" {print $2}' "$bench/headers.txt" | tr -d '\r')
    if [ -z "$token" ]; then
        echo "error: login returned no CSRF token" >&2
        return 1
    fi
}

cd "$bench"
echo "==> bench $bench"
"$FERRIS" init >/dev/null
"$FERRIS" new smoke-app >/dev/null
"$FERRIS" new meta-app >/dev/null

# Metadata-only: keep Folder/Workspace/Locale/Subscription, drop the route and
# the method. The component still implements the exports, but the host has
# nothing to call, so it must not start a worker.
sed -i '/descriptor::Declaration::Route(/,/^                }),/d' apps/meta-app/src/lib.rs
sed -i '/descriptor::Declaration::Method(/,/^                }),/d' apps/meta-app/src/lib.rs
if grep -q 'descriptor::Declaration::Route(' apps/meta-app/src/lib.rs; then
    echo "error: the metadata app still declares a route" >&2
    exit 1
fi

echo "==> metadata-only: projected, no appd"
start_dev meta-app
wait_listening
grep -q 'metadata-only app projected; live instance released' "$dev_log"
if ps --ppid "$dev_pid" -o comm= 2>/dev/null | grep -q '^ferris-appd$'; then
    echo "error: a metadata-only app started ferris-appd" >&2
    exit 1
fi
descriptor=$(curl -fsS "$base/plugins/meta-app")
case "$descriptor" in
    *'"routes":[]'*) ;;
    *)
        echo "error: the metadata descriptor was not served after release: $descriptor" >&2
        exit 1
        ;;
esac
meta_rss=$(ps -o rss= -p "$dev_pid" | tr -d ' ')
echo "    server rss: ${meta_rss} kB, no ferris-appd"
if [ "$meta_rss" -gt 350000 ]; then
    echo "error: a metadata-only idle server is using ${meta_rss} kB (limit 350000)" >&2
    exit 1
fi
stop_dev

echo "==> handlers: process + session + write + hot reload"
# The descriptor decides: the route and the method put this app in its own
# worker, with no `isolation` key anywhere.
sed -i 's/Declaration::AuthMode(types::RouteAuth::None)/Declaration::AuthMode(types::RouteAuth::Session)/' \
    apps/smoke-app/src/lib.rs
start_dev smoke-app
wait_status 401 smoke-app
grep -q 'process app started (handlers detected)' "$dev_log"
grep -q 'process app metadata projected; live instance released' "$dev_log"
if ! ps --ppid "$dev_pid" -o comm= 2>/dev/null | grep -q '^ferris-appd$'; then
    echo "error: an app with handlers did not start ferris-appd" >&2
    exit 1
fi

login
wait_body pong smoke-app "$bench/cookies.txt"
whoami=$(curl -fsS -b "$bench/cookies.txt" "$base/apps/smoke-app/whoami")
case "$whoami" in
    *'<admin@local>'*) ;;
    *)
        echo "error: whoami did not carry the real user: $whoami" >&2
        exit 1
        ;;
esac
created=$(curl -sS -b "$bench/cookies.txt" -H "x-csrf-token: $token" \
    -X POST -d '{"subject":"flujo completo","status":"Open"}' \
    "$base/apps/smoke-app/tasks")
if [ -z "$created" ]; then
    echo "error: the Task write returned an empty name" >&2
    exit 1
fi
listed=$(curl -fsS -b "$bench/cookies.txt" "$base/apps/smoke-app/tasks")
case "$listed" in
    [1-9]*' task(s)'*) ;;
    *)
        echo "error: the Task list did not contain the new row: $listed" >&2
        exit 1
        ;;
esac
# The worker is blocked inside `data.write`; its own DocType event must be
# skipped rather than delivered reentrantly.
grep -q 'skipping a DocType event' "$dev_log"

echo "==> handlers: worker hot reload"
sed -i 's/text("pong")/text("pong-v2")/g' apps/smoke-app/src/lib.rs
wait_body pong-v2 smoke-app "$bench/cookies.txt"
grep -q 'process worker hot-reloaded' "$dev_log"

echo "OK: auto-detected metadata release + process handlers + auth + write + hot reload"
