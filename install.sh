#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${OPENAI_DOT_REPO:-https://github.com/HanryYu/terminal-openai-dot.git}"
INSTALL_DIR="${OPENAI_DOT_DIR:-$HOME/.local/share/terminal-openai-dot}"
BIN_DIR="${OPENAI_DOT_BIN:-$HOME/.local/bin}"

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: '$1' is required but not installed." >&2
    exit 1
  fi
}

need_cmd node
need_cmd npm

NODE_MAJOR=$(node -p "Number(process.versions.node.split('.')[0])")
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Error: Node.js >= 22 is required (found $(node -v))." >&2
  exit 1
fi

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
fi

LOCAL_MODE=0
if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/package.json" ] && [ -f "$SCRIPT_DIR/dot" ]; then
  TARGET_DIR="$SCRIPT_DIR"
  LOCAL_MODE=1
  echo "Installing openai-dot from local directory: $TARGET_DIR"
else
  need_cmd git
  TARGET_DIR="$INSTALL_DIR"
  mkdir -p "$(dirname -- "$TARGET_DIR")"
  if [ -d "$TARGET_DIR/.git" ]; then
    echo "Updating terminal-openai-dot in $TARGET_DIR..."
    git -C "$TARGET_DIR" pull --ff-only
  else
    echo "Cloning terminal-openai-dot into $TARGET_DIR..."
    git clone --depth 1 "$REPO_URL" "$TARGET_DIR"
  fi
fi

if [ "$LOCAL_MODE" -eq 1 ]; then
  if [ ! -f "$TARGET_DIR/node_modules/tsx/dist/esm/api/index.mjs" ]; then
    echo "Installing dependencies..."
    npm --prefix "$TARGET_DIR" install --no-audit --no-fund
  fi
else
  echo "Installing dependencies..."
  npm --prefix "$TARGET_DIR" install --omit=dev --no-audit --no-fund
fi

chmod +x "$TARGET_DIR/dot"
mkdir -p "$BIN_DIR"
ln -sf "$TARGET_DIR/dot" "$BIN_DIR/openai-dot"

echo "Installed: $BIN_DIR/openai-dot -> $TARGET_DIR/dot"
if [ "${OPENAI_DOT_SKIP_REX_CONFIG:-0}" != "1" ]; then
  "$BIN_DIR/openai-dot" --setup-rex-resume --if-rex || echo "Warning: Could not configure Rex resume rule automatically. Run 'openai-dot --setup-rex-resume' later." >&2
fi
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    echo "Add $BIN_DIR to your PATH:"
    echo "  export PATH=\"$BIN_DIR:\$PATH\""
    ;;
esac
echo "Run 'openai-dot' to start."
