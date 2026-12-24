#!/usr/bin/env bash
# LOCAL ONLY: dependency download is permitted; all Wrangler/Worker execution
# happens with no inherited credentials and only a private loopback interface.
set -Eeuo pipefail
umask 077
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
REPO=$(cd -- "$HERE/../../../.." && pwd -P)
ROOT=$(mktemp -d /tmp/community-local-workerd.XXXXXXXX)
RUN_PID=
cleanup() {
  if [[ -n "$RUN_PID" ]]; then
    kill -TERM "$RUN_PID" 2>/dev/null || true
    wait "$RUN_PID" 2>/dev/null || true
  fi
  rm -rf -- "$ROOT"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
APP="$ROOT/project/script/cloudflare/api-migration-test/local-workerd"
PORTED="$ROOT/project/script/cloudflare/api-migration-test/ported"
printf 'Disposable run directory: %s\n' "$ROOT"
mkdir -p "$APP" "$PORTED" "$ROOT/project/script/render" "$ROOT/home" "$ROOT/cache" "$ROOT/state"
cp "$HERE/worker.mjs" "$HERE/wrangler.toml" "$HERE/runner.mjs" "$HERE/parent-death.py" "$HERE/fixtures.mjs" "$APP/"
cp "$REPO/script/cloudflare/api-migration-test/ported/"{security-session,community-posts,community-post-interactions,community-push-subscriptions,account-session-routes,community-session-route,community-sso-http,sso-exchange-store,account-handoff,credentials,registration-code-store,password-login-experiment}.mjs "$PORTED/"
cp "$REPO/script/render/community-post-interactions.js" "$ROOT/project/script/render/"
mkdir -p "$ROOT/project/script/cloudflare/api-migration-test/migrations"
cp "$REPO/script/cloudflare/api-migration-test/migrations/0001_initial.sql" "$ROOT/project/script/cloudflare/api-migration-test/migrations/"

printf '%s\n' 'Installing pinned Wrangler and Express into disposable /tmp directory...'
touch "$ROOT/home/user.npmrc" "$ROOT/home/global.npmrc"
( cd "$ROOT/project"
  env -i PATH="$PATH" HOME="$ROOT/home" npm_config_cache="$ROOT/cache" \
    npm_config_userconfig="$ROOT/home/user.npmrc" npm_config_globalconfig="$ROOT/home/global.npmrc" npm_config_update_notifier=false \
    npm install --no-audit --no-fund --save-exact wrangler@4.177.0 express@5.1.0
)
printf '%s\n' 'Starting local-only experiment in a private network namespace...'
# unshare must succeed: do not silently fall back to an externally connected
# runtime. Only loopback is brought up. A private PID namespace ensures all
# descendants die if its init dies; --kill-child covers termination of unshare.
env -i PATH="$PATH" HOME="$ROOT/home" XDG_CONFIG_HOME="$ROOT/home/config" \
  XDG_CACHE_HOME="$ROOT/home/cache" CI=true NO_COLOR=1 WRANGLER_SEND_METRICS=false \
  CLOUDFLARE_SEND_METRICS=false EXPERIMENT_ROOT="$ROOT" \
  python3 "$APP/parent-death.py" unshare --user --map-root-user --net --pid --fork --kill-child bash -c '
    set -e
    test "$BASHPID" -eq 1
    ip link set lo up
    test "$(ip -o link show | wc -l)" -eq 1
    test "$(ip -o link show | awk -F: "{print \$2}" | xargs)" = lo
    test -z "$(ip route show)"
    test -z "$(ip -6 route show)"
    echo "Private PID namespace and loopback-only network verified."
    exec node "$1"
  ' _ "$APP/runner.mjs" &
RUN_PID=$!
wait "$RUN_PID"
RUN_PID=
