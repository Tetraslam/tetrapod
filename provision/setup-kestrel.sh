#!/bin/bash
# Deploy Kestrel: OpenCode V2 + dotagents config + Discord bridge on tetrapod.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
export PATH="$HOME/.opencode/bin:$HOME/.local/bin:$HOME/.local/share/mise/shims:$HOME/.local/share/pnpm:$HOME/.bun/bin:$PATH"

echo "==> syncing ~/.config/opencode from $HERE/opencode"
mkdir -p "$HOME/.config/opencode" "$HOME/.agents/skills" "$HOME/.agent-browser"
chmod 700 "$HOME/.config/opencode"

# Preserve mode-600 secret files while syncing tracked config, agents, skills, commands, plugins.
# Remove symlinks first so cp never writes through legacy symlinks into ~/tetrapod/provision/agent.
rm -f "$HOME/.config/opencode/opencode.json" "$HOME/.config/opencode/AGENTS.md" "$HOME/.config/opencode/package.json"
cp "$HERE/opencode/opencode.json" "$HOME/.config/opencode/opencode.json"
cp "$HERE/opencode/AGENTS.md" "$HOME/.config/opencode/AGENTS.md"
cp "$HERE/opencode/package.json" "$HOME/.config/opencode/package.json"
rm -rf "$HOME/.config/opencode/artifacts" "$HOME/.config/opencode/tell" "$HOME/.config/opencode/mise-shims" \
       "$HOME/.config/opencode/events" "$HOME/.config/opencode/agents" "$HOME/.config/opencode/skills" "$HOME/.config/opencode/commands" "$HOME/.config/opencode/context"
cp -r "$HERE/opencode/artifacts" "$HERE/opencode/tell" "$HERE/opencode/mise-shims" \
      "$HERE/opencode/events" "$HERE/opencode/agents" "$HERE/opencode/skills" "$HERE/opencode/commands" "$HERE/opencode/context" "$HOME/.config/opencode/"
rm -rf "$HOME/.agents/skills/agent-browser"
cp -r "$HERE/opencode/skills/agent-browser" "$HOME/.agents/skills/agent-browser"

echo "==> installing OpenCode plugin dependencies"
(cd "$HOME/.config/opencode" && npm install --silent)

echo "==> configuring agent-browser (Lightpanda default + native ARM64 Chromium fallback)"
cat > "$HOME/.agent-browser/config.json" <<'EOF'
{
  "$schema": "https://agent-browser.dev/schema.json",
  "engine": "lightpanda"
}
EOF
CHROME_BIN="$(find "$HOME/.cache/ms-playwright" -maxdepth 4 -type f -name chrome 2>/dev/null | head -n 1 || true)"
if [ -n "$CHROME_BIN" ]; then
  printf '#!/bin/sh\nexec "%s" --no-sandbox "$@"\n' "$CHROME_BIN" | sudo tee /usr/local/bin/chromium-agent >/dev/null
  sudo chmod 755 /usr/local/bin/chromium-agent
fi

echo "==> provisioning mode-600 secrets from 1Password"
OPENROUTER_KEY="$(opa read 'op://Agents/OpenRouter API Key - tetrapod/credential' 2>/dev/null || true)"
FAL_KEY_VALUE="$(opa read 'op://Agents/Fal API key/credential' 2>/dev/null || true)"
VENICE_KEY="$(opa read 'op://Agents/Venice AI - Sakuga/credential' 2>/dev/null || true)"
{
  [ -n "$OPENROUTER_KEY" ] && printf 'OPENROUTER_API_KEY=%s\n' "$OPENROUTER_KEY"
  # sakuga (media make/look) reads these from the agent's environment.
  [ -n "$FAL_KEY_VALUE" ] && printf 'FAL_KEY=%s\n' "$FAL_KEY_VALUE"
  [ -n "$VENICE_KEY" ] && printf 'VENICE_API_KEY=%s\n' "$VENICE_KEY"
  true
} | sudo tee /opt/tetrapod/opencode-serve.env >/dev/null
sudo chown tetraslam:tetraslam /opt/tetrapod/opencode-serve.env
sudo chmod 600 /opt/tetrapod/opencode-serve.env

echo "==> linking synced repos in ~/Programming (dotagents, sakuga, tetrastack, playground, runs, tetracover)"
# Kestrel keeps these in sync on a weekly automation; setup only clones missing ones.
mkdir -p "$HOME/Programming" "$HOME/.local/bin" "$HOME/.agents/skills"
for repo in dotagents sakuga tetrastack playground runs tetracover; do
  [ -d "$HOME/Programming/$repo/.git" ] || gh repo clone "Tetraslam/$repo" "$HOME/Programming/$repo" -- -q || echo "WARN: could not clone $repo" >&2
done
[ -x "$HOME/Programming/sakuga/bin/sakuga" ] && ln -sfn "$HOME/Programming/sakuga/bin/sakuga" "$HOME/.local/bin/sakuga"
[ -d "$HOME/Programming/sakuga/skill/sakuga" ] && ln -sfn "$HOME/Programming/sakuga/skill/sakuga" "$HOME/.agents/skills/sakuga"
[ -f "$HOME/Programming/tetrastack/SKILL.md" ] && ln -sfn "$HOME/Programming/tetrastack" "$HOME/.agents/skills/tetrastack"
[ -d "$HOME/Programming/runs/skill/runs" ] && ln -sfn "$HOME/Programming/runs/skill/runs" "$HOME/.agents/skills/runs"
[ -f "$HOME/Programming/tetracover/SKILL.md" ] && ln -sfn "$HOME/Programming/tetracover" "$HOME/.agents/skills/tetracover"
[ -f "$HOME/Programming/tetracover/SKILL.md" ] && ln -sfn "$HOME/Programming/tetracover" "$HOME/.agents/skills/tetracover"
ln -sfn "$HOME/.config/opencode/events/emit.mjs" "$HOME/.local/bin/emit"
# sakuga shells out to ImageMagick 7's `magick`; Ubuntu arm64 only ships IM6.
if ! command -v magick >/dev/null 2>&1 || [ -L "$HOME/.local/bin/magick" ] || grep -q "IM6" "$HOME/.local/bin/magick" 2>/dev/null; then
  install -m755 "$HERE/bin/magick-im6-shim" "$HOME/.local/bin/magick"
fi
chmod +x "$HOME/.config/opencode/events/emit.mjs" "$HOME/.config/opencode/events/eventsd.mjs"
if [ ! -x "$HOME/.local/bin/runsd" ]; then
  echo "==> installing runs + runsd from the latest release (checksum-verified)"
  tmp="$(mktemp -d)"
  arch="$(uname -m)-unknown-linux-gnu"
  if (cd "$tmp" && gh release download -R Tetraslam/runs -p "runs-*-${arch}.tar.gz" -p SHA256SUMS \
      && grep -- "-${arch}.tar.gz" SHA256SUMS | sha256sum -c - \
      && tar -xzf runs-*-"${arch}".tar.gz \
      && install -m755 runs-*-"${arch}"/runs runs-*-"${arch}"/runsd "$HOME/.local/bin/"); then
    :
  else
    echo "WARN: runs release install failed" >&2
  fi
  rm -rf "$tmp"
fi

DISCORD_TOKEN="$(opa read 'op://Agents/NULLCLAW_DISCORD/bot token' 2>/dev/null || opa read 'op://Agents/NULLCLAW_DISCORD/token' 2>/dev/null || true)"
if [ -z "$DISCORD_TOKEN" ] && [ -f "$HOME/.nullclaw/config.json" ]; then
  DISCORD_TOKEN="$(jq -r '.channels.discord.accounts.default.token // empty' "$HOME/.nullclaw/config.json")"
fi
if [ -z "$DISCORD_TOKEN" ]; then
  echo "ERROR: could not resolve Discord bot token" >&2
  exit 1
fi
OPENAI_KEY="$(opa read 'op://Agents/OpenAI API Key/credential' 2>/dev/null || true)"
if [ -z "$OPENAI_KEY" ]; then
  echo "WARN: no OpenAI key in 1Password; Discord voice messages will not be transcribed" >&2
fi
{
  printf 'DISCORD_TOKEN=%s\n' "$DISCORD_TOKEN"
  [ -n "$OPENAI_KEY" ] && printf 'OPENAI_API_KEY=%s\n' "$OPENAI_KEY"
  printf 'MENTION_EXEMPT_CHANNELS=1475401568173162578\n'
  printf 'KESTREL_DEFAULT_MODEL=claude-agent/opus\n'
} | sudo tee /opt/tetrapod/kestrel-discord.env >/dev/null
sudo chown tetraslam:tetraslam /opt/tetrapod/kestrel-discord.env
sudo chmod 600 /opt/tetrapod/kestrel-discord.env

echo "==> deploying /opt/tetrapod/kestrel-discord"
sudo install -d -o tetraslam -g tetraslam /opt/tetrapod/kestrel-discord /opt/tetrapod/kestrel
cp "$HERE/kestrel-discord/package.json" "$HERE/kestrel-discord/index.ts" "$HERE/kestrel-discord/transcribe.ts" "$HERE/kestrel-discord/reactions.ts" /opt/tetrapod/kestrel-discord/
(cd /opt/tetrapod/kestrel-discord && bun install --silent)

echo "==> stopping legacy nullclaw services"
sudo systemctl disable --now nullclaw.service nullclaw-kuma-push.timer nullclaw-kuma-push.service nullclaw-defib.service 2>/dev/null || true

echo "==> installing & starting opencode-serve + kestrel-discord"
sudo cp "$HERE/systemd/opencode-serve.service" \
        "$HERE/systemd/kestrel-discord.service" \
        "$HERE/systemd/kestrel-kuma-push.service" \
        "$HERE/systemd/kestrel-kuma-push.timer" \
        "$HERE/systemd/eventsd.service" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now eventsd.service
sudo systemctl restart eventsd.service
if [ -x "$HOME/.local/bin/runsd" ] && [ -f "$HOME/Programming/runs/systemd/runsd.service" ]; then
  # runsd is a systemd *user* service (upstream unit) so `runs update` can
  # restart it without sudo; linger keeps it running with no login session.
  sudo systemctl disable --now runsd.service 2>/dev/null || true
  sudo rm -f /etc/systemd/system/runsd.service
  sudo loginctl enable-linger "$USER"
  mkdir -p "$HOME/.config/systemd/user"
  cp "$HOME/Programming/runs/systemd/runsd.service" "$HOME/.config/systemd/user/runsd.service"
  XDG_RUNTIME_DIR="/run/user/$(id -u)" systemctl --user daemon-reload
  XDG_RUNTIME_DIR="/run/user/$(id -u)" systemctl --user enable --now runsd.service
fi
sudo systemctl enable --now opencode-serve.service
for _ in $(seq 1 20); do
  if [ -f "$HOME/.local/state/opencode/service.json" ]; then
    break
  fi
  sleep 1
done
sudo systemctl restart opencode-serve.service
sleep 2
sudo systemctl enable --now kestrel-discord.service kestrel-kuma-push.timer
sudo systemctl restart kestrel-discord.service
echo "==> done! opencode-serve + kestrel-discord active."
