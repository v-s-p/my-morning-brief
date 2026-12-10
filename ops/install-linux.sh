#!/usr/bin/env bash
# Install My Morning Brief for a dedicated Linux user (default: brief), so other users
# and agents on the machine cannot read its ChatGPT credentials.
#
#   sudo bash ops/install-linux.sh [--user brief] [--config /path/to/config.json]
#
# What it does (idempotent, safe to re-run):
#   1. creates the user with a private home (0700)
#   2. makes sure that user has Node.js >= 20 (official nodejs.org build, checksum-verified, in the user's home)
#   3. clones or updates the repository in the user's home
#   4. installs the config (0600) if given, creates the persistent host ID
#   5. enables lingering and the daily briefing + keepalive systemd user timers (time and timezone from the config)
#   6. verifies isolation: the invoking user must not be able to read the new home
# It never handles ChatGPT credentials. Sign-in is done later by the owner (login on a laptop + handoff).
set -euo pipefail

U=brief; CONFIG=""; REPO=https://github.com/v-s-p/my-morning-brief
while [ $# -gt 0 ]; do case "$1" in
  --user) U="$2"; shift 2;; --config) CONFIG="$2"; shift 2;; --repo) REPO="$2"; shift 2;;
  *) echo "unknown option $1"; exit 2;; esac; done
[ "$(id -u)" -eq 0 ] || { echo "RESULT=NEEDS_ROOT (run with sudo)"; exit 2; }
[[ "$U" =~ ^[a-z_][a-z0-9_-]{0,30}$ ]] || { echo "bad user name"; exit 2; }
INVOKER="${SUDO_USER:-root}"
say() { printf '%s\n' "$*"; }
as_user() { sudo -u "$U" -H bash -lc "$1"; }

# 1. user
if id -u "$U" >/dev/null 2>&1; then say "USER=$U exists"; else useradd --create-home --shell /bin/bash "$U"; say "USER=$U created"; fi
H=$(getent passwd "$U" | cut -d: -f6); chmod 700 "$H"

# 2. node >= 20 for that user
node_ok() { as_user 'command -v node >/dev/null && node -e "process.exit(+process.versions.node.split(\".\")[0] >= 20 ? 0 : 1)"'; }
if node_ok; then say "NODE=$(as_user 'node -v') (existing)"
else
  case "$(uname -m)" in aarch64|arm64) A=arm64;; x86_64) A=x64;; *) echo "RESULT=UNSUPPORTED_ARCH $(uname -m)"; exit 3;; esac
  as_user "set -e; mkdir -p ~/.local/node && cd ~/.local
    curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt -o node.sums
    F=\$(grep -o 'node-v22[^ ]*-linux-$A\.tar\.xz' node.sums | head -1)
    curl -fsSL https://nodejs.org/dist/latest-v22.x/\$F -o \$F
    grep \" \$F\$\" node.sums | sha256sum -c - >/dev/null
    tar -xJf \$F -C node --strip-components=1 && rm -f \$F node.sums
    grep -q '.local/node/bin' ~/.profile 2>/dev/null || echo 'export PATH=\"\$HOME/.local/node/bin:\$PATH\"' >> ~/.profile"
  node_ok || { echo "RESULT=NODE_INSTALL_FAILED"; exit 4; }
  say "NODE=$(as_user 'node -v') (installed in $H/.local/node, sha256 verified)"
fi

# 3. repository
as_user "set -e; if [ -d ~/my-morning-brief/.git ]; then cd ~/my-morning-brief && git pull -q --ff-only; else git clone -q $REPO ~/my-morning-brief; fi"
say "REPO=$(as_user 'cd ~/my-morning-brief && git rev-parse --short HEAD')"

# 4. config + host id
as_user 'cd ~/my-morning-brief && node src/cli.mjs init >/dev/null'
CFG="$H/.config/my-morning-brief/config.json"
if [ -n "$CONFIG" ]; then install -o "$U" -g "$(id -gn "$U")" -m 600 "$CONFIG" "$CFG"; say "CONFIG=installed"; else say "CONFIG=example (edit $CFG)"; fi
as_user 'cd ~/my-morning-brief && node -e "import(\"./src/config.mjs\").then(m=>m.loadConfig())"' >/dev/null || { echo "RESULT=CONFIG_INVALID"; exit 5; }
say "HOST_ID=$(as_user 'cd ~/my-morning-brief && node src/cli.mjs host')"

# 5. timers
loginctl enable-linger "$U"
UID_N=$(id -u "$U"); for i in $(seq 1 20); do [ -d "/run/user/$UID_N" ] && break; sleep 0.5; done
WHEN=$(as_user 'cd ~/my-morning-brief && node -e "import(\"./src/config.mjs\").then(m=>{const c=m.loadConfig();console.log(c.schedule+\":00\"+(c.timezone?\" \"+c.timezone:\"\"))})"')
as_user "set -e; export XDG_RUNTIME_DIR=/run/user/$UID_N; d=~/.config/systemd/user; mkdir -p \$d
  cp ~/my-morning-brief/ops/systemd/my-morning-brief*.service ~/my-morning-brief/ops/systemd/my-morning-brief*.timer \$d/
  sed -i \"s|^OnCalendar=.*|OnCalendar=*-*-* $WHEN|\" \$d/my-morning-brief.timer
  systemctl --user daemon-reload
  systemctl --user enable --now my-morning-brief.timer my-morning-brief-keepalive.timer >/dev/null 2>&1"
say "TIMER=$WHEN"
as_user "XDG_RUNTIME_DIR=/run/user/$UID_N systemctl --user list-timers --no-pager 'my-morning-brief*'" | sed 's/^/  /'

# 6. isolation check
if [ "$INVOKER" != root ] && sudo -u "$INVOKER" test -r "$H" 2>/dev/null; then say "ISOLATION_FILES=FAIL ($INVOKER can read $H)"; else say "ISOLATION_FILES=ok ($INVOKER cannot read $H)"; fi
if [ "$INVOKER" != root ] && sudo -u "$INVOKER" sudo -n true 2>/dev/null; then
  say "ISOLATION_SUDO=WARNING ($INVOKER has passwordless sudo and can still read anything, including $U's credentials)"
else say "ISOLATION_SUDO=ok ($INVOKER has no passwordless sudo)"; fi
say "CREDENTIALS=$( [ -f "$H/.config/my-morning-brief/siwc/owner.json" ] && echo present || echo 'none yet (owner signs in on a laptop, then handoff)')"
say "RESULT=OK"
