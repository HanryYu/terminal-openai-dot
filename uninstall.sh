#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="${OPENAI_DOT_DIR:-$HOME/.local/share/terminal-openai-dot}"
BIN_DIR="${OPENAI_DOT_BIN:-$HOME/.local/bin}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/terminal-openai-dot"
BIN_PATH="$BIN_DIR/openai-dot"

remove_rex_rule_fallback() {
  local config_path
  if [ -n "${REX_CONFIG:-}" ]; then
    config_path="$REX_CONFIG"
  elif [ -n "${XDG_CONFIG_HOME:-}" ]; then
    config_path="$XDG_CONFIG_HOME/rex/init.lua"
  else
    config_path="$HOME/.config/rex/init.lua"
  fi
  [ -f "$config_path" ] || return 0
  grep -qF -- "-- BEGIN openai-dot resume (managed)" "$config_path" || return 0

  local backup tmp
  backup="$(mktemp)"
  tmp="$(mktemp)"
  cp -p "$config_path" "$backup"

  awk '
    BEGIN { skip = 0 }
    /^-- BEGIN openai-dot resume \(managed\)$/ { skip = 1; next }
    /^-- END openai-dot resume \(managed\)$/ { skip = 0; next }
    !skip { print }
  ' "$config_path" > "$tmp"

  # Trim trailing extra blank lines cleanly.
  awk '
    { lines[NR] = $0 }
    END {
      last = NR
      while (last > 0 && lines[last] == "") last--
      for (i = 1; i <= last; i++) print lines[i]
    }
  ' "$tmp" > "$config_path"
  rm -f "$tmp"

  if command -v rex >/dev/null 2>&1; then
    if ! REX_CONFIG="$config_path" rex config check >/dev/null 2>&1; then
      cp -p "$backup" "$config_path"
      rm -f "$backup"
      echo "Warning: Rex config check failed; rolled back $config_path" >&2
      return 1
    fi
    REX_CONFIG="$config_path" rex config reload >/dev/null 2>&1 || true
    echo "Removed Rex resume rule from $config_path (Rex config reloaded)"
  else
    echo "Removed Rex resume rule from $config_path"
  fi
  rm -f "$backup"
}

if [ "${OPENAI_DOT_SKIP_REX_CONFIG:-0}" != "1" ]; then
  if [ -x "$BIN_PATH" ]; then
    "$BIN_PATH" --remove-rex-resume || remove_rex_rule_fallback || true
  else
    remove_rex_rule_fallback || true
  fi
fi

LINK_TARGET=""
if [ -L "$BIN_PATH" ]; then
  LINK_TARGET="$(readlink "$BIN_PATH" || true)"
  rm -f "$BIN_PATH"
  echo "Removed: $BIN_PATH"
elif [ -f "$BIN_PATH" ]; then
  rm -f "$BIN_PATH"
  echo "Removed: $BIN_PATH"
else
  echo "Not found: $BIN_PATH"
fi

if [ -d "$INSTALL_DIR" ] && [ -f "$INSTALL_DIR/package.json" ] && [ -f "$INSTALL_DIR/dot" ]; then
  rm -rf "$INSTALL_DIR"
  echo "Removed: $INSTALL_DIR"
elif [ -n "$LINK_TARGET" ] && [ "$LINK_TARGET" != "$INSTALL_DIR/dot" ]; then
  echo "Kept local checkout: $(dirname -- "$LINK_TARGET")"
fi

if [ -d "$STATE_DIR" ]; then
  rm -rf "$STATE_DIR"
  echo "Removed state: $STATE_DIR"
fi

echo "openai-dot uninstalled."
