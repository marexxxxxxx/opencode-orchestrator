#!/usr/bin/env bash
# Remove opencode-orchestrator from the local OpenCode V2 configuration.
#
#   ./uninstall.sh           remove the config entry and a copied plugin directory
#   ./uninstall.sh --purge   also delete <config>/orchestrator (state and exported bundles)
#
# Installed skills under <config>/skills are native OpenCode skills and are kept.
# An npm-installed package (opencode plugin add) should be removed with:
#   opencode plugin remove opencode-orchestrator-tui
set -euo pipefail

PURGE=0
case "${1:-}" in
  "") ;;
  --purge) PURGE=1 ;;
  -h|--help)
    sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
    exit 0 ;;
  *) echo "Unknown option: $1" >&2; exit 2 ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -n "${OPENCODE_CONFIG_DIR:-}" ]; then
  CONFIG_DIR="${OPENCODE_CONFIG_DIR/#\~/$HOME}"
else
  CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
fi
CONFIG_FILE="$CONFIG_DIR/opencode.json"
COPY_DIR="$CONFIG_DIR/plugins/opencode-orchestrator"

PYTHON="$(command -v python3 || command -v python || true)"
if [ -z "$PYTHON" ]; then
  echo "Error: python3 is required to edit $CONFIG_FILE safely." >&2
  echo "Remove the opencode-orchestrator entry from \"plugins\" in $CONFIG_FILE manually." >&2
  exit 1
fi

"$PYTHON" - "$CONFIG_FILE" "$SCRIPT_DIR" "$COPY_DIR" <<'PY'
import json, os, shutil, sys, tempfile, time

config_file, script_dir, copy_dir = sys.argv[1], sys.argv[2], sys.argv[3]

def entry_path(entry):
    if isinstance(entry, str):
        return entry
    if isinstance(entry, dict) and isinstance(entry.get("package"), str):
        return entry["package"]
    return None

def is_ours(entry):
    path = entry_path(entry)
    if path is None:
        return False
    if path in ("opencode-orchestrator", "opencode-orchestrator-tui", "./opencode-orchestrator", "plugins/opencode-orchestrator"):
        return True
    normalized = os.path.normpath(os.path.expanduser(path)).rstrip("/")
    candidates = {os.path.normpath(script_dir).rstrip("/"), os.path.normpath(copy_dir).rstrip("/")}
    if normalized in candidates:
        return True
    return os.path.basename(normalized) == "opencode-orchestrator"

if not os.path.exists(config_file):
    print(f"No config file at {config_file}; nothing to unregister.")
    sys.exit(0)

with open(config_file, "r", encoding="utf-8") as fh:
    raw = fh.read()
try:
    data = json.loads(raw) if raw.strip() else {}
except json.JSONDecodeError as error:
    sys.stderr.write(f"Error: {config_file} is not valid JSON ({error}).\n")
    sys.stderr.write("Remove the opencode-orchestrator entry from \"plugins\" manually.\n")
    sys.exit(1)
if not isinstance(data, dict):
    sys.stderr.write(f"Error: {config_file} must contain a JSON object.\n")
    sys.exit(1)

plugins = data.get("plugins")
if isinstance(plugins, list):
    kept = [entry for entry in plugins if not is_ours(entry)]
    if len(kept) != len(plugins):
        backup = f"{config_file}.bak.{time.strftime('%Y%m%d-%H%M%S')}"
        shutil.copy2(config_file, backup)
        data["plugins"] = kept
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
        print(f"Removed opencode-orchestrator entry from {config_file} (backup: {backup})")
    else:
        print(f"No opencode-orchestrator entry found in \"plugins\" in {config_file}.")
else:
    print(f"No \"plugins\" array in {config_file}; nothing to unregister.")
PY

if [ -d "$COPY_DIR" ]; then
  rm -rf "$COPY_DIR"
  echo "Removed copied plugin directory $COPY_DIR"
fi

if [ "$PURGE" = "1" ]; then
  if [ -d "$CONFIG_DIR/orchestrator" ]; then
    rm -rf "$CONFIG_DIR/orchestrator"
    echo "Removed orchestrator state and shares: $CONFIG_DIR/orchestrator"
  fi
  echo "Kept native OpenCode skills under $CONFIG_DIR/skills (delete the ones you no longer need manually)."
fi

echo
echo "Uninstalled from the config. Restart OpenCode to unload the plugin:"
echo "  opencode service restart   # then restart the OpenCode TUI"
echo "If the package was installed with 'opencode plugin add', also run:"
echo "  opencode plugin remove opencode-orchestrator-tui"
