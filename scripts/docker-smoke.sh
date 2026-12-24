#!/usr/bin/env bash
# Smoke test of the self-hosting image (SPECIFICATION.md §7.4): the README's first run,
# against an empty data folder. Adds a login, starts the container, waits for the health
# check, checks the fonts are served, signs in, saves a person, and checks the edit is
# committed to a new repository on main, including after `docker stop` (graceful
# shutdown flushes pending commits).
#
# Usage: scripts/docker-smoke.sh [image]
#   With an image (as CI passes the one it just built), tests that image. Without one, builds
#   legacy-graph:smoke from this working tree first, so a local run never tests stale code.
set -euo pipefail

IMAGE="${1:-legacy-graph:smoke}"
NAME="legacy-graph-smoke-$$"
PORT="${SMOKE_PORT:-3099}"
PASSWORD='smoke-test-password'
DATA="$(mktemp -d)"
JAR="$(mktemp)"

cleanup() {
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    rm -rf "$DATA" "$JAR"
}
trap cleanup EXIT

fail() {
    echo "FAIL: $*" >&2
    docker logs "$NAME" 2>&1 | grep -v '"level":30' | tail -40 >&2 || true
    exit 1
}

if [ $# -eq 0 ]; then
    docker build -q -t "$IMAGE" "$(dirname "$0")/.." >/dev/null
fi

USER_ARGS=(--user "$(id -u):$(id -g)" -v "$DATA:/data")

printf '%s\n%s\n' "$PASSWORD" "$PASSWORD" \
    | docker run --rm -i "${USER_ARGS[@]}" "$IMAGE" npm run --silent auth:add-user -- admin >/dev/null
[ -f "$DATA/_meta/auth.yaml" ] || fail "auth:add-user did not create _meta/auth.yaml"

docker run -d --name "$NAME" --init -p "127.0.0.1:$PORT:3000" "${USER_ARGS[@]}" "$IMAGE" >/dev/null

health=""
for _ in $(seq 1 90); do
    health="$(docker inspect -f '{{.State.Health.Status}}' "$NAME" 2>/dev/null || true)"
    [ "$health" = healthy ] && break
    [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = true ] || fail "container exited"
    sleep 2
done
[ "$health" = healthy ] || fail "container never became healthy ($health)"

api() { curl -sS -b "$JAR" -c "$JAR" -H 'content-type: application/json' "$@"; }

[ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/people")" = 401 ] \
    || fail "the API answered without a login"
[ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/people")" = 200 ] \
    || fail "the built client is not served"
css="$(curl -s "http://127.0.0.1:$PORT/" | grep -oE '/static/index-[^"]+\.css')" \
    || fail "index.html names no stylesheet"
font="$(curl -s "http://127.0.0.1:$PORT$css" | grep -oE '/static/inter-latin-opsz-normal-[^)"]+\.woff2')" \
    || fail "the stylesheet ($css) names no Inter font file"
headers="$(curl -s -o /dev/null -D - "http://127.0.0.1:$PORT$font" | tr -d '\r')" \
    || fail "could not fetch $font"
grep -qi '^content-type: font/woff2$' <<<"$headers" && grep -qi '^cache-control: public, max-age=31536000, immutable$' <<<"$headers" \
    || fail "$font is not served as a cacheable font: $headers"
api -o /dev/null -d "{\"username\":\"admin\",\"password\":\"$PASSWORD\"}" "http://127.0.0.1:$PORT/api/auth/login"
code="$(api -o /dev/null -w '%{http_code}' -d '{"names":[{"first":"Smoke","last":"Test"}],"sex":"U"}' "http://127.0.0.1:$PORT/api/people")"
[ "$code" = 201 ] || fail "creating a person returned $code"

# Stop before the commit debounce runs out: shutdown must flush it.
docker stop "$NAME" >/dev/null

[ "$(git -C "$DATA" symbolic-ref --short HEAD)" = main ] || fail "data folder is not a repository on main"
git -C "$DATA" log --format='%an: %s' | grep -q '^admin: Add person: Smoke Test$' \
    || fail "the edit was not committed: $(git -C "$DATA" log --oneline 2>&1)"
if docker logs "$NAME" 2>&1 | grep -E 'Failed to hydrate|Commit failed|must exist'; then
    fail "errors in the server log"
fi

echo "OK: $IMAGE serves the client, requires a login, and commits edits to a new repository"
