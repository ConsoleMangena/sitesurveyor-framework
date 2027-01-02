#!/usr/bin/env bash
# ==============================================================================
# SiteSurveyor web — build and publish to a cPanel document root
# ==============================================================================
# Run this on the server, from anywhere: it finds the repository itself, uses the
# Node.js Selector virtualenv it is told about (or whatever `node` is on PATH),
# builds only `@sitesurveyor/web`, and mirrors `apps/web/dist` into the document
# root.
#
#   ./scripts/deploy-web.sh --venv /home/<user>/nodevenv/sitesurveyor/20/bin/activate
#   ./scripts/deploy-web.sh --dry-run                       # show the rsync plan
#   ./scripts/deploy-web.sh --skip-install                  # lockfile unchanged
#   DOCROOT=/home/<user>/domains/example.com/public_html ./scripts/deploy-web.sh
#
# Configuration, by flag or environment:
#   --docroot DIR   where the site is served from      (default: ~/public_html)
#   --venv FILE     the virtualenv's bin/activate      (default: PATH node)
#   --dry-run       pass -n to rsync, change nothing
#   --skip-install  skip `npm ci` (it is the slowest step)
#   --allow-no-env  build without apps/web/.env.production, at your own risk
#
# The env guard is the point of the script: `VITE_*` values are compiled into the
# bundle, so building without them produces a site that loads and then cannot
# reach Supabase. That failure looks like a frontend bug and costs an afternoon.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WEB_DIR="$REPO_ROOT/apps/web"
DIST_DIR="$WEB_DIR/dist"

DOCROOT="${DOCROOT:-$HOME/public_html}"
VENV_ACTIVATE="${VENV_ACTIVATE:-}"
DRY_RUN=0
SKIP_INSTALL=0
ALLOW_NO_ENV=0

die() { printf '\033[31mdeploy-web: %s\033[0m\n' "$*" >&2; exit 1; }
say() { printf '\033[36m==>\033[0m %s\n' "$*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --docroot)      DOCROOT="${2:?--docroot needs a path}"; shift 2 ;;
    --docroot=*)    DOCROOT="${1#*=}"; shift ;;
    --venv)         VENV_ACTIVATE="${2:?--venv needs a path}"; shift 2 ;;
    --venv=*)       VENV_ACTIVATE="${1#*=}"; shift ;;
    --dry-run|-n)   DRY_RUN=1; shift ;;
    --skip-install) SKIP_INSTALL=1; shift ;;
    --allow-no-env) ALLOW_NO_ENV=1; shift ;;
    -h|--help)      awk 'NR > 1 && /^#/ {sub(/^# ?/, ""); print; next} NR > 1 {exit}' \
                      "${BASH_SOURCE[0]}"; exit 0 ;;
    *)              die "unknown argument: $1 (try --help)" ;;
  esac
done

[ -f "$WEB_DIR/package.json" ] || die "no apps/web/package.json under $REPO_ROOT"
command -v npm >/dev/null 2>&1 || [ -n "$VENV_ACTIVATE" ] || die "npm not found; pass --venv or enable the Node.js app"

if [ -n "$VENV_ACTIVATE" ]; then
  [ -f "$VENV_ACTIVATE" ] || die "virtualenv activate script not found: $VENV_ACTIVATE"
  # shellcheck disable=SC1090
  . "$VENV_ACTIVATE"
  say "virtualenv: $VENV_ACTIVATE"
fi

# Vite 8 accepts ^20.19.0 || >=22.12.0. cPanel's selector offers whole majors,
# and 20.18 or 18.x still look plausible in a dropdown, so check rather than
# trust the label.
NODE_VERSION="$(node -v 2>/dev/null | sed 's/^v//')"
[ -n "$NODE_VERSION" ] || die "node not found on PATH after activation"
NODE_MAJOR="${NODE_VERSION%%.*}"
NODE_MINOR="$(printf '%s' "$NODE_VERSION" | cut -d. -f2)"
if [ "$NODE_MAJOR" -eq 20 ] && [ "$NODE_MINOR" -ge 19 ]; then :
elif [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -ge 12 ]; then :
elif [ "$NODE_MAJOR" -ge 23 ]; then :
else
  die "node $NODE_VERSION cannot build this app: Vite 8 needs ^20.19.0 || >=22.12.0"
fi
say "node $NODE_VERSION"

ENV_FILE=""
for candidate in "$WEB_DIR/.env.production" "$WEB_DIR/.env"; do
  [ -f "$candidate" ] && ENV_FILE="$candidate" && break
done
if [ -z "$ENV_FILE" ]; then
  [ "$ALLOW_NO_ENV" -eq 1 ] || die "no apps/web/.env.production — see apps/web/.env.example (or pass --allow-no-env)"
  say "warning: building without an env file"
elif ! grep -qE '^[[:space:]]*VITE_SUPABASE_URL=[^[:space:]]' "$ENV_FILE"; then
  [ "$ALLOW_NO_ENV" -eq 1 ] || die "$ENV_FILE has no VITE_SUPABASE_URL — the bundle would ship unconfigured"
  say "warning: $ENV_FILE has no VITE_SUPABASE_URL"
else
  say "env: $ENV_FILE"
fi

# `vite.config.ts` emits four research PDFs as build assets, reading each one
# from `paper/`. They are build artefacts, not repository content: nothing under
# `paper/*.pdf` has ever been committed, so a fresh clone fails the build with
# ENOENT on whichever one is missing. Check before spending minutes on `npm ci`.
MISSING_PAPERS=()
for paper in main.pdf framework.pdf earth-observation.pdf bounded-agents.pdf; do
  [ -f "$REPO_ROOT/paper/$paper" ] || MISSING_PAPERS+=("paper/$paper")
done
if [ "${#MISSING_PAPERS[@]}" -gt 0 ]; then
  printf 'deploy-web: the build reads these PDFs from paper/, and they are missing:\n' >&2
  printf '  %s\n' "${MISSING_PAPERS[@]}" >&2
  die "run 'make -C paper' or copy them from the machine that built them, then retry"
fi

cd "$REPO_ROOT"
if [ "$SKIP_INSTALL" -eq 1 ]; then
  say "skipping npm ci"
else
  say "npm ci"
  npm ci
fi

# `build:web`, never `build`: the root task runs turbo over every workspace, and
# the desktop app's build is `tauri build`, which wants a Rust toolchain this
# host does not have.
say "npm run build:web"
npm run build:web

[ -f "$DIST_DIR/index.html" ] || die "build produced no $DIST_DIR/index.html"
[ -f "$DIST_DIR/.htaccess" ] || say "warning: dist has no .htaccess — app routes will 404 on reload"

mkdir -p "$DOCROOT"
RSYNC_ARGS=(-a --delete --itemize-changes --exclude 'cgi-bin')
[ "$DRY_RUN" -eq 1 ] && RSYNC_ARGS+=(-n) && say "dry run: nothing is written"

# `--delete` is what keeps retired hashed chunks from accumulating, and it also
# means anything else living in the document root is removed: check `--dry-run`
# the first time. `cgi-bin` is cPanel's, so it is spared.
say "publish $DIST_DIR -> $DOCROOT"
rsync "${RSYNC_ARGS[@]}" "$DIST_DIR/" "$DOCROOT/"

if [ "$DRY_RUN" -eq 0 ]; then
  cat <<'EOF'

Published. Verify from outside the host:

  curl -sI https://<domain>/workbench | head -3     # 200, not 404
  curl -sI https://<domain>/sw.js | grep -i cache   # no-cache, must-revalidate
  curl -s  https://<domain>/sitemap.xml | head -3

Supabase -> Auth -> URL Configuration must list the origin and
<origin>/auth/callback, or confirmation emails and OAuth bounces.
EOF
fi
