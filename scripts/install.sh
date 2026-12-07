#!/usr/bin/env bash
set -euo pipefail

# llmyard interactive installer
# Checks platform & git, Node.js (22.18+ or 24+) & npm,
# installs llmyard@latest (and optionally llmtop@latest),
# runs `llmyard init`, optionally configures provider hooks/writable roots,
# and verifies the CLI + PATH setup.

LLMYARD_NODE_DIR="${LLMYARD_NODE_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/llmyard/node}"
LLMYARD_NPM_PREFIX="${LLMYARD_NPM_PREFIX:-$HOME/.local}"
LLMYARD_PACKAGE_SPEC="${LLMYARD_PACKAGE_SPEC:-llmyard@latest}"
LLMYARD_LLMTOP_SPEC="${LLMYARD_LLMTOP_SPEC:-llmtop@latest}"
LLMYARD_NODE_DIST_URL="${LLMYARD_NODE_DIST_URL:-https://nodejs.org/dist}"
LLMYARD_NODE_MAJOR="${LLMYARD_NODE_MAJOR:-24}"
LLMYARD_YARD_HOME="${LLMYARD_HOME:-$HOME/.llmyard}"

ORIGINAL_PATH="${PATH:-}"
AUTO_YES=0
WITH_HOOKS=""
WITH_LLMTOP=""
RUN_INIT=1
DRY_RUN=0
TMP_DIR=""
NEW_BIN_DIRS=()

cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_DIM=$'\033[2m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_RED=$'\033[31m'
  C_CYAN=$'\033[36m'
else
  C_RESET=""
  C_BOLD=""
  C_DIM=""
  C_GREEN=""
  C_YELLOW=""
  C_RED=""
  C_CYAN=""
fi

ok()   { printf "  %s[OK]%s  %s\n" "$C_GREEN" "$C_RESET" "$*"; }
info() { printf "  %s[..]%s  %s\n" "$C_CYAN" "$C_RESET" "$*"; }
warn() { printf "  %s[!]%s   %s\n" "$C_YELLOW" "$C_RESET" "$*"; }
err()  { printf "  %s[ERR]%s %s\n" "$C_RED" "$C_RESET" "$*" >&2; }
step() { printf "\n%s[%s]%s %s%s%s\n" "$C_BOLD" "$1" "$C_RESET" "$C_BOLD" "$2" "$C_RESET"; }

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Interactive installer for llmyard. Checks dependencies, installs llmyard via
npm, initializes your Yard, and optionally configures provider hooks and sandbox
writable roots.

Options:
  -y, --yes        Auto-confirm required steps (user-local Node.js, ~/.local npm
                   prefix fallback, PATH update, llmyard init). Skips optional
                   llmtop and provider hook setup unless --with-llmtop /
                   --with-hooks is also passed.
  --with-hooks     Auto-confirm configuring detected Claude, Codex, and
                   Antigravity SessionStart hooks / writable roots.
  --no-hooks       Skip configuring provider hooks without prompting.
  --with-llmtop    Auto-confirm installing llmtop@latest if missing.
  --no-llmtop      Skip installing llmtop without prompting.
  --no-init        Skip running `llmyard init`.
  --dry-run        Check environment and print planned actions without changing files.
  -h, --help       Show this help message and exit.

Environment overrides:
  LLMYARD_HOME           Yard directory (default: ~/.llmyard)
  LLMYARD_NODE_DIR       User-local Node.js directory (default: ~/.local/share/llmyard/node)
  LLMYARD_NPM_PREFIX     Fallback npm global prefix (default: ~/.local)
  LLMYARD_PACKAGE_SPEC   npm package spec to install (default: llmyard@latest)
  LLMYARD_LLMTOP_SPEC    Optional companion spec (default: llmtop@latest)
  LLMYARD_NODE_DIST_URL  Node.js dist mirror URL (default: https://nodejs.org/dist)
  LLMYARD_NODE_MAJOR     Node.js major version to install (default: 24)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -y|--yes)
      AUTO_YES=1
      shift
      ;;
    --with-hooks)
      WITH_HOOKS="yes"
      shift
      ;;
    --no-hooks)
      WITH_HOOKS="no"
      shift
      ;;
    --with-llmtop)
      WITH_LLMTOP="yes"
      shift
      ;;
    --no-llmtop)
      WITH_LLMTOP="no"
      shift
      ;;
    --no-init)
      RUN_INIT=0
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      err "Unknown option: $1"
      printf "\nRun with --help for usage.\n" >&2
      exit 1
      ;;
  esac
done

ask_yes_no() {
  local prompt="$1"
  local default_ans="${2:-N}"
  local hint="[y/N]"
  if [ "$default_ans" = "Y" ] || [ "$default_ans" = "y" ]; then
    hint="[Y/n]"
  fi

  local reply=""
  if [ -t 0 ]; then
    printf "  %s %s: " "$prompt" "$hint"
    IFS= read -r reply || true
  elif [ -r /dev/tty ]; then
    printf "  %s %s: " "$prompt" "$hint" > /dev/tty
    IFS= read -r reply < /dev/tty || true
  else
    reply="$default_ans"
  fi

  reply="${reply:-$default_ans}"
  case "$reply" in
    y|Y|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

prepend_path_once() {
  local dir="$1"
  case ":$PATH:" in
    *":$dir:"*) ;;
    *) PATH="$dir:$PATH" ;;
  esac
}

record_new_bin_dir() {
  local dir="$1"
  case ":$ORIGINAL_PATH:" in
    *":$dir:"*) return 0 ;;
  esac
  local existing
  for existing in "${NEW_BIN_DIRS[@]+"${NEW_BIN_DIRS[@]}"}"; do
    [ "$existing" = "$dir" ] && return 0
  done
  NEW_BIN_DIRS+=("$dir")
}

check_node_bin() {
  local node_bin="$1"
  NODE_CHECK_REASON=""

  if [ -z "$node_bin" ] || [ ! -x "$node_bin" ]; then
    NODE_CHECK_REASON="node binary not found"
    return 1
  fi

  local raw_ver
  raw_ver="$("$node_bin" -v 2>/dev/null || true)"
  if [ -z "$raw_ver" ]; then
    NODE_CHECK_REASON="failed to run '$node_bin -v'"
    return 1
  fi

  local ver="${raw_ver#v}"
  local major minor
  major="${ver%%.*}"
  local rest="${ver#*.}"
  minor="${rest%%.*}"

  if ! printf "%s" "$major" | grep -qE '^[0-9]+$' || ! printf "%s" "$minor" | grep -qE '^[0-9]+$'; then
    NODE_CHECK_REASON="could not parse Node.js version '$raw_ver'"
    return 1
  fi

  if [ "$major" -eq 23 ]; then
    NODE_CHECK_REASON="Node $raw_ver is unsupported (requires Node ^22.18.0 or >=24.0.0)"
    return 1
  fi

  if [ "$major" -lt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -lt 18 ]; }; then
    NODE_CHECK_REASON="Node $raw_ver is too old (requires Node ^22.18.0 or >=24.0.0)"
    return 1
  fi

  NODE_DETECTED_VERSION="$raw_ver"
  return 0
}

fetch_to_file() {
  local url="$1"
  local dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    err "Neither curl nor wget is installed; cannot download files."
    return 1
  fi
}

verify_sha256() {
  local file="$1"
  local expected="$2"
  local actual=""
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  else
    warn "Neither sha256sum nor shasum found; skipping checksum verification."
    return 0
  fi

  if [ "$actual" != "$expected" ]; then
    err "SHA-256 mismatch for $file"
    err "  Expected: $expected"
    err "  Actual:   $actual"
    return 1
  fi
  return 0
}

is_dir_writable() {
  local dir="$1"
  if [ -d "$dir" ]; then
    [ -w "$dir" ]
    return $?
  fi
  local parent
  parent="$(dirname "$dir")"
  while [ "$parent" != "/" ] && [ ! -d "$parent" ]; do
    parent="$(dirname "$parent")"
  done
  [ -w "$parent" ]
}

is_npm_prefix_writable() {
  local prefix="$1"
  if [ -z "$prefix" ]; then
    return 1
  fi
  if [ -d "$prefix/lib/node_modules" ] && [ ! -w "$prefix/lib/node_modules" ]; then
    return 1
  fi
  if [ -d "$prefix/bin" ] && [ ! -w "$prefix/bin" ]; then
    return 1
  fi
  is_dir_writable "$prefix"
}

detect_shell_profile() {
  local shell_name
  shell_name="$(basename "${SHELL:-}")"
  case "$shell_name" in
    zsh)  printf "%s\n" "$HOME/.zshrc" ;;
    bash) printf "%s\n" "$HOME/.bashrc" ;;
    *)    printf "%s\n" "$HOME/.profile" ;;
  esac
}

# ---------------------------------------------------------------------------
# Banner
# ---------------------------------------------------------------------------
printf "%sllmyard installer%s" "$C_BOLD" "$C_RESET"
if [ "$DRY_RUN" -eq 1 ]; then
  printf " %s(dry-run)%s" "$C_YELLOW" "$C_RESET"
fi
printf "\n"
printf "%s------------------------------------------------------------%s\n" "$C_DIM" "$C_RESET"
printf "  Flow:\n"
printf "    1. Check platform (Linux / macOS) & git\n"
printf "    2. Check Node.js (^22.18.0 or >=24.0.0) & npm\n"
printf "    3. Install %s via npm (and optional llmtop)\n" "$LLMYARD_PACKAGE_SPEC"
printf "    4. Initialize Yard (%s) & optional provider hooks\n" "$LLMYARD_YARD_HOME"
printf "    5. Verify llmyard doctor & PATH\n"
printf "%s------------------------------------------------------------%s\n" "$C_DIM" "$C_RESET"

# ---------------------------------------------------------------------------
# [1/5] Platform & git check
# ---------------------------------------------------------------------------
step "1/5" "Checking platform & git"

UNAME_S="${LLMYARD_UNAME_S:-$(uname -s)}"
UNAME_M="${LLMYARD_UNAME_M:-$(uname -m)}"

case "$UNAME_S" in
  Linux)  OS="linux" ;;
  Darwin) OS="darwin" ;;
  MINGW*|MSYS*|CYGWIN*|Windows_NT)
    err "Windows is not supported by llmyard."
    exit 1
    ;;
  *)
    err "Unsupported operating system: $UNAME_S (llmyard supports Linux and macOS)."
    exit 1
    ;;
esac

case "$UNAME_M" in
  x86_64|amd64)  ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *)
    err "Unsupported CPU architecture: $UNAME_M (supported: x86_64/amd64, arm64/aarch64)."
    exit 1
    ;;
esac

ok "Platform: $OS ($ARCH)"

if command -v git >/dev/null 2>&1; then
  ok "git: $(git --version 2>/dev/null || echo 'found')"
else
  err "'git' is required by llmyard. Please install git and re-run."
  exit 1
fi

# ---------------------------------------------------------------------------
# [2/5] Node.js & npm check
# ---------------------------------------------------------------------------
step "2/5" "Checking Node.js (^22.18.0 or >=24.0.0) & npm"

NODE_OK=0
NODE_DETECTED_VERSION=""
NODE_CHECK_REASON=""
ACTIVE_NODE_BIN="$(command -v node 2>/dev/null || true)"

if [ -n "$ACTIVE_NODE_BIN" ]; then
  if check_node_bin "$ACTIVE_NODE_BIN"; then
    if command -v npm >/dev/null 2>&1; then
      NODE_OK=1
    else
      NODE_CHECK_REASON="node $NODE_DETECTED_VERSION found at $ACTIVE_NODE_BIN, but npm is missing"
    fi
  fi
else
  NODE_CHECK_REASON="node is not installed or not on PATH"
fi

if [ "$NODE_OK" -eq 0 ] && [ -x "$LLMYARD_NODE_DIR/bin/node" ]; then
  if check_node_bin "$LLMYARD_NODE_DIR/bin/node" && [ -x "$LLMYARD_NODE_DIR/bin/npm" ]; then
    prepend_path_once "$LLMYARD_NODE_DIR/bin"
    record_new_bin_dir "$LLMYARD_NODE_DIR/bin"
    ACTIVE_NODE_BIN="$LLMYARD_NODE_DIR/bin/node"
    NODE_OK=1
  fi
fi

if [ "$NODE_OK" -eq 1 ]; then
  ok "Node $NODE_DETECTED_VERSION at $ACTIVE_NODE_BIN"
  ok "npm $(npm -v 2>/dev/null || echo 'found') at $(command -v npm)"
else
  warn "$NODE_CHECK_REASON"
  printf "\n"
  info "llmyard requires Node.js ^22.18.0 or >=24.0.0 and npm."
  info "Can install official Node.js v${LLMYARD_NODE_MAJOR} LTS (user-local, NO sudo required):"
  info "  Target directory: $LLMYARD_NODE_DIR"
  info "  Source:           $LLMYARD_NODE_DIST_URL/latest-v${LLMYARD_NODE_MAJOR}.x/"
  printf "\n"

  SHOULD_INSTALL_NODE=0
  if [ "$AUTO_YES" -eq 1 ]; then
    SHOULD_INSTALL_NODE=1
    info "Auto-confirmed (--yes): installing user-local Node.js v${LLMYARD_NODE_MAJOR} LTS."
  elif ask_yes_no "Install user-local Node.js v${LLMYARD_NODE_MAJOR} LTS into $LLMYARD_NODE_DIR?" "N"; then
    SHOULD_INSTALL_NODE=1
  fi

  if [ "$SHOULD_INSTALL_NODE" -eq 0 ]; then
    err "Cannot continue without a compatible Node.js & npm."
    exit 1
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    info "[dry-run] Would download Node.js v${LLMYARD_NODE_MAJOR}.x (${OS}-${ARCH}) to $LLMYARD_NODE_DIR"
    record_new_bin_dir "$LLMYARD_NODE_DIR/bin"
  else
    if ! command -v tar >/dev/null 2>&1; then
      err "'tar' is required to extract Node.js. Please install tar and re-run."
      exit 1
    fi

    TMP_DIR="$(mktemp -d)"
    SHASUMS_FILE="$TMP_DIR/SHASUMS256.txt"
    SHASUMS_URL="$LLMYARD_NODE_DIST_URL/latest-v${LLMYARD_NODE_MAJOR}.x/SHASUMS256.txt"

    info "Fetching release index from $SHASUMS_URL..."
    fetch_to_file "$SHASUMS_URL" "$SHASUMS_FILE"

    TARBALL_LINE="$(grep -E "node-v[0-9]+\.[0-9]+\.[0-9]+-${OS}-${ARCH}\.tar\.gz$" "$SHASUMS_FILE" | head -n 1 || true)"
    if [ -z "$TARBALL_LINE" ]; then
      err "Could not find a Node.js v${LLMYARD_NODE_MAJOR}.x ${OS}-${ARCH} .tar.gz release in SHASUMS256.txt."
      exit 1
    fi

    EXPECTED_SHA="$(printf "%s" "$TARBALL_LINE" | awk '{print $1}')"
    TARBALL_NAME="$(printf "%s" "$TARBALL_LINE" | awk '{print $2}')"
    TARBALL_URL="$LLMYARD_NODE_DIST_URL/latest-v${LLMYARD_NODE_MAJOR}.x/$TARBALL_NAME"
    TARBALL_PATH="$TMP_DIR/$TARBALL_NAME"

    info "Downloading $TARBALL_NAME..."
    fetch_to_file "$TARBALL_URL" "$TARBALL_PATH"

    info "Verifying SHA-256 checksum..."
    verify_sha256 "$TARBALL_PATH" "$EXPECTED_SHA"
    ok "Checksum verified"

    info "Extracting into $LLMYARD_NODE_DIR..."
    rm -rf "$LLMYARD_NODE_DIR"
    mkdir -p "$LLMYARD_NODE_DIR"
    tar -xzf "$TARBALL_PATH" -C "$LLMYARD_NODE_DIR" --strip-components=1

    prepend_path_once "$LLMYARD_NODE_DIR/bin"
    record_new_bin_dir "$LLMYARD_NODE_DIR/bin"
    ACTIVE_NODE_BIN="$LLMYARD_NODE_DIR/bin/node"

    if ! check_node_bin "$ACTIVE_NODE_BIN" || ! command -v npm >/dev/null 2>&1; then
      err "Installed Node.js at $LLMYARD_NODE_DIR failed verification: ${NODE_CHECK_REASON:-npm missing}"
      exit 1
    fi

    ok "Node $NODE_DETECTED_VERSION installed at $ACTIVE_NODE_BIN"
  fi
fi

# ---------------------------------------------------------------------------
# [3/5] Install llmyard (and optionally llmtop) via npm
# ---------------------------------------------------------------------------
step "3/5" "Installing $LLMYARD_PACKAGE_SPEC via npm"

NPM_PREFIX_ARGS=()
if [ "$DRY_RUN" -eq 1 ] && ! command -v npm >/dev/null 2>&1; then
  info "[dry-run] Would run: npm install -g $LLMYARD_PACKAGE_SPEC (or --prefix $LLMYARD_NPM_PREFIX)"
else
  NPM_GLOBAL_PREFIX="$(npm prefix -g 2>/dev/null || true)"
  if is_npm_prefix_writable "$NPM_GLOBAL_PREFIX"; then
    info "Global npm prefix is writable: $NPM_GLOBAL_PREFIX"
  else
    warn "Global npm prefix ($NPM_GLOBAL_PREFIX) is not writable without sudo."
    USE_LOCAL_PREFIX=0
    if [ "$AUTO_YES" -eq 1 ]; then
      USE_LOCAL_PREFIX=1
      info "Auto-confirmed (--yes): using prefix $LLMYARD_NPM_PREFIX."
    elif ask_yes_no "Install into $LLMYARD_NPM_PREFIX instead of using sudo?" "Y"; then
      USE_LOCAL_PREFIX=1
    fi
    if [ "$USE_LOCAL_PREFIX" -eq 0 ]; then
      err "Aborted. You can run manually: sudo npm install -g $LLMYARD_PACKAGE_SPEC"
      exit 1
    fi
    NPM_PREFIX_ARGS=(--prefix "$LLMYARD_NPM_PREFIX")
    prepend_path_once "$LLMYARD_NPM_PREFIX/bin"
    record_new_bin_dir "$LLMYARD_NPM_PREFIX/bin"
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    info "[dry-run] Would run: npm install -g ${NPM_PREFIX_ARGS[*]+"${NPM_PREFIX_ARGS[*]} "}$LLMYARD_PACKAGE_SPEC"
  else
    npm install -g ${NPM_PREFIX_ARGS[@]+"${NPM_PREFIX_ARGS[@]}"} "$LLMYARD_PACKAGE_SPEC"
    ok "Installed $LLMYARD_PACKAGE_SPEC"
  fi

  if ! command -v llmtop >/dev/null 2>&1; then
    INSTALL_LLMTOP=0
    if [ "$WITH_LLMTOP" = "yes" ]; then
      INSTALL_LLMTOP=1
    elif [ "$WITH_LLMTOP" = "no" ]; then
      info "Skipped optional llmtop (--no-llmtop)."
    elif [ "$AUTO_YES" -eq 1 ]; then
      info "Skipped optional llmtop (--yes skips optional tools; pass --with-llmtop to install)."
    elif ask_yes_no "Install optional companion CLI 'llmtop' ($LLMYARD_LLMTOP_SPEC) for session tails?" "N"; then
      INSTALL_LLMTOP=1
    fi

    if [ "$INSTALL_LLMTOP" -eq 1 ]; then
      if [ "$DRY_RUN" -eq 1 ]; then
        info "[dry-run] Would run: npm install -g ${NPM_PREFIX_ARGS[*]+"${NPM_PREFIX_ARGS[*]} "}$LLMYARD_LLMTOP_SPEC"
      else
        if npm install -g ${NPM_PREFIX_ARGS[@]+"${NPM_PREFIX_ARGS[@]}"} "$LLMYARD_LLMTOP_SPEC"; then
          ok "Installed $LLMYARD_LLMTOP_SPEC"
        else
          warn "Failed to install $LLMYARD_LLMTOP_SPEC; continuing without it."
        fi
      fi
    fi
  else
    ok "llmtop already installed at $(command -v llmtop)"
  fi
fi

# ---------------------------------------------------------------------------
# [4/5] Initialize Yard & optional provider hooks / writable roots
# ---------------------------------------------------------------------------
step "4/5" "Initializing Yard & provider setup"

if [ "$RUN_INIT" -eq 1 ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    info "[dry-run] Would run: llmyard init $LLMYARD_YARD_HOME"
  else
    llmyard init "$LLMYARD_YARD_HOME" >/dev/null
    ok "Initialized Yard at $LLMYARD_YARD_HOME"
  fi
else
  info "Skipped llmyard init (--no-init)."
fi

YARD_STATE_DIR="$LLMYARD_YARD_HOME/state"
DETECTED_PROVIDERS=()
[ -d "$HOME/.claude" ] && DETECTED_PROVIDERS+=("claude")
[ -d "$HOME/.codex" ] && DETECTED_PROVIDERS+=("codex")
[ -d "$HOME/.gemini" ] && DETECTED_PROVIDERS+=("antigravity")

if [ "${#DETECTED_PROVIDERS[@]}" -eq 0 ]; then
  info "No ~/.claude, ~/.codex, or ~/.gemini directories found; skipping hook setup."
else
  CONFIGURE_HOOKS=0
  if [ "$WITH_HOOKS" = "yes" ]; then
    CONFIGURE_HOOKS=1
  elif [ "$WITH_HOOKS" = "no" ]; then
    info "Skipped provider hook/sandbox setup (--no-hooks)."
  elif [ "$AUTO_YES" -eq 1 ]; then
    info "Skipped optional provider hook setup (--yes skips optional steps; pass --with-hooks to enable)."
  elif ask_yes_no "Configure SessionStart hooks / writable roots for (${DETECTED_PROVIDERS[*]})?" "Y"; then
    CONFIGURE_HOOKS=1
  fi

  if [ "$CONFIGURE_HOOKS" -eq 1 ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
      info "[dry-run] Would configure hooks/writable roots for: ${DETECTED_PROVIDERS[*]}"
    else
      NODE_BIN_FOR_CFG="${ACTIVE_NODE_BIN:-$(command -v node)}"
      LLMYARD_CFG_STATE_DIR="$YARD_STATE_DIR" "$NODE_BIN_FOR_CFG" -e '
const fs = require("node:fs");
const path = require("node:path");
const home = process.env.HOME;
const stateDir = process.env.LLMYARD_CFG_STATE_DIR;

function writeAtomic(filePath, content, mode) {
  let target = filePath;
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      target = fs.realpathSync(filePath);
    }
  } catch {
    // New file or broken link: write at filePath directly.
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  const writeOpts = { encoding: "utf8", flag: "wx", ...(mode !== undefined ? { mode } : {}) };
  try {
    fs.writeFileSync(tmp, content, writeOpts);
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

// 1. Claude Code (~/.claude/settings.json)
const claudeDir = path.join(home, ".claude");
if (fs.existsSync(claudeDir)) {
  const settingsPath = path.join(claudeDir, "settings.json");
  let data = {};
  let mode = 0o644;
  if (fs.existsSync(settingsPath)) {
    data = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    mode = fs.statSync(settingsPath).mode & 0o7777;
  }
  data.permissions = data.permissions && typeof data.permissions === "object" ? data.permissions : {};
  const dirs = Array.isArray(data.permissions.additionalDirectories) ? [...data.permissions.additionalDirectories] : [];
  if (!dirs.includes(stateDir)) dirs.push(stateDir);
  data.permissions.additionalDirectories = dirs;

  data.hooks = data.hooks && typeof data.hooks === "object" ? data.hooks : {};
  const ss = Array.isArray(data.hooks.SessionStart) ? [...data.hooks.SessionStart] : [];
  const cmd = "llmyard resume --path \"${CLAUDE_PROJECT_DIR:-.}\" --brief";
  const hasResume = ss.some((e) => Array.isArray(e?.hooks) && e.hooks.some((h) => typeof h?.command === "string" && h.command.includes("llmyard resume")));
  if (!hasResume) {
    ss.push({ matcher: "startup|resume|compact", hooks: [{ type: "command", command: cmd, timeout: 10 }] });
  }
  data.hooks.SessionStart = ss;
  writeAtomic(settingsPath, JSON.stringify(data, null, 2) + "\n", mode);
  console.log("configured:claude");
}

// 2. Codex (~/.codex/config.toml)
const codexDir = path.join(home, ".codex");
if (fs.existsSync(codexDir)) {
  const tomlPath = path.join(codexDir, "config.toml");
  let raw = "";
  let mode = 0o600;
  if (fs.existsSync(tomlPath)) {
    raw = fs.readFileSync(tomlPath, "utf8");
    mode = fs.statSync(tomlPath).mode & 0o7777;
  }
  const escaped = JSON.stringify(stateDir);
  const hasInlineOrDotted =
    /^[ \t]*sandbox_workspace_write[ \t]*=[ \t]*\{/m.test(raw) ||
    /^[ \t]*sandbox_workspace_write\./m.test(raw) ||
    /^[ \t]*\[[ \t]*"sandbox_workspace_write"[ \t]*\]/m.test(raw);
  const headerRe = /^[ \t]*\[[ \t]*sandbox_workspace_write[ \t]*\][ \t]*(?:#.*)?$/m;
  if (hasInlineOrDotted) {
    console.warn(`skipped:codex:unsupported_shape — add writable_roots = [${escaped}] manually in ${tomlPath}`);
  } else if (!headerRe.test(raw)) {
    const prefix = raw.length === 0 || raw.endsWith("\n") ? raw : raw + "\n";
    raw = `${prefix}${raw.length ? "\n" : ""}[sandbox_workspace_write]\nwritable_roots = [${escaped}]\n`;
    writeAtomic(tomlPath, raw, mode);
    console.log("configured:codex");
  } else {
    const secStart = raw.search(headerRe);
    const afterHeader = raw.indexOf("\n", secStart);
    const bodyStart = afterHeader === -1 ? raw.length : afterHeader + 1;
    const nextSecRel = raw.slice(bodyStart).search(/^[ \t]*\[/m);
    const secEnd = nextSecRel === -1 ? raw.length : bodyStart + nextSecRel;
    const section = raw.slice(bodyStart, secEnd);
    let writeCodex = true;
    if (/^[ \t]*writable_roots[ \t]*=/m.test(section)) {
      const arrayRe = /^([ \t]*writable_roots[ \t]*=[ \t]*\[)([^\]]*)(\])/m;
      const match = section.match(arrayRe);
      if (!match || match[2].includes("#")) {
        console.warn(`skipped:codex:unrecognized_writable_roots — add ${escaped} manually in ${tomlPath}`);
        writeCodex = false;
      } else {
        const updatedSec = section.replace(arrayRe, (m, p1, inner, p3) => {
          if (inner.includes(escaped)) return m;
          const stripped = inner.replace(/[\s,]+$/g, "");
          if (!stripped.trim()) {
            return `${p1}${escaped}${p3}`;
          }
          if (inner.includes("\n")) {
            const hadTrailingComma = /,\s*$/.test(inner);
            const indentMatch = inner.match(/\n([ \t]+)\S/);
            const indent = indentMatch ? indentMatch[1] : "  ";
            return `${p1}${stripped},\n${indent}${escaped}${hadTrailingComma ? "," : ""}\n${p3}`;
          }
          return `${p1}${stripped}, ${escaped}${p3}`;
        });
        raw = raw.slice(0, bodyStart) + updatedSec + raw.slice(secEnd);
      }
    } else {
      const insert = `writable_roots = [${escaped}]\n`;
      raw = raw.slice(0, bodyStart) + insert + raw.slice(bodyStart);
    }
    if (writeCodex) {
      writeAtomic(tomlPath, raw, mode);
      console.log("configured:codex");
    }
  }
}

// 3. Antigravity (~/.gemini/config/hooks.json + hooks/llmyard-resume.mjs)
const geminiDir = path.join(home, ".gemini");
if (fs.existsSync(geminiDir)) {
  const cfgDir = path.join(geminiDir, "config");
  const hookScript = path.join(cfgDir, "hooks", "llmyard-resume.mjs");
  const scriptSrc = `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

try {
  let payload = {};
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (raw) payload = JSON.parse(raw);
  } catch {
    payload = {};
  }
  const targetDir =
    (typeof payload?.cwd === "string" && payload.cwd) ||
    (Array.isArray(payload?.workspacePaths) && typeof payload.workspacePaths[0] === "string" && payload.workspacePaths[0]) ||
    process.cwd();
  const out = execFileSync("llmyard", ["resume", "--path", targetDir, "--brief"], {
    encoding: "utf8",
    timeout: 8000,
    stdio: ["ignore", "pipe", "ignore"],
  }).trimEnd();
  if (out) {
    process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: out } }] }) + "\\n");
  } else {
    process.stdout.write("{}\\n");
  }
} catch {
  process.stdout.write("{}\\n");
}
`;
  writeAtomic(hookScript, scriptSrc, 0o755);

  const hooksJsonPath = path.join(cfgDir, "hooks.json");
  let hooksData = {};
  let mode = 0o644;
  if (fs.existsSync(hooksJsonPath)) {
    hooksData = JSON.parse(fs.readFileSync(hooksJsonPath, "utf8"));
    mode = fs.statSync(hooksJsonPath).mode & 0o7777;
  }
  hooksData.llmyard = {
    SessionStart: [
      {
        type: "command",
        command: `node ${JSON.stringify(hookScript)}`,
        timeout: 10,
      },
    ],
  };
  writeAtomic(hooksJsonPath, JSON.stringify(hooksData, null, 2) + "\n", mode);
  console.log("configured:antigravity");
}
'
      ok "Configured hooks / writable roots for: ${DETECTED_PROVIDERS[*]}"
    fi
  fi
fi

# ---------------------------------------------------------------------------
# [5/5] Verify installation & PATH
# ---------------------------------------------------------------------------
step "5/5" "Verifying installation & PATH"

if [ "$DRY_RUN" -eq 1 ]; then
  ok "[dry-run] Dry run complete. No files were modified."
  exit 0
fi

LLMYARD_BIN="$(command -v llmyard 2>/dev/null || true)"
if [ -z "$LLMYARD_BIN" ]; then
  err "'llmyard' command not found on PATH after installation."
  err "Current PATH: $PATH"
  exit 1
fi

LLMYARD_VER="$("$LLMYARD_BIN" --version 2>/dev/null || true)"
ok "llmyard ${LLMYARD_VER:-installed} at $LLMYARD_BIN"
if "$LLMYARD_BIN" doctor >/dev/null 2>&1; then
  ok "llmyard doctor check passed"
else
  warn "llmyard doctor reported issues; run 'llmyard doctor' for details"
fi

if [ "${#NEW_BIN_DIRS[@]}" -gt 0 ]; then
  PROFILE_FILE="$(detect_shell_profile)"
  EXPORT_DIRS="$(IFS=:; printf "%s" "${NEW_BIN_DIRS[*]}")"
  EXPORT_LINE="export PATH=\"$EXPORT_DIRS:\$PATH\""

  ALREADY_IN_PROFILE=0
  if [ -f "$PROFILE_FILE" ]; then
    ALL_PRESENT=1
    for d in "${NEW_BIN_DIRS[@]}"; do
      if ! grep -Fq "$d" "$PROFILE_FILE"; then
        ALL_PRESENT=0
        break
      fi
    done
    ALREADY_IN_PROFILE="$ALL_PRESENT"
  fi

  if [ "$ALREADY_IN_PROFILE" -eq 0 ]; then
    UPDATE_PROFILE=0
    if [ "$AUTO_YES" -eq 1 ]; then
      UPDATE_PROFILE=1
      info "Auto-confirmed (--yes): adding PATH entry to $PROFILE_FILE."
    elif ask_yes_no "Add '$EXPORT_LINE' to $PROFILE_FILE?" "Y"; then
      UPDATE_PROFILE=1
    fi

    if [ "$UPDATE_PROFILE" -eq 1 ]; then
      mkdir -p "$(dirname "$PROFILE_FILE")"
      printf "\n# Added by llmyard installer\n%s\n" "$EXPORT_LINE" >> "$PROFILE_FILE"
      ok "Updated $PROFILE_FILE"
    else
      info "Skipped updating $PROFILE_FILE. Add manually: $EXPORT_LINE"
    fi
  fi
fi

printf "\n%sDone!%s Next steps:\n" "$C_GREEN" "$C_RESET"
printf "    llmyard attach /path/to/repo    # Attach a repository\n"
printf "    llmyard doctor                  # Check Yard & host tools\n"
