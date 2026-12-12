#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────
# AI Command Bridge — Start All Services
#
# Launches the backend server, mobile Expo app, and VS Code with
# the extension in development mode — all in one go.
#
# Usage:
#   ./start.sh              # start backend + CLI host + mobile
#   ./start.sh --no-mobile  # skip mobile (Expo)
#   ./start.sh --no-cli     # skip CLI host
#   ./start.sh --legacy-ext # launch archived VS Code extension instead of CLI
#   ./start.sh --install    # install deps first, then start
#   ./start.sh --tunnel     # use Expo tunnel mode (may prompt to install ngrok)
# ─────────────────────────────────────────────────────────────────

set -euo pipefail

# ── Resolve project root (directory containing this script) ──────
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT/backend"
CLI_DIR="$ROOT/npm-package"
MOBILE_DIR="$ROOT/mobile"
EXTENSION_DIR="$ROOT/extension"

# ── Colors ───────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; NC='\033[0m'

log()  { echo -e "${CYAN}[bridge]${NC} $*"; }
ok()   { echo -e "${GREEN}  ✔${NC} $*"; }
warn() { echo -e "${YELLOW}  ⚠${NC} $*"; }
err()  { echo -e "${RED}  ✗${NC} $*"; }

# ── Parse flags ──────────────────────────────────────────────────
RUN_MOBILE=true
RUN_CLI=true
RUN_EXT=false
INSTALL=false
EXPO_MODE="lan"

for arg in "$@"; do
  case "$arg" in
    --no-mobile)  RUN_MOBILE=false ;;
    --no-cli)     RUN_CLI=false    ;;
    --no-ext)     RUN_EXT=false    ;;
    --legacy-ext) RUN_EXT=true; RUN_CLI=false ;;
    --install)    INSTALL=true     ;;
    --tunnel)     EXPO_MODE="tunnel" ;;
    --help|-h)
      echo "Usage: ./start.sh [--no-mobile] [--no-cli] [--legacy-ext] [--install] [--tunnel]"
      echo ""
      echo "  --no-mobile   Skip starting the Expo mobile app"
      echo "  --no-cli      Skip starting the pure-CLI host"
      echo "  --legacy-ext  Launch archived VS Code extension instead of CLI host"
      echo "  --install     Run npm install in each package before starting"
      echo "  --tunnel      Use Expo tunnel mode (default is LAN to avoid ngrok prompt)"
      exit 0
      ;;
    *) warn "Unknown flag: $arg (ignored)" ;;
  esac
done

# ── Pre-flight checks ───────────────────────────────────────────
command -v node  >/dev/null 2>&1 || { err "node is required but not found. Install Node.js 18+."; exit 1; }
command -v npm   >/dev/null 2>&1 || { err "npm is required but not found."; exit 1; }

log "${BOLD}AI Command Bridge — starting all services${NC}"
echo ""

# ── Auto-detect local IP for mobile ─────────────────────────────
LOCAL_IP=""
if command -v ip >/dev/null 2>&1; then
  LOCAL_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}' | head -1)
elif command -v ifconfig >/dev/null 2>&1; then
  LOCAL_IP=$(ifconfig 2>/dev/null | grep 'inet ' | grep -v '127.0.0.1' | head -1 | awk '{print $2}' | sed 's/addr://')
fi
LOCAL_IP="${LOCAL_IP:-localhost}"

# ── Read backend port from .env or default ──────────────────────
BACKEND_PORT=3500
if [[ -f "$BACKEND_DIR/.env" ]]; then
  _p=$(grep -E '^PORT=' "$BACKEND_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2)
  [[ -n "$_p" ]] && BACKEND_PORT="$_p"
fi

# ── Read API key from .env ──────────────────────────────────────
API_KEY=""
if [[ -f "$BACKEND_DIR/.env" ]]; then
  API_KEY=$(grep -E '^API_KEY=' "$BACKEND_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2)
fi

# ── Collect PIDs for cleanup ─────────────────────────────────────
PIDS=()
CLEANED_UP=0

cleanup() {
  if [[ "$CLEANED_UP" -eq 1 ]]; then
    return
  fi
  CLEANED_UP=1
  trap - EXIT INT TERM

  echo ""
  log "Shutting down…"
  for pid in "${PIDS[@]}"; do
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
  ok "All services stopped."
}
trap cleanup EXIT INT TERM

# ── 1) Install dependencies (optional) ──────────────────────────
if $INSTALL; then
  log "Installing dependencies…"

  log "  → backend"
  (cd "$BACKEND_DIR" && npm install --silent) && ok "backend deps" || warn "backend npm install had warnings"

  log "  → cli (npm-package)"
  (cd "$CLI_DIR" && npm install --silent) && ok "cli deps" || warn "cli npm install had warnings"

  if $RUN_EXT; then
    log "  → extension (archived)"
    (cd "$EXTENSION_DIR" && npm install --silent) && ok "extension deps" || warn "extension npm install had warnings"
  fi

  if $RUN_MOBILE; then
    log "  → mobile"
    (cd "$MOBILE_DIR" && npm install --silent) && ok "mobile deps" || warn "mobile npm install had warnings"
  fi
  echo ""
fi

# ── 2) Backend .env check ───────────────────────────────────────
if [[ ! -f "$BACKEND_DIR/.env" ]]; then
  warn "No backend/.env found — creating one with defaults"
  cat > "$BACKEND_DIR/.env" <<EOF
PORT=3500
HOST=0.0.0.0
JWT_SECRET=$(node -e "process.stdout.write(require('crypto').randomBytes(48).toString('base64url'))")
API_KEY=$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))")
CORS_ORIGINS=*
LOG_LEVEL=info
SESSION_EXPIRY=86400
EOF
  ok "Created backend/.env with generated secrets"
  # Re-read
  API_KEY=$(grep -E '^API_KEY=' "$BACKEND_DIR/.env" | tail -1 | cut -d= -f2)
fi

# ── 3) Build CLI (or archived extension) ────────────────────────
if $RUN_CLI; then
  log "Building Hypecode CLI…"
  if (cd "$CLI_DIR" && npm run build >/dev/null 2>&1); then
    ok "CLI compiled"
  else
    warn "CLI build had errors"
  fi
  echo ""
fi

if $RUN_EXT; then
  log "Compiling archived extension…"
  if (cd "$EXTENSION_DIR" && npx tsc -p ./ 2>&1); then
    ok "Extension compiled"
  else
    warn "Extension compilation had errors (VS Code may still load it)"
  fi
  echo ""
fi

# ── 4) Start backend ────────────────────────────────────────────
log "Starting backend on port ${BACKEND_PORT}…"
(cd "$BACKEND_DIR" && npm run dev) &
PIDS+=($!)

# Wait for backend to be ready
_tries=0
while ! curl -sf "http://localhost:${BACKEND_PORT}/health" >/dev/null 2>&1; do
  sleep 0.5
  _tries=$((_tries + 1))
  if [[ $_tries -ge 20 ]]; then
    warn "Backend didn't respond on :${BACKEND_PORT}/health after 10s — continuing anyway"
    break
  fi
done
if [[ $_tries -lt 20 ]]; then
  ok "Backend ready at http://localhost:${BACKEND_PORT}"
fi
echo ""

# ── 5) Launch CLI host (or archived VS Code extension) ──────────
if $RUN_CLI; then
  log "Connecting Hypecode CLI host…"
  (cd "$CLI_DIR" && node dist/cli.js connect -s "http://127.0.0.1:${BACKEND_PORT}" -k "${API_KEY:-dev-api-key}" -d "$ROOT") &
  PIDS+=($!)
  ok "CLI host connected"
  echo ""
fi

if $RUN_EXT; then
  log "Launching archived VS Code extension…"
  code --extensionDevelopmentPath="$EXTENSION_DIR" "$ROOT" &
  PIDS+=($!)
  ok "VS Code launched in extension dev mode"
  echo ""
fi

# ── Summary ──────────────────────────────────────────────────────
echo ""
echo -e "${BOLD}┌──────────────────────────────────────────────────┐${NC}"
echo -e "${BOLD}│          Hypecode — AI Command Bridge            │${NC}"
echo -e "${BOLD}├──────────────────────────────────────────────────┤${NC}"
echo -e "│  Backend:    ${GREEN}http://localhost:${BACKEND_PORT}${NC}"
echo -e "│  Local IP:   ${CYAN}${LOCAL_IP}${NC}"
if [[ -n "$API_KEY" ]]; then
echo -e "│  API Key:    ${YELLOW}${API_KEY}${NC}"
fi
echo -e "│                                                  │"
echo -e "│  ${BOLD}Quick Setup:${NC}                                    │"
echo -e "│  1. Scan the QR code below with Expo Go          │"
echo -e "│  2. In mobile Settings, set Server URL to:       │"
echo -e "│     ${GREEN}http://${LOCAL_IP}:${BACKEND_PORT}${NC}"
echo -e "│  3. Enter API Key & 6-digit pairing code above   │"
echo -e "│                                                  │"
echo -e "│  ${YELLOW}Press Ctrl+C to stop all services${NC}               │"
echo -e "${BOLD}└──────────────────────────────────────────────────┘${NC}"
echo ""

# ── 6) Start mobile Expo (FOREGROUND — shows QR code + menu) ────
#    Runs last so the user gets the full interactive Expo terminal:
#    QR code, press 'a' for Android, 'i' for iOS, 'w' for web, etc.
if $RUN_MOBILE; then
  log "Starting mobile (Expo) — QR code will appear below…"
  echo -e "${YELLOW}─── Expo Dev Server ────────────────────────────────${NC}"
  echo ""
  (
    cd "$MOBILE_DIR"
    npx expo start --${EXPO_MODE}
  )
else
  # No mobile — just wait for background processes
  log "Running backend only. Press Ctrl+C to stop."
  wait
fi
