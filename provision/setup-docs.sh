#!/bin/bash
# Build and deploy Tetrapod Docs (doc.tetraslam.world: Zipline reader + margin comments).
# Pass --web to rebuild and swap only the web UI without restarting the backend.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WEB_ONLY=0
[ "${1:-}" = "--web" ] && WEB_ONLY=1

export PATH="$HOME/.local/share/mise/shims:$HOME/.bun/bin:$HOME/.local/bin:$PATH"

deploy_web() {
  echo "==> building docs web UI (vite)"
  (
    cd "$HERE/docs/web"
    bun install --frozen-lockfile 2>/dev/null || bun install --no-save
    bun run build
  )
  sudo install -d -o tetraslam -g tetraslam /opt/tetrapod/docs
  rm -rf /opt/tetrapod/docs/web.next
  cp -r "$HERE/docs/web/dist" /opt/tetrapod/docs/web.next
  rm -rf /opt/tetrapod/docs/web
  mv /opt/tetrapod/docs/web.next /opt/tetrapod/docs/web
}

if [ "$WEB_ONLY" = 1 ]; then
  deploy_web
  echo "==> docs web UI deployed at https://doc.tetraslam.world"
  exit 0
fi

deploy_web

echo "==> deploying /opt/tetrapod/docs/server"
sudo install -d -o tetraslam -g tetraslam /opt/tetrapod/docs/server
cp "$HERE/docs/server/package.json" "$HERE/docs/server/bun.lock" \
  "$HERE/docs/server/index.ts" "$HERE/docs/server/app.ts" \
  "$HERE/docs/server/db.ts" "$HERE/docs/server/markdown.ts" \
  "$HERE/docs/server/zipline.ts" /opt/tetrapod/docs/server/
(cd /opt/tetrapod/docs/server && (bun install --frozen-lockfile --silent 2>/dev/null || (rm -f bun.lock && bun install --silent)))

echo "==> syncing /opt/tetrapod/docs.env (ZIPLINE_TOKEN)"
if command -v opa >/dev/null 2>&1 && zipline_token="$(opa read 'op://Agents/ZIPLINE/credential' 2>/dev/null)" && [ -n "$zipline_token" ]; then
  env_tmp="$(mktemp)"
  trap 'rm -f "$env_tmp"' EXIT
  umask 077
  printf 'ZIPLINE_TOKEN=%s\n' "$zipline_token" >"$env_tmp"
  sudo install -o tetraslam -g tetraslam -m 600 "$env_tmp" /opt/tetrapod/docs.env
  rm -f "$env_tmp"
else
  echo "WARN: could not read op://Agents/ZIPLINE/credential; leaving /opt/tetrapod/docs.env unchanged" >&2
fi

echo "==> syncing Authelia users & rules (adds ruby in group:docs)"
sudo install -m755 "$HERE/bin/public-services-provision" /usr/local/bin/public-services-provision
bash "$HERE/bin/public-services-provision"
sudo docker restart provision-authelia-1

echo "==> installing & starting tetrapod-docs.service"
sudo cp "$HERE/systemd/tetrapod-docs.service" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now tetrapod-docs.service
sudo systemctl restart tetrapod-docs.service

echo "==> reloading Caddy for doc.tetraslam.world"
sudo docker restart provision-caddy-1

for _ in $(seq 1 15); do
  if curl -fsS http://127.0.0.1:3205/health >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

curl -fsS http://127.0.0.1:3205/health
echo ""
echo "==> docs deployed at https://doc.tetraslam.world"
