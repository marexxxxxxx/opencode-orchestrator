<div align="center">

# ◆ OpenCode Orchestrator

**Build, clean up, organize and share OpenCode agents — from one terminal UI.**

[![CI](https://github.com/marexxxxxxx/opencode-orchestrator/actions/workflows/ci.yml/badge.svg)](https://github.com/marexxxxxxx/opencode-orchestrator/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![OpenCode V2](https://img.shields.io/badge/OpenCode-V2-4f46e5)

A terminal-UI plugin for **OpenCode V2** that turns OpenCode into an agent workspace: create and manage agents with editable system prompts, install skills, custom HTTP tools, MCP servers and plugins from URLs, attach/detach building blocks, group them into reusable libraries, update them, clean up pre-existing setup, and share complete agents.

Built for OpenCode's V2 plugin system (server part + TUI part in one package). Tested with `opencode` 2.6.6.

[![Demo: first-run cleanup wizard, delete confirmation and Existing tab](https://raw.githubusercontent.com/marexxxxxxx/opencode-orchestrator/main/assets/demo.gif)](https://github.com/marexxxxxxx/opencode-orchestrator/blob/main/assets/demo-1440p.mp4)

<sub>Real TUI recording: first-run cleanup wizard → keep / delete with confirmation → save → Existing inventory.<br>GIF 1876×1140 · MP4 2560×1440, H.264</sub>

[▶ Watch the 1440p MP4](https://github.com/marexxxxxxx/opencode-orchestrator/blob/main/assets/demo-1440p.mp4)

</div>

## Contents

- [Features](#features)
- [Demo and screenshots](#demo-and-screenshots)
- [Requirements](#requirements)
- [Install](#install)
- [Claude Code](#claude-code)
- [Using the TUI](#using-the-tui)
- [First-run cleanup](#first-run-cleanup)
- [Existing on system](#existing-on-system)
- [Installing building blocks from URLs](#installing-building-blocks-from-urls)
- [Attach, detach and permissions](#attach-detach-and-permissions)
- [Libraries](#libraries)
- [Updating](#updating)
- [Sharing and importing agents](#sharing-and-importing-agents)
- [Where data lives](#where-data-lives)
- [Development](#development)
- [Limitations and notes](#limitations-and-notes)
- [License](#license)

## Features

| Area | What you get |
| --- | --- |
| **Agents** | Create, edit (name, description, mode, model), edit the multi-line system prompt, delete. Agents become available in OpenCode immediately. |
| **First-run cleanup** | On a fresh install a cleanup screen opens automatically: go through the discovered items one by one, delete or keep each, with **Save**, **Keep all** and **Delete all** buttons. Progress is stored in `<config>/orchestrator/setup.json`; Save resumes on the next start. |
| **Existing on system** | Tab `9` scans pre-existing/legacy agents, skills, MCP servers, plugins and tool settings in **OpenCode only** config files and folders. Shows each agent's system prompt and the tools, skills and MCP servers attached to it via permissions; deletes them from the system with config backups. Claude Code plugins/skills and other-agent compatibility folders are ignored. |
| **Install from URL** | Paste one URL and Orchestrator auto-detects what it is: `SKILL.md`, skill catalog `index.json`, custom HTTP tool manifest, remote MCP endpoint, npm/GitHub plugin, or an agent share bundle. |
| **Building blocks** | Every installed skill, tool, MCP server and plugin is listed as a reusable building block with details, source, usage and actions. |
| **Attach / detach** | Attach any block to an agent with `t`, detach with `x`, all through the UI. |
| **Libraries** | Group blocks into named libraries; attach or detach a whole library to an agent with one action. Editing a library applies live to every agent that has it attached. |
| **Updates** | `u` re-downloads a skill/tool/MCP block from its source and replaces it in place; plugin blocks run `opencode plugin update`. |
| **Sharing** | Share an agent as a bundle file (`.ocorch.json`), a compact share code (`ocorch:v1:…`, also saved as `.ocorch.txt`), or a hosted URL. Import accepts all three. |
| **Easy install** | `./install.sh` registers the plugin in the local OpenCode config; `uninstall.sh` removes it. |

## Demo and screenshots

The high-resolution GIF at the top shows the full flow from a real OpenCode V2 session: the automatically opened cleanup wizard, a kept item, an agent's system prompt and attached skills/MCP/tools, a delete confirmation, and the saved state in the Existing tab. Click the GIF to open the **1440p MP4** (`assets/demo-1440p.mp4`, 2560×1440, H.264, ~22 s).

| First-run cleanup wizard | Existing on system |
| --- | --- |
| ![Cleanup wizard showing release-bot prompt, attached skills and MCP servers, and the Delete / Keep / Save / Keep all / Delete all buttons](https://raw.githubusercontent.com/marexxxxxxx/opencode-orchestrator/main/assets/screenshot-cleanup.png) | ![Existing tab listing discovered OpenCode agents, skills, MCP servers, plugins and tools with the selected agent's details](https://raw.githubusercontent.com/marexxxxxxx/opencode-orchestrator/main/assets/screenshot-existing.png) |

## Requirements

- **OpenCode V2** (`opencode` on `PATH`, background service or standalone server). The plugin uses the V2 plugin API (`@opencode/plugin`, `@opencode/plugin/tui`, `@opentui/solid` peer modules provided by the host). OpenCode V1 is not supported.
- A terminal with 256-color/truecolor support for the TUI.
- `python3` for the install/uninstall scripts.
- Optional clipboard tools for the share-code copy action: `pbcopy` on macOS, `wl-copy`/`xclip`/`xsel` on Linux, `clip` on Windows. Without them the code is still saved to a file.

## Install

### Quick start (local checkout)

```sh
git clone https://github.com/marexxxxxxx/opencode-orchestrator.git
cd opencode-orchestrator
./install.sh            # registers this directory in ~/.config/opencode/opencode.json (plugins array)
opencode service restart
```

Then restart your terminal's OpenCode TUI (or the OpenCode app) so the TUI part loads. Open Orchestrator with:

- `/orchestrator` in the prompt (alias `/orch`), or
- `ctrl+p` → **Orchestrator**.

On a fresh install the **first-run cleanup screen** opens automatically when the TUI starts on its home screen. If you are already inside a session, open it from the Existing tab (`9`, then `w`).

`install.sh` backs up `opencode.json` before editing it, preserves existing `plugins` entries (including V1 `plugin` entries such as hindsight), and writes the config atomically. Set `XDG_CONFIG_HOME` or `OPENCODE_CONFIG_DIR` to target another config root.

On a machine where the source checkout will be removed, install a copy instead:

```sh
./install.sh --copy     # copies the plugin to <config>/plugins/opencode-orchestrator
```

### Manual install

Add the package directory (or a published package name) to the `plugins` array in `~/.config/opencode/opencode.json`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-orchestrator"]
}
```

Or, once published: `"plugins": ["opencode-orchestrator-tui"]`.

One entry loads both parts: OpenCode loads the server part (`.`) and the TUI loads the `./tui` part of the plugins its server loads. Restart the server and TUI afterwards.

### From npm

Published as **`opencode-orchestrator-tui`**:

```sh
opencode plugin add opencode-orchestrator-tui
opencode service restart
```

Restart the OpenCode TUI afterwards. Open Orchestrator with `/orchestrator` (alias `/orch`).

> [!NOTE]
> If npm reports that the package does not exist yet, the first npm release has not been published by the maintainer yet — use the local checkout install above in the meantime. Maintainer release steps are in [PUBLISHING.md](PUBLISHING.md).

The package is prepared as an npm package (`package.json` exports `.` and `./tui`, `files` lists `src`, scripts and docs).

### Uninstall

```sh
./uninstall.sh          # removes the config entry and a copied plugin directory
./uninstall.sh --purge  # also removes <config>/orchestrator (state, shares, setup progress)
```

Installed skills under `<config>/skills/` are native OpenCode skills and are intentionally kept. If you installed from npm, also run `opencode plugin remove opencode-orchestrator-tui`. Restart OpenCode afterwards.

## Claude Code

The same Orchestrator for **Claude Code**, as a plugin in [`claude-code/`](claude-code). It keeps its own data, so OpenCode and Claude Code never change each other's setup. Needs Node.js 20+ on `PATH`; developed with Claude Code 2.1.355.

```text
/plugin install orchestrator --marketplace marexxxxxxx/opencode-orchestrator
```

From a checkout: `claude --plugin-dir ./claude-code`. Open it with `/orchestrator` (alias `/orch`). Keys are shown on the buttons; `1`–`7` switch tabs, the arrows walk the list, `Esc` returns to the prompt.

| | OpenCode | Claude Code |
| --- | --- | --- |
| Agents | Registered in OpenCode | Files in `~/.claude/agents/`, loaded within seconds. Also `claude --agent <id>` |
| Attached skills | `skill` permission | Preloaded through `skills:`; the agent has no access to other skills |
| Attached tools and MCP | Permission rules | The agent's `tools:` list |
| MCP servers | Remote | Remote, through `claude mcp` (user scope). New ones connect in the next session |
| Plugins | npm or GitHub package | From a plugin marketplace: a GitHub repository or `plugin@marketplace` |
| Deleting existing items | Deleted, configs backed up | Files and MCP entries move to `~/.claude/orchestrator/trash/` |
| Not removable | Orchestrator itself | Also built-in, organization and claude.ai plugins and skills |
| Data | `<config>/orchestrator/` | `~/.claude/orchestrator/` |

**What the tabs list:** building blocks installed through Orchestrator first, then everything else Claude Code can use: skills, agents and commands from your folders, the project, plugins and claude.ai, all plugins, the session's built-in tools, and every configured or connected MCP server with its tools. The tag says where an item comes from. Skills, commands, MCP servers and tools can be attached right there or from an agent's **Attach** list. They are then tagged `linked`: **Unlink** detaches them and never deletes anything, and shared bundles leave them out. A linked project skill works only in its project. Skills with `disable-model-invocation` cannot be attached, and a plugin is attached through its skills and MCP servers.

**Moving agents between the two:** share codes, bundle files and URLs work in both directions, and **Copy from OpenCode** on the Agents tab takes an agent straight from this machine. Skills, HTTP tools and MCP servers come along; plugins do not. `anthropic/<model>` and `<model>` are translated; a model the other side lacks becomes "inherited". Bundles made in Claude Code leave out MCP header values.

**Limits:** agent files made by Orchestrator are overwritten on the next change, so edit them in the pane. `primary`/`subagent` has no counterpart in Claude Code. HTTP tools are visible to the main session as well as to the agents that have them attached.

## Using the TUI

Top bar shows global counts. Tabs are switched with `1`–`9` or `←`/`→`.

| Key | Tab | Action |
| --- | --- | --- |
| `1` | Agents | List of agents with mode, block count and libraries, then the other agents on this system |
| `2` | Skills | Skill blocks, then the other skills on this system |
| `3` | Tools | Custom HTTP tool blocks, then the tool files and tool settings on this system |
| `4` | MCP | Registered remote MCP servers, then the other configured ones |
| `5` | Plugins | Plugin blocks with allowed tool names, then the other installed plugins |
| `6` | Libraries | Block collections |
| `7` | Install | Paste a URL to install a building block |
| `8` | Import | Paste a share code, bundle URL or file path |
| `9` | Existing | Pre-existing/legacy OpenCode agents, skills, MCP servers, plugins and tools |

Rows tagged `existing` were not installed through Orchestrator. You can view and delete them, and attach them to agents or libraries. An attached one is tagged `linked`: Orchestrator only grants it to agents, so `d` unlinks it and never deletes its files, and shared bundles leave it out. Tool settings and skill catalog URLs cannot be attached.

Global keys: `↑`/`↓` select, `Enter` open the action menu, `PageUp`/`PageDown` scroll the details pane, `h` help, `Esc` go back / close dialogs, `s` share the selected agent on the Agents tab.

| Context | Keys |
| --- | --- |
| Agents | `a` new agent · `p` edit system prompt · `e` edit details · `t` attach block or library · `x` detach · `s` share · `d` delete |
| Skills / Tools / MCP / Plugins | `a` install from URL · `t` attach to agent · `l` add to library · `u` update from source · `e` edit details (tool description, MCP endpoint & headers, plugin tool names) · `d` remove |
| Libraries | `a` new library · `e` edit · `m` manage blocks · `t` attach whole library · `x` detach library · `d` delete |
| Install | `a` or `i` paste URL |
| Import | `a` paste share code / URL / path · `i` install a building block instead |
| Existing | `d` delete from system · `Enter` action menu (view system prompt, delete, rescan, open cleanup wizard) · `r` rescan · `w` open cleanup wizard |
| Cleanup wizard | `d` delete current item (confirmed) · `k`/`Enter` keep current item · `PageUp`/`PageDown` scroll · `s` save & exit (resumes next start) · `a` keep all · `x` delete all · `Esc` save & exit |

The system prompt editor is multi-line: `Enter` or `Ctrl+S` saves, `Ctrl+J` (or `Alt+Enter`) inserts a new line, `Esc` cancels.

### Creating an agent

1. Tab `1` (Agents), press `a`.
2. Enter a display name, then an agent id (lowercase letters, digits, `_` and `-`, 2–48 chars, starting with a letter; suggested from the name).
3. Optionally set description, mode (`primary`/`subagent`/`all`), model (`provider/model-id`) via `e`, and the system prompt via `p`.
4. Press `t` to attach installed blocks or whole libraries.

Agents created here are registered in OpenCode through the server plugin's agent transform and appear in the agent picker (`/agent <id>`, `@`-mentions, `opencode debug agents`).

## First-run cleanup

On a fresh install — or whenever `<config>/orchestrator/setup.json` is missing or not marked completed — the cleanup screen opens automatically when OpenCode starts on its home screen (it never interrupts an open session). It uses the same OpenCode-only scan as the Existing tab and walks you through the discovered items (except the Orchestrator plugin itself) **one at a time**:

- The center pane shows the full item details (agent system prompt and attached tools/skills/MCP, skill path, MCP endpoint, plugin registration, tool source), scrollable with `PageUp`/`PageDown`.
- **Buttons and keys:** **Delete** (`d`, per-item confirmation dialog listing exactly what is removed), **Keep** (`k` or `Enter`), **Save** (`s`), **Keep all** (`a`) and **Delete all** (`x`).
- **Delete** removes the current item from the system and advances to the next undecided item. **Keep** records the item as kept and advances. When no undecided item remains, setup completes automatically.
- **Save** stores progress in `<config>/orchestrator/setup.json` and closes the wizard into the Existing tab. With undecided items left it resumes automatically on the next OpenCode start (or reopen it any time from Existing with `w`). `Esc` behaves like Save.
- **Keep all** marks every remaining undecided item as kept and finishes setup.
- **Delete all** asks for confirmation (it also includes items marked kept earlier), deletes every discovered item except the Orchestrator plugin itself, shows a warning if any item failed, and completes setup.
- The header shows live counters: undecided · kept · deleted. Progress survives restarts; reopening via `w` resets the review of all still-present items.

> [!TIP]
> Delete `<config>/orchestrator/setup.json` to make the cleanup screen appear again automatically on the next start, or press `w` in the Existing tab.

## Existing on system

Tab `9` (**Existing**) scans everything OpenCode already loads on this machine, independent of what was created in Orchestrator. It answers three questions: which old agents exist (with their system prompts), which tools/skills/MCP servers are attached to them, and how to delete them from the system.

> [!IMPORTANT]
> **OpenCode-only scope:** Claude Code plugins/skills and other agent compatibility locations (`~/.claude/skills`, `~/.claude/plugins`, `~/.agents/skills`, project `.claude/skills`, `.agents/skills`, and `skills` config entries under `.claude/` or `.agents/`) are never scanned, never counted in the wizard, and never deleted by individual Delete, Delete all or this tab. Only OpenCode's own config and folders are included.

### Sources scanned

| Area | Where Orchestrator looks |
| --- | --- |
| Config files | System config dirs (`/Library/Application Support/opencode` on macOS, `/etc/opencode` on Linux), `<config>/opencode.json(c)` and project `opencode.json(c)` / `.opencode/opencode.json(c)` walking up from the current directory. JSONC comments and trailing commas are supported. |
| Agents | Markdown files under `agents/`, legacy `agent/`, `modes/`, `mode/` (global and project `.opencode`). YAML frontmatter `permissions` (V2) as well as legacy `permission` and `tools` maps are read; the Markdown body is the system prompt. Also config entries under `agents` (V2) and legacy `agent`, `mode`, `modes` maps (including `prompt`, `model` + `variant`, `disable`, `maxSteps`). Markdown and config definitions with the same id are merged into one agent with multiple sources. |
| Skills | `<config>/skills`, legacy `<config>/skill`, project `.opencode/skills` and `.opencode/skill`, plus entries of the OpenCode `skills` config array (`"./team-skills"`, absolute/`~/` paths and HTTP catalog URLs; legacy `{ paths, urls }` shape too). Entries pointing into `.claude/` or `.agents/` are ignored. Directory skills (`SKILL.md`, including symlinked skill folders) and flat root `*.md` skills are both detected, including `opencode/autoinvoke` / `disable-model-invocation`. |
| MCP servers | `mcp.servers` (V2) and the flat `mcp` map (V1) in all scanned config files, remote and local, including `disabled`/`enabled` state and header names. |
| Plugins | `plugins` arrays (V2, strings and `{ package, options }`), legacy `plugin` arrays (including `[spec, options]` tuples), TUI plugin lists in `cli.json` (`plugins`) and `tui.json(c)` (`plugin`), and auto-discovered local files/packages under `<config>/plugins`, `<config>/plugin`, project `.opencode/plugins` and `.opencode/plugin`. |
| Tools | `tools` toggles in config files (e.g. `"github*": true`) and custom tool files under `<config>/tool(s)` and project `.opencode/tool(s)` (`*.ts`, `*.js`, `*.mjs`, `*.cjs`). |

Orchestrator-managed skills/resources that are found on disk are marked **managed**; the plugin itself is marked **orchestrator** and cannot be deleted from this tab.

### Agent details

Selecting an agent shows:

- **Sources** — every config file/key (`opencode.json → agents.reviewer`) and Markdown file that defines it, with scope (system/global/project).
- **System prompt** — the full prompt text (use `Enter` → *View system prompt* or `PageUp`/`PageDown` to read long prompts).
- **Attached tools & resources** — derived from the agent's effective permission rules (global config rules first, then agent rules) and legacy `tools` maps:
  - Skills (`skill` action, resource = skill id/pattern)
  - MCP servers (rules matching a discovered/registered server name or `<server>_*` prefix; unknown prefixes are listed as custom tool actions)
  - Custom and plugin tools (`orch_tool_<name>`, plugin tool names/wildcards from Orchestrator state, and other non-built-in actions)
  - Built-in tools (`read`, `edit`, `shell`, `subagent`, …) with resource and effect
  - Legacy V1 tools (`bash (shell) · on`, `edit · off`)
  - Denied rules and other wildcard actions (`*`)
- **Permission rules** — the agent's own rules and the rules inherited from top-level config (`permissions`, legacy `permission`/`tools`).

Skill, MCP, plugin and tool details also show **Referenced by agents**, listing discovered agents whose permissions grant access to that resource.

### Deleting from the system

Press `d` (or `Enter` → *Delete from system*) on any item in the Existing tab, or use Delete in the cleanup wizard. A confirmation dialog lists exactly what will happen:

- **Agents** — deletes the Markdown file(s) and removes the agent key from `agents` / `agent` / `mode` / `modes` in each config; removes the Orchestrator state entry if the same id is also managed there.
- **Skills** — deletes the OpenCode skill folder (or flat `.md` file), or removes the catalog URL from the `skills` array. Claude Code / other-agent skills are not shown and are never touched. Managed skills are also removed from Orchestrator state (agents/libraries are detached).
- **MCP servers** — removes the entry from `mcp.servers` or the flat `mcp` map (and from Orchestrator state if managed).
- **Plugins** — removes the entry from `plugins` / `plugin` / `cli.json` / `tui.json(c)` or deletes an auto-discovered local plugin file/package; removes the Orchestrator block if managed. The Orchestrator plugin itself is protected.
- **Tools** — removes the `tools.<name>` toggle from config or deletes the custom tool file.

Safety properties:

- Config files are edited atomically after writing a backup `opencode.json.bak.<timestamp>` next to the original. **Edited configs are rewritten as plain JSON, so comments in JSONC files are dropped** — they remain in the `.bak` file.
- Empty sections/arrays are pruned; unrelated keys (other agents, MCP servers, plugins, settings) and other config files are untouched.
- The item list is rescanned immediately after deletion and the TUI asks the OpenCode server to reload (`location.reload()`); OpenCode's config watcher and the Orchestrator state poll also pick up changes.
- Deletions are real file/config deletions (not moved to trash). Export/share anything you want to keep first.

## Installing building blocks from URLs

Open Orchestrator (tab `7`) or press `a` on any block tab, then paste a URL. Detection is automatic:

| URL type | Example | What happens |
| --- | --- | --- |
| Single skill | `https://example.com/skills/git-release/SKILL.md` | Parses frontmatter, downloads referenced support files (`references/`, `scripts/`, `assets/`, `templates/`), writes the skill to `~/.config/opencode/skills/<skill-id>/`. |
| `npx skills add` command | `npx skills add https://github.com/mattpocock/skills --skill tdd` | Read, not executed: downloads the skill's whole folder from the public GitHub repository. Without `--skill` you choose from all skills in it. `owner/repo`, `owner/repo@skill`, `/tree/<ref>/<folder>` and several skills work too; `-a`, `-g` and `-y` are ignored. Images and other binary files are left out. |
| Skill catalog | `https://example.com/skills/index.json` | Reads `{ "skills": [ { "name", "version", "files" } ] }`, lets you install one skill or all of them from `<base>/<name>/<file>`. |
| Custom HTTP tool | `https://example.com/tools/weather.json` | Validates a manifest and registers the tool in OpenCode's tool registry. |
| MCP endpoint | `https://mcp.example.com/mcp` | Registers a remote MCP server (`type: "remote"`, URL, optional headers via `e`). |
| OpenCode plugin | `https://www.npmjs.com/package/<pkg>` or `https://github.com/owner/repo` | Runs `opencode plugin add <spec>` and registers a plugin block. |
| Agent bundle | `https://example.com/share/agent.ocorch.json` | Opens the Import flow (conflict confirmation included). |

Details:

- GitHub file pages are normalized to raw URLs where possible; npm package pages become package specs; GitHub repo pages become `github:owner/repo`.
- Skill catalogs follow OpenCode's catalog format; entries are downloaded from `<catalog-base>/<skill>/<file>` with safe relative path checks. Reinstalling the same skill from a different source asks before replacing it.
- Installing a skill from a URL writes native OpenCode skill files to `<config>/skills/` and triggers `ctx.skill.reload()` on the server, so the skill is available immediately (subject to the agent's permissions).
- Installing a tool/MCP block triggers the server's transform reloads; no restart is needed for these block types.
- Plugin blocks require a process restart to load the plugin code. After installing, press `e` on the plugin block and list the tool names the plugin registers (comma/space separated, e.g. `browser_*`); agents with that block attached are allowed exactly those tool permission actions.

### Custom HTTP tool manifest

```json
{
  "name": "weather",
  "description": "Get the current weather for a city",
  "version": "1.0.0",
  "input": {
    "type": "object",
    "properties": { "city": { "type": "string" } },
    "required": ["city"]
  },
  "request": {
    "method": "GET",
    "url": "https://wttr.in/{{city}}?format=j1",
    "headers": { "Accept": "application/json" },
    "query": { "lang": "{{lang}}" },
    "body": { "city": "{{city}}" }
  }
}
```

- `name` must be a lowercase identifier (2–49 chars, starting with a letter), must not collide with built-in OpenCode tools, and `description` is required.
- `request.url`, `request.headers` values, `request.query` values and `request.body` strings interpolate `{{field}}` / `{{nested.field}}` from the tool input. `request.query` entries are appended to the URL query string. Non-GET/HEAD requests send `body` (JSON encoded with `content-type: application/json` when it is an object and no content type is set).
- The server executes the request with `fetch`, returns pretty-printed JSON (or plain text), and caps output at about 40 KB.
- The tool's permission action is `orch_tool_<name>`; attached agents get an allow rule for it automatically.

### MCP servers

MCP building blocks are stored as remote endpoints. Use `e` on an MCP block to edit its URL and headers (header lines `Name: value`). On the server, MCP servers are applied through `ctx.mcp.transform` (`type: "remote"`, URL, optional headers). Status (connected/pending/failed) is visible in OpenCode (`/mcps`, `opencode api get /api/mcp`); the TUI shows URL and source.

### Plugins

Plugin URLs/specs are installed with the OpenCode CLI (`opencode plugin add <spec>`, supporting npm specs, GitHub shortcuts and git URLs accepted by OpenCode V2). The block stores the spec and an editable tool-name list; updates call `opencode plugin update <spec>`; removal removes the block and tells you the package stays installed (`opencode plugin remove <spec>` if you want it fully gone). Plugin code loads on the next OpenCode restart.

## Attach, detach and permissions

Attaching a block to an agent adds an allow rule for that resource to the agent's permission list; attaching a library does the same for every block in that library. Detaching removes the rule. Library membership and agent attachments are resolved live by the server plugin, so changes apply on the next transform reload (the server plugin polls the shared state file every 400 ms).

Permission model for Orchestrator-created agents:

1. A broad deny rule (`*` on `*`) comes first.
2. Built-in coding tools are allowed: `read`, `glob`, `grep`, `edit`, `shell`, `webfetch`, `websearch`, `question`, `external_directory`, `todowrite`, `todoread`, `subagent`. `execute` / code mode is intentionally denied.
3. Each attached skill adds `{ action: "skill", resource: "<skill-id>", effect: "allow" }`.
4. Each attached MCP server adds `{ action: "<server>_*", effect: "allow" }` (matching the MCP tools registered under that server prefix).
5. Each attached custom HTTP tool adds `{ action: "orch_tool_<name>", effect: "allow" }`.
6. Each attached plugin adds its configured tool names as allow rules. Plugin blocks with an empty tool-name list add no tool allow rules (edit with `e`).

Existing OpenCode agents and global config are not modified; only agents managed by Orchestrator get these permissions. Deny-by-default means an attached resource is the only way an Orchestrator agent gets non-base tools.

## Libraries

A library is a named, described set of building blocks. Create one in tab `6` with `a`; press `m` (or `Enter` → manage blocks) to add/remove blocks; `e` edits name and description; `t` attaches the whole library to an agent; `x` detaches it; `d` deletes the library. Agents keep track of attached libraries separately from directly attached blocks, so removing a block from a library removes access for every agent that only got it through that library. Deleting a library or block detaches it from agents and cleans up library membership.

## Updating

- Select a skill/tool/MCP block and press `u` (or `Enter` → Update from source).
- Skills re-download from their original URL or catalog entry, keeping the same skill id and overwriting managed files (including supporting files). Catalog entries report "already up to date" when the version matches.
- Tools re-fetch their manifest JSON URL; name changes require remove + reinstall.
- MCP blocks re-apply the endpoint; plugin blocks run `opencode plugin update`.
- Update failures are shown in the UI; the existing block stays usable.

## Sharing and importing agents

Press `s` on an agent (or `Enter` → Share agent):

- Writes `<config>/orchestrator/shares/<agent-id>-<timestamp>.ocorch.json` — a complete bundle: agent definition, attached libraries, and every resolved building block, including full skill directory contents.
- Writes `<config>/orchestrator/shares/<agent-id>-<timestamp>.ocorch.txt` — a compact share code: `ocorch:v1:` followed by gzip-compressed, base64url-encoded bundle JSON.
- Tries to copy the share code to the system clipboard.
- The bundle is portable through the Import tab (`8`): paste the share code, a URL serving the bundle JSON, or a file path (`~/…/agent.ocorch.json` or `.ocorch.txt`).

On import, Orchestrator checks for conflicting ids (agent, resources, skill folders, libraries). If there are conflicts it lists them and asks before overwriting; Cancel leaves everything untouched. Imported skills are extracted to `<config>/skills/<skill-id>/`, resources and libraries are registered, and the agent appears in OpenCode on the next reload.

> [!WARNING]
> **Portability notes**
> - Bundles carry skill files, tool manifests, MCP URLs/headers and libraries. **Plugin blocks are not bundled** (only referenced); the recipient must install the same plugin and set allowed tool names again. The share dialog warns when an agent references plugins.
> - Share codes are compressed, not encrypted. Bundles may contain header values (tokens) from MCP/tool configuration — treat share files and codes as sensitive.
> - Very large skills can make the share code long; prefer sharing the `.ocorch.json` file or hosting it at a URL in that case.

## Where data lives

| Path | Content |
| --- | --- |
| `<config>/orchestrator/state.json` | Single source of truth for agents, resources, libraries (written atomically by the TUI plugin, permission `0600`). `<config>` resolves to `$XDG_CONFIG_HOME/opencode` or `~/.config/opencode`. |
| `<config>/orchestrator/setup.json` | First-run cleanup progress: `completed`, `kept` keys, `deleted` keys and timestamps (atomic, `0600`). Delete this file to make the cleanup screen appear again on next start. |
| `<config>/orchestrator/shares/` | Exported agent bundles and share-code files. |
| `<config>/skills/<skill-id>/` | Installed skills as native OpenCode skill directories (`SKILL.md` + support files). |
| `<config>/opencode.json` | Plugin registration added by `install.sh` (`plugins` array). |

The TUI part edits the state file; the server part watches it (400 ms poll) and reloads agent/tool/MCP/skill transforms when it changes. This keeps the TUI and server decoupled and works with OpenCode's background service as well as standalone runs, as long as both use the same config directory.

## Development

```sh
npm install
npm run typecheck     # tsc --noEmit
npm test              # node --test test/*.test.ts (discovery, removal, cleanup progress, Claude Code side)
npm run build:claude  # after changes in src/claude or src/shared: rebuilds claude-code/dist/cli.mjs (commit it)
claude plugin test claude-code && claude plugin validate claude-code
```

Source layout:

- `src/shared/state.ts` — types, state load/save/normalize, paths.
- `src/shared/permissions.ts` — agent permission builder and model string parsing.
- `src/shared/install.ts` — URL fetching/detection, skill/catalog/tool/MCP/plugin install helpers, update logic.
- `src/shared/bundle.ts` — share bundles, share code encode/parse, import conflict handling.
- `src/shared/ops.ts` — pure state operations (agents, attach/detach, libraries, cascade cleanup).
- `src/shared/existing.ts` — JSONC/YAML frontmatter parsing, scanning of pre-existing OpenCode agents/skills/MCP/plugins/tools and their removal from configs and disk.
- `src/shared/cleanup.ts` — first-run cleanup progress persistence (`<config>/orchestrator/setup.json`).
- `src/shared/http-tool.ts` — runs custom HTTP tools, for both hosts.
- `src/claude/` — Claude Code side: agent files, scanner, commands and the view model, bundled into `claude-code/dist/cli.mjs`.
- `claude-code/` — the Claude Code plugin; `hooks/register.tsx` draws the view and calls the bundled CLI. `.claude-plugin/marketplace.json` lists it.
- `src/server.ts` — OpenCode server plugin: agent, tool, MCP transforms; state polling; reloads.
- `src/tui.tsx` — OpenCode TUI plugin (`Plugin.define`, route `orchestrator`, full interface).
- `test/existing.test.ts` — tests for the Existing scanner/remover (including ignored Claude Code / other-agent paths).
- `test/cleanup.test.ts` — tests for cleanup progress persistence.
- `assets/` — demo GIF, 1440p MP4 and screenshots captured from a real TUI session (referenced with absolute GitHub URLs so they also render on npmjs.com).
- `PUBLISHING.md` — maintainer checklist for publishing `opencode-orchestrator-tui` to npm (manual first release + trusted publishing workflow).

## Limitations and notes

- Requires OpenCode V2. It will not load in OpenCode V1.
- The TUI part must run on a machine whose config directory is shared with the server part (local OpenCode). A TUI attached to a remote server edits its local config/state and does not affect the remote server unless the plugin is installed there too.
- MCP OAuth flows are not implemented in the UI; remote MCP endpoints that need headers can be configured with `e`. MCP servers requiring local stdio commands are not supported (only remote URL endpoints).
- Plugin blocks rely on the `opencode plugin add/update` CLI and need an OpenCode restart to activate; the allowed tool-name list is manual because third-party plugin tool names cannot be reliably introspected before load.
- Import overwrites are explicit but not versioned; export a backup bundle before importing conflicting bundles.
- No backend or network service is included: sharing works by files, compact codes, or any static host you upload a bundle to.
- The Existing tab and first-run wizard scan only standard OpenCode V2 locations listed above. Claude Code plugins/skills and other-agent compatibility folders (`.claude/`, `.agents/`) are deliberately excluded; macOS managed preferences (`.mobileconfig`/plist policies), Console-shared workspace skills and remote/SSH server configs are not scanned; system-wide config directories are read but usually not writable without elevated permissions.
- Deleting from Existing removes config entries and local files only. It does not revoke MCP OAuth logins, clear remote skill catalog caches, prune npm package caches, or delete project directories of configured local plugins (only the config entry is removed for those).
- Deleting a TUI plugin entry from `cli.json` / `tui.json(c)` requires restarting the TUI; removing an agent/plugin from config takes effect on OpenCode's next config reload (or restart).
- The first-run cleanup screen opens automatically only when OpenCode starts on its home screen; when it starts inside a session it does not interrupt you (open the wizard from Existing with `w`). Fresh installs with no discovered items skip the screen and are marked complete.

## License

[MIT](LICENSE) © Marex
