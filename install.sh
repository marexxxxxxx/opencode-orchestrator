#!/usr/bin/env bash
# Install opencode-orchestrator into the local OpenCode V2 configuration.
#
#   ./install.sh            register this directory in <config>/opencode.json
#   ./install.sh --copy     copy the package to <config>/plugins/opencode-orchestrator and register that copy
#
# Re-run after moving the source directory (default mode) or after updating files (--copy mode).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="reference"

usage() {
  cat <<'EOF'
Usage: ./install.sh [--copy]

  (default)   Register this directory in <config>/opencode.json so OpenCode loads
              the plugin's server and TUI parts from here. Keep this directory in place.
  --copy      Copy the plugin into <config>/plugins/opencode-orchestrator and register
              that copy. Use this on machines where the source checkout will be removed.

Environment:
  XDG_CONFIG_HOME   OpenCode config root (default: ~/.config)
  OPENCODE_CONFIG_DIR  Override the OpenCode config directory directly

After installing:
  opencode service restart      # reload the background server (server part)
  restart your terminal/TUI     # load the TUI part
Then run /orchestrator in OpenCode.
EOF
}

case "${1:-}" in
  "") ;;
  --copy) MODE="copy" ;;
  -h|--help) usage; exit 0 ;;
  *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
esac

if ! command -v opencode >/dev/null 2>&1; then
  echo "Warning: 'opencode' is not on PATH. Install OpenCode V2 first, then restart your shell." >&2
fi

if [ -n "${OPENCODE_CONFIG_DIR:-}" ]; then
  CONFIG_DIR="${OPENCODE_CONFIG_DIR/#\~/$HOME}"
else
  CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
fi
CONFIG_FILE="$CONFIG_DIR/opencode.json"
COPY_DIR="$CONFIG_DIR/plugins/opencode-orchestrator"

if [ "$MODE" = "copy" ]; then
  echo "Copying plugin to $COPY_DIR ..."
  rm -rf "$COPY_DIR"
  mkdir -p "$COPY_DIR"
  cp -R "$SCRIPT_DIR/package.json" "$SCRIPT_DIR/src" "$SCRIPT_DIR/README.md" "$SCRIPT_DIR/LICENSE" "$SCRIPT_DIR/install.sh" "$SCRIPT_DIR/uninstall.sh" "$COPY_DIR/"
  TARGET="$COPY_DIR"
else
  TARGET="$SCRIPT_DIR"
fi

PYTHON="$(command -v python3 || command -v python || true)"
if [ -z "$PYTHON" ]; then
  echo "Error: python3 is required to edit $CONFIG_FILE safely." >&2
  echo "Add this entry to \"plugins\" in $CONFIG_FILE manually: \"$TARGET\"" >&2
  exit 1
fi

"$PYTHON" - "$CONFIG_FILE" "$TARGET" <<'PY'
import json, os, shutil, sys, tempfile, time

config_file, target = sys.argv[1], sys.argv[2]
os.makedirs(os.path.dirname(config_file), exist_ok=True)

data = {}
if os.path.exists(config_file):
    with open(config_file, "r", encoding="utf-8") as fh:
        raw = fh.read()
    if raw.strip():
        try:
            data = json.loads(raw)
        except json.JSONDecodeError as error:
            sys.stderr.write(f"Error: {config_file} is not valid JSON ({error}).\n")
            sys.stderr.write("If it contains comments (JSONC), add this to \"plugins\" manually:\n")
            sys.stderr.write(f'  "{target}"\n')
            sys.exit(1)
    if not isinstance(data, dict):
        sys.stderr.write(f"Error: {config_file} must contain a JSON object.\n")
        sys.exit(1)
else:
    data = {"$schema": "https://opencode.ai/config.json"}

plugins = data.get("plugins")
if plugins is None:
    plugins = []
elif not isinstance(plugins, list):
    sys.stderr.write(f"Error: \"plugins\" in {config_file} is not an array; fix it manually.\n")
    sys.exit(1)

def entry_path(entry):
    if isinstance(entry, str):
        return entry
    if isinstance(entry, dict) and isinstance(entry.get("package"), str):
        return entry["package"]
    return None

def same(a, b):
    return os.path.normpath(os.path.expanduser(a)).rstrip("/") == os.path.normpath(os.path.expanduser(b)).rstrip("/")

already = any(same(entry_path(e), target) for e in plugins if entry_path(e) is not None)
if already:
    print(f"Already registered in {config_file}: {target}")
    sys.exit(0)

plugins = [e for e in plugins if not (entry_path(e) in ("opencode-orchestrator", "opencode-orchestrator-tui", "./opencode-orchestrator", "plugins/opencode-orchestrator"))]
plugins.append(target)
data["plugins"] = plugins

if os.path.exists(config_file):
    backup = f"{config_file}.bak.{time.strftime('%Y%m%d-%H%M%S')}"
    shutil.copy2(config_file, backup)
    print(f"Backup written to {backup}")

directory = os.path.dirname(os.path.abspath(config_file))
fd, tmp = tempfile.mkstemp(prefix=".opencode.json.", dir=directory)
try:
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    os.replace(tmp, config_file)
finally:
    if os.path.exists(tmp):
        os.unlink(tmp)
print(f"Registered plugin directory in {config_file}:")
print(f"  {target}")
PY

echo
echo "Installed. Next steps:"
echo "  1. Restart OpenCode:  opencode service restart"
echo "  2. Restart the OpenCode TUI (or desktop app) so the TUI part loads."
echo "  3. In OpenCode run:   /orchestrator    (or ctrl+p -> Orchestrator)"
if [ "$MODE" = "copy" ]; then
  echo
  echo "The plugin was copied to $TARGET."
  echo "Re-run ./install.sh --copy after updating this checkout; ./uninstall.sh removes the copy and its config entry."
fi
