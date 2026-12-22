import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, before, test } from "node:test"
import {
  parseFrontmatter,
  parseJsonc,
  removeExisting,
  scanExisting,
  type ExistingAgent,
  type ExistingMcp,
  type ExistingPlugin,
  type ExistingSkill,
  type ExistingTool,
} from "../src/shared/existing.ts"
import { emptyState, type Resource, type State } from "../src/shared/state.ts"

const ORIGINAL_CWD = process.cwd()
let root = ""
let configDir = ""
let home = ""
let projectDir = ""
let previousEnv: Record<string, string | undefined> = {}

function write(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

function makeState(): State {
  const state = emptyState()
  const now = new Date().toISOString()
  const resources: Resource[] = [
    {
      id: "skill:my-skill",
      kind: "skill",
      name: "My Skill",
      skillId: "my-skill",
      installedAt: now,
      updatedAt: now,
    },
    {
      id: "mcp:modern-mcp",
      kind: "mcp",
      name: "modern-mcp",
      url: "https://example.com/mcp",
      installedAt: now,
      updatedAt: now,
    },
    {
      id: "mcp:context7",
      kind: "mcp",
      name: "context7",
      url: "https://mcp.context7.com/mcp",
      installedAt: now,
      updatedAt: now,
    },
    {
      id: "plugin:opencode-foo",
      kind: "plugin",
      name: "opencode-foo",
      spec: "opencode-foo",
      toolNames: ["browser_*"],
      installedAt: now,
      updatedAt: now,
    },
    {
      id: "tool:weather",
      kind: "tool",
      name: "weather",
      manifest: {
        name: "weather",
        description: "Weather",
        input: { type: "object" },
        request: { url: "https://example.com/{{city}}" },
      },
      installedAt: now,
      updatedAt: now,
    },
  ]
  for (const resource of resources) state.resources[resource.id] = resource
  state.agents.managed = {
    id: "managed",
    name: "Managed Agent",
    description: "",
    mode: "primary",
    system: "managed",
    attached: ["skill:my-skill"],
    libraries: [],
    createdAt: now,
    updatedAt: now,
  }
  return state
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "orch-existing-"))
  home = path.join(root, "home")
  configDir = path.join(root, "config", "opencode")
  projectDir = path.join(root, "project")
  previousEnv = {
    HOME: process.env.HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  }
  process.env.HOME = home
  process.env.XDG_CONFIG_HOME = path.join(root, "config")
  fs.mkdirSync(path.join(home, ".claude", "skills", "claude-skill"), { recursive: true })
  fs.mkdirSync(path.join(home, ".agents", "skills", "agents-skill"), { recursive: true })
  fs.mkdirSync(projectDir, { recursive: true })
  process.chdir(projectDir)

  write(
    path.join(configDir, "opencode.jsonc"),
    `{
  // user comment that must survive only in the backup
  "$schema": "https://opencode.ai/config.json",
  "agent": {
    "legacy-reviewer": {
      "description": "Reviews",
      "mode": "subagent",
      "prompt": "You review code.",
      "model": "anthropic/claude-sonnet-5-5",
      "variant": "high",
      "permission": { "edit": "deny", "bash": { "git push *": "ask", "*": "allow" } },
    },
  },
  "agents": {
    "modern": {
      "description": "Modern agent",
      "mode": "all",
      "system": "Modern prompt",
      "model": { "providerID": "openai", "model": "gpt-5" },
      "permissions": [
        { "action": "*", "resource": "*", "effect": "deny" },
        { "action": "read", "resource": "*", "effect": "allow" },
        { "action": "skill", "resource": "git-release", "effect": "allow" },
        { "action": "context7_*", "resource": "*", "effect": "allow" },
        { "action": "orch_tool_weather", "resource": "*", "effect": "allow" },
        { "action": "browser_*", "resource": "*", "effect": "allow" },
      ],
    },
  },
  "mcp": {
    "servers": { "modern-mcp": { "type": "remote", "url": "https://example.com/mcp" } },
    "legacy-mcp": { "type": "local", "command": ["npx", "-y", "legacy"], "enabled": true },
  },
  "tools": { "github*": true, "old_tool": false },
  "plugins": ["opencode-orchestrator-tui", "opencode-foo", { "package": "./plugins/local-plugin" }],
  "plugin": [["@vectorize-io/opencode-hindsight", { "autoRecall": true }]],
  "skills": ["./team-skills", "~/.claude/skills", "https://example.com/skills/"],
}
`,
  )
  write(path.join(configDir, "cli.json"), `{ "plugins": ["./herdr-opencode"] }\n`)
  write(path.join(configDir, "tui.json"), `{ "plugin": ["./herdr-tui.js"] }\n`)
  write(
    path.join(configDir, "agents", "legacy-markdown.md"),
    `---
description: Legacy markdown agent
mode: subagent
model: anthropic/claude-sonnet-5-5
color: "#ff6b6b"
permissions:
  - action: skill
    resource: git-release
    effect: allow
  - action: context7_*
    resource: "*"
    effect: allow
---

You are a legacy markdown agent.
`,
  )
  write(
    path.join(configDir, "modes", "old.md"),
    `---
description: Old mode agent
tools:
  bash: true
  edit: false
---

Old prompt body.
`,
  )
  write(
    path.join(configDir, "skills", "my-skill", "SKILL.md"),
    `---
name: My Skill
description: Managed skill
---

Do things.
`,
  )
  write(path.join(configDir, "skills", "my-skill", "scripts", "run.sh"), "echo hi\n")
  write(
    path.join(configDir, "skills", "flat-skill.md"),
    `---
name: Flat Skill
description: Flat markdown skill
metadata:
  opencode/autoinvoke: false
---

Flat body.
`,
  )
  write(
    path.join(home, ".claude", "skills", "claude-skill", "SKILL.md"),
    `---
name: Claude Skill
description: Shared with Claude
---

Claude body.
`,
  )
  write(
    path.join(home, ".agents", "skills", "agents-skill", "SKILL.md"),
    `---
name: Agents Skill
description: Other agent compatibility skill
---

Agents skill body.
`,
  )
  write(
    path.join(projectDir, ".opencode", "skills", "project-skill", "SKILL.md"),
    `---
name: Project Skill
description: Project scoped
---

Project body.
`,
  )
  write(
    path.join(projectDir, ".claude", "skills", "claude-project-skill", "SKILL.md"),
    `---
name: Claude Project Skill
description: Project Claude Code skill must be ignored
---

Claude project body.
`,
  )
  write(
    path.join(projectDir, ".agents", "skills", "agents-project-skill", "SKILL.md"),
    `---
name: Agents Project Skill
description: Project agents skill must be ignored
---

Agents project body.
`,
  )
  write(
    path.join(projectDir, "team-skills", "team-skill", "SKILL.md"),
    `---
name: Team Skill
description: Team skill from config
---

Team body.
`,
  )
  write(path.join(configDir, "plugins", "herdr-like.js"), "export default {}\n")
  write(path.join(configDir, "plugins", "local-plugin", "index.ts"), "export default {}\n")
  write(path.join(projectDir, ".opencode", "tool", "hello.ts"), "export default {}\n")
  write(path.join(home, ".config", "opencode", "should-not-be-read.json"), "{}\n")
})

after(() => {
  process.chdir(ORIGINAL_CWD)
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  fs.rmSync(root, { recursive: true, force: true })
})

test("JSONC and YAML frontmatter parsers", () => {
  const parsed = parseJsonc(`{
    // comment
    "a": [1, 2,],
    "b": { "url": "https://example.com", /* inline */ "c": "single", },
  }`)
  assert.deepEqual(parsed, { a: [1, 2], b: { url: "https://example.com", c: "single" } })
  const fm = parseFrontmatter(`---
description: Test
permissions:
  - action: edit
    resource: "*"
    effect: deny
  - action: shell
    resource: "git push *"
    effect: ask
metadata:
  opencode/autoinvoke: false
steps: 8
---

Body line 1
Body line 2
`)
  assert.equal(fm.hasFrontmatter, true)
  assert.equal(fm.data.description, "Test")
  assert.equal(fm.data.steps, 8)
  assert.deepEqual(fm.data.permissions, [
    { action: "edit", resource: "*", effect: "deny" },
    { action: "shell", resource: "git push *", effect: "ask" },
  ])
  assert.deepEqual(fm.data.metadata, { "opencode/autoinvoke": false })
  assert.equal(fm.body.trim(), "Body line 1\nBody line 2")
  const noFm = parseFrontmatter("Just a prompt")
  assert.equal(noFm.hasFrontmatter, false)
  assert.equal(noFm.body, "Just a prompt")
})

test("scan discovers agents with prompts and attached tools/resources", () => {
  const result = scanExisting(makeState())
  const agents = result.items.filter((item): item is ExistingAgent => item.kind === "agent")
  const byId = new Map(agents.map((agent) => [agent.id, agent]))
  assert.deepEqual(Array.from(byId.keys()).sort(), ["legacy-markdown", "legacy-reviewer", "modern", "old"])

  const legacyReviewer = byId.get("legacy-reviewer")!
  assert.equal(legacyReviewer.format, "v1")
  assert.equal(legacyReviewer.system, "You review code.")
  assert.equal(legacyReviewer.model, "anthropic/claude-sonnet-5-5#high")
  assert.equal(legacyReviewer.mode, "subagent")
  assert.ok(legacyReviewer.access.denied.some((entry) => entry.includes("edit")))
  assert.ok(legacyReviewer.access.builtin.some((entry) => entry.startsWith('shell · resource "git push *" · ask')))
  assert.ok(legacyReviewer.access.builtin.some((entry) => entry === "shell · allow"))

  const modern = byId.get("modern")!
  assert.equal(modern.system, "Modern prompt")
  assert.equal(modern.model, "openai/gpt-5")
  assert.equal(modern.mode, "all")
  assert.deepEqual(modern.access.skills, ["git-release · allow"])
  assert.equal(modern.access.mcp.length, 1)
  assert.ok(modern.access.mcp[0].startsWith("context7"))
  assert.ok(modern.access.customTools.some((entry) => entry.startsWith("weather (orch_tool_weather)")))
  assert.ok(modern.access.pluginTools.some((entry) => entry.startsWith("browser_* · plugin opencode-foo")))
  assert.ok(modern.access.other.some((entry) => entry.startsWith("all tool actions (*)")))

  const markdown = byId.get("legacy-markdown")!
  assert.equal(markdown.format, "v2")
  assert.equal(markdown.system, "You are a legacy markdown agent.")
  assert.equal(markdown.color, "#ff6b6b")
  assert.equal(markdown.mode, "subagent")
  assert.equal(markdown.sources[0].kind, "file")
  assert.deepEqual(markdown.access.skills, ["git-release · allow"])
  assert.ok(markdown.access.mcp.some((entry) => entry.startsWith("context7")))
  assert.equal(markdown.access.builtin.length, 0)

  const old = byId.get("old")!
  assert.equal(old.format, "v1")
  assert.equal(old.mode, "primary")
  assert.equal(old.system, "Old prompt body.")
  assert.deepEqual(old.access.legacyTools, ["bash (shell) · on", "edit · off"])
  assert.ok(old.access.denied.includes("edit"))

  // Top-level V1 tools map from opencode.jsonc applies to every agent.
  // global rules from opencode.jsonc: tools map is merged for every agent
  assert.ok(modern.globalRules.some((rule) => rule.action === "github*" && rule.effect === "allow"))
})

test("scan discovers skills, MCP servers, plugins and tools from all sources", () => {
  const result = scanExisting(makeState())

  const skills = result.items.filter((item): item is ExistingSkill => item.kind === "skill")
  const skillIds = skills.map((skill) => skill.id)
  for (const id of ["my-skill", "flat-skill", "project-skill", "team-skill"]) {
    assert.ok(skillIds.includes(id), `missing skill ${id}`)
  }
  // Claude Code / other-agent compatibility folders and configured compat paths are ignored.
  for (const ignored of ["claude-skill", "agents-skill", "claude-project-skill", "agents-project-skill"]) {
    assert.equal(skillIds.includes(ignored), false, `must ignore non-OpenCode skill ${ignored}`)
  }
  const mySkill = skills.find((skill) => skill.id === "my-skill")!
  assert.equal(mySkill.sourceKind, "dir")
  assert.equal(mySkill.managed, true)
  assert.equal(mySkill.scope, "global")
  assert.ok(mySkill.files >= 2)
  const flat = skills.find((skill) => skill.id === "flat-skill")!
  assert.equal(flat.sourceKind, "file")
  assert.equal(flat.autoinvoke, false)
  assert.equal(flat.managed, false)
  const project = skills.find((skill) => skill.id === "project-skill")!
  assert.equal(project.scope, "project")
  const team = skills.find((skill) => skill.id === "team-skill")!
  assert.equal(team.scope, "config")
  const catalog = skills.find((skill) => skill.sourceKind === "catalog-url")!
  assert.equal(catalog.path, "https://example.com/skills/")
  assert.deepEqual(catalog.configRef?.pointer, ["skills", 2])

  const mcp = result.items.filter((item): item is ExistingMcp => item.kind === "mcp")
  const byMcp = new Map(mcp.map((server) => [server.name, server]))
  assert.deepEqual(Array.from(byMcp.keys()).sort(), ["legacy-mcp", "modern-mcp"])
  const modernMcp = byMcp.get("modern-mcp")!
  assert.equal(modernMcp.transport, "remote")
  assert.equal(modernMcp.url, "https://example.com/mcp")
  assert.equal(modernMcp.sources[0].section, "mcp.servers")
  assert.equal(modernMcp.managed, true)
  const legacyMcp = byMcp.get("legacy-mcp")!
  assert.equal(legacyMcp.transport, "local")
  assert.deepEqual(legacyMcp.command, ["npx", "-y", "legacy"])
  assert.equal(legacyMcp.disabled, false)
  assert.equal(legacyMcp.sources[0].section, "mcp")

  const plugins = result.items.filter((item): item is ExistingPlugin => item.kind === "plugin")
  const pluginNames = plugins.map((plugin) => plugin.name)
  for (const name of ["opencode-foo", "local-plugin", "@vectorize-io/opencode-hindsight", "herdr-opencode", "herdr-tui", "herdr-like"]) {
    assert.ok(pluginNames.includes(name), `missing plugin ${name} (got ${pluginNames.join(", ")})`)
  }
  const selfPlugin = plugins.find((plugin) => plugin.name === "opencode-orchestrator-tui")!
  assert.equal(selfPlugin.isSelf, true)
  const foo = plugins.find((plugin) => plugin.name === "opencode-foo")!
  assert.equal(foo.managed, true)
  assert.equal(foo.scope, "global")
  const local = plugins.find((plugin) => plugin.name === "local-plugin")!
  assert.equal(local.local, true)
  assert.ok(local.sources.some((source) => source.type === "config"))
  assert.ok(local.sources.some((source) => source.type === "auto"))
  assert.ok(local.resolvedPath && local.resolvedPath.endsWith(path.join("plugins", "local-plugin")))
  const tui = plugins.find((plugin) => plugin.name === "herdr-opencode")!
  assert.equal(tui.scope, "tui")
  assert.equal(tui.sources[0].type === "config" && tui.sources[0].arrayKey, "plugins")

  const tools = result.items.filter((item): item is ExistingTool => item.kind === "tool")
  const github = tools.find((tool) => tool.name === "github*")!
  assert.equal(github.enabled, true)
  assert.equal(github.origin, "config")
  const oldTool = tools.find((tool) => tool.name === "old_tool")!
  assert.equal(oldTool.enabled, false)
  const hello = tools.find((tool) => tool.name === "hello")!
  assert.equal(hello.origin, "file")
  assert.equal(hello.scope, "project")
})

test("removeExisting deletes files, config entries, Orchestrator blocks and writes backups", () => {
  const state = makeState()
  const scan = scanExisting(state)
  const find = <T extends ExistingAgent | ExistingSkill | ExistingMcp | ExistingPlugin | ExistingTool>(
    kind: T["kind"],
    predicate: (item: T) => boolean,
  ): T => {
    const item = scan.items.find((candidate) => candidate.kind === kind && predicate(candidate as T))
    assert.ok(item, `item not found: ${kind}`)
    return item as T
  }

  // Agent from config
  const modern = find<ExistingAgent>("agent", (item) => item.id === "modern")
  const modernRemoval = removeExisting(modern, state)
  const rawAfterAgent = fs.readFileSync(path.join(configDir, "opencode.jsonc"), "utf8")
  assert.equal(rawAfterAgent.includes("Modern prompt"), false)
  assert.equal(rawAfterAgent.includes("legacy-reviewer"), true)
  assert.ok(modernRemoval.backups[0] && fs.existsSync(modernRemoval.backups[0]))
  assert.ok(fs.readFileSync(modernRemoval.backups[0], "utf8").includes("user comment"))
  assert.ok(parseJsonc(rawAfterAgent))

  // Agent markdown file
  const markdown = find<ExistingAgent>("agent", (item) => item.id === "legacy-markdown")
  removeExisting(markdown, state)
  assert.equal(fs.existsSync(path.join(configDir, "agents", "legacy-markdown.md")), false)

  // Managed skill: folder deleted, Orchestrator block removed, agent detached
  const mySkill = find<ExistingSkill>("skill", (item) => item.id === "my-skill")
  const skillRemoval = removeExisting(mySkill, state)
  assert.equal(fs.existsSync(path.join(configDir, "skills", "my-skill")), false)
  assert.equal(skillRemoval.stateChanged, true)
  assert.equal(skillRemoval.nextState.resources["skill:my-skill"], undefined)
  assert.deepEqual(skillRemoval.nextState.agents.managed.attached, [])

  // Catalog URL entry removed from config array
  const catalog = find<ExistingSkill>("skill", (item) => item.sourceKind === "catalog-url")
  removeExisting(catalog, state)
  const parsedAfterCatalog = parseJsonc(fs.readFileSync(path.join(configDir, "opencode.jsonc"), "utf8")) as {
    skills: string[]
  }
  assert.deepEqual(parsedAfterCatalog.skills, ["./team-skills", "~/.claude/skills"])

  // MCP server (V1 entry) and managed block
  const legacyMcp = find<ExistingMcp>("mcp", (item) => item.name === "legacy-mcp")
  removeExisting(legacyMcp, state)
  const parsedAfterMcp = parseJsonc(fs.readFileSync(path.join(configDir, "opencode.jsonc"), "utf8")) as {
    mcp: Record<string, unknown>
  }
  assert.equal("legacy-mcp" in parsedAfterMcp.mcp, false)
  assert.ok("servers" in parsedAfterMcp.mcp)
  const modernMcp = find<ExistingMcp>("mcp", (item) => item.name === "modern-mcp")
  const mcpRemoval = removeExisting(modernMcp, state)
  assert.equal(mcpRemoval.nextState.resources["mcp:modern-mcp"], undefined)

  // Local plugin with auto + config sources
  const localPlugin = find<ExistingPlugin>("plugin", (item) => item.name === "local-plugin")
  removeExisting(localPlugin, state)
  assert.equal(fs.existsSync(path.join(configDir, "plugins", "local-plugin")), false)

  // TUI plugin entry (cli.json)
  const tuiPlugin = find<ExistingPlugin>("plugin", (item) => item.name === "herdr-opencode")
  removeExisting(tuiPlugin, state)
  const cliAfter = parseJsonc(fs.readFileSync(path.join(configDir, "cli.json"), "utf8")) as Record<string, unknown>
  assert.equal(cliAfter.plugins, undefined)
  assert.ok(fs.existsSync(path.join(configDir, "herdr-opencode")) === false) // never created; entry removal only

  // Auto-discovered plugin file
  const autoPlugin = find<ExistingPlugin>("plugin", (item) => item.name === "herdr-like")
  removeExisting(autoPlugin, state)
  assert.equal(fs.existsSync(path.join(configDir, "plugins", "herdr-like.js")), false)

  // Tool setting + custom tool file
  const oldTool = find<ExistingTool>("tool", (item) => item.name === "old_tool")
  removeExisting(oldTool, state)
  const hello = find<ExistingTool>("tool", (item) => item.name === "hello")
  removeExisting(hello, state)
  assert.equal(fs.existsSync(path.join(projectDir, ".opencode", "tool", "hello.ts")), false)
  const parsedAfterTools = parseJsonc(fs.readFileSync(path.join(configDir, "opencode.jsonc"), "utf8")) as {
    tools: Record<string, boolean>
  }
  assert.deepEqual(parsedAfterTools.tools, { "github*": true })

  // Rescan: removed things are gone
  const rescanned = scanExisting(state)
  const remainingIds = rescanned.items.map((item) => `${item.kind}:${item.kind === "agent" ? item.id : item.name}`)
  for (const gone of [
    "agent:modern",
    "agent:legacy-markdown",
    "skill:my-skill",
    "mcp:legacy-mcp",
    "plugin:local-plugin",
    "plugin:herdr-opencode",
    "tool:old_tool",
    "tool:hello",
  ]) {
    assert.equal(remainingIds.includes(gone), false, `still present after removal: ${gone}`)
  }
  assert.ok(remainingIds.includes("agent:legacy-reviewer"))
  // Claude Code / other-agent compatibility skills are never touched.
  for (const kept of [
    path.join(home, ".claude", "skills", "claude-skill", "SKILL.md"),
    path.join(home, ".agents", "skills", "agents-skill", "SKILL.md"),
    path.join(projectDir, ".claude", "skills", "claude-project-skill", "SKILL.md"),
    path.join(projectDir, ".agents", "skills", "agents-project-skill", "SKILL.md"),
  ]) {
    assert.equal(fs.existsSync(kept), true, `non-OpenCode skill must remain: ${kept}`)
  }
})
