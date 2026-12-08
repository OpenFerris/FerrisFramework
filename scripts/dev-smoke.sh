#!/bin/sh
# Full development flow on a throwaway bench.
#
#   1. `ferris init` + `ferris new smoke-app` (the scaffold must compile);
#   2. `ferris dev` in-process: the app answers and hot-reloads on a source edit;
#   3. the same app under `isolation = "process"`: the worker boots, session
#      auth and a real `Task` write work over RPC, and the worker hot-reloads;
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
        # The process worker is a child of the CLI; reap it before the parent
        # disappears so a failed assertion never leaves a stray appd.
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
    cookie=${2:-}
    deadline=$(( $(date +%s) + 240 ))
    last=""
    while [ "$(date +%s)" -lt "$deadline" ]; do
        if [ -n "$cookie" ]; then
            last=$(curl -fsS --max-time 2 -b "$cookie" "$base/apps/smoke-app/ping" 2>/dev/null || true)
        else
            last=$(curl -fsS --max-time 2 "$base/apps/smoke-app/ping" 2>/dev/null || true)
        fi
        if [ "$last" = "$want" ]; then
            return 0
        fi
        sleep 1
    done
    echo "error: timed out waiting for /apps/smoke-app/ping = '$want' (last: '$last')" >&2
    return 1
}

wait_status() {
    want=$1
    deadline=$(( $(date +%s) + 240 ))
    last="000"
    while [ "$(date +%s)" -lt "$deadline" ]; do
        last=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$base/apps/smoke-app/ping" 2>/dev/null || echo 000)
        if [ "$last" = "$want" ]; then
            return 0
        fi
        sleep 1
    done
    echo "error: timed out waiting for /apps/smoke-app/ping status $want (last: $last)" >&2
    return 1
}

start_dev() {
    dev_log="$bench/dev-$1.log"
    "$FERRIS" dev --app smoke-app --no-desk --port "$PORT" >"$dev_log" 2>&1 &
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

echo "==> in-process: boot + ping"
start_dev inprocess
wait_body pong

echo "==> in-process: hot reload"
sed -i 's/text("pong")/text("pong-v2")/g' apps/smoke-app/src/lib.rs
wait_body pong-v2
grep -q 'Hot-reload successful' "$dev_log"
stop_dev

echo "==> session auth + process isolation"
sed -i 's/Declaration::AuthMode(types::RouteAuth::None)/Declaration::AuthMode(types::RouteAuth::Session)/' \
    apps/smoke-app/src/lib.rs
cat >>config/ferris.toml <<EOF

[wasm.apps.smoke-app]
isolation = "process"
call_timeout_ms = 15000
EOF

echo "==> process: boot + session gate"
start_dev process
wait_status 401
grep -q 'process-isolated app started' "$dev_log"

echo "==> process: login + whoami + write + list"
login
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

echo "==> process: worker hot reload"
sed -i 's/text("pong-v2")/text("pong-v3")/g' apps/smoke-app/src/lib.rs
wait_body pong-v3 "$bench/cookies.txt"
grep -q 'process worker hot-reloaded' "$dev_log"

echo "OK: dev flow (in-process + process + auth + write + hot reload) passed"
