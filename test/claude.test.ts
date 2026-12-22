import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { after, beforeEach, test } from "node:test"
import type { Args, Dialog, Reply } from "../claude-code/types/index.d.ts"
import { parseFrontmatter } from "../src/shared/existing.ts"
import { applyBundle, encodeShareCode, parseBundleText } from "../src/shared/bundle.ts"
import { emptyState, orchestratorDir, setHostPaths, skillsDir } from "../src/shared/state.ts"
import { claudeModel, portableModel } from "../src/claude/agents.ts"
import { run } from "../src/claude/commands.ts"

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "orch-claude-"))
const bin = path.join(root, "claude-stub.mjs")
let home = ""
let project = ""

// Stands for the claude CLI: MCP servers in .claude.json, a fixed plugin list, every call logged.
fs.writeFileSync(
  bin,
  `#!/usr/bin/env node
import fs from "node:fs"
import path from "node:path"
const args = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR
const file = path.join(dir, ".claude.json")
fs.appendFileSync(path.join(dir, "calls.log"), args.join(" ") + "\\n")
const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}
data.mcpServers ??= {}
const name = args[args.indexOf("--") + 1]
if (args[0] === "plugin" && args[1] === "list") console.log(JSON.stringify([
  { id: "mine@shop", scope: "user", enabled: true, installPath: path.join(dir, "cache", "mine") }, { id: "off@shop", scope: "user", enabled: false, installPath: path.join(dir, "cache", "off") }, { id: "corp@synced", scope: "synced", enabled: true }, { id: "orchestrator@inline", scope: "user" }, { id: "core@builtin", scope: "user" }]))
else if (args[1] === "add-json") data.mcpServers[name] = JSON.parse(fs.readFileSync(0, "utf8"))
else if (args[1] === "remove") delete data.mcpServers[name]
fs.writeFileSync(file, JSON.stringify(data))
`,
  { mode: 0o755 },
)

const server = http.createServer((request, response) => {
  const url = request.url ?? ""
  if (url === "/demo/SKILL.md") response.end("---\nname: demo\ndescription: Demo skill\n---\nHello")
  else if (url === "/tool.json") {
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify({ name: "echo", description: "Echo", input: { type: "object", properties: { q: { type: "string" } } }, request: { url: `${base}/echo?q={{q}}` } }))
  } else if (url.startsWith("/echo")) response.end(url)
  else response.writeHead(404).end()
})
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

beforeEach(() => {
  home = fs.mkdtempSync(path.join(root, "home-"))
  project = fs.mkdtempSync(path.join(root, "project-"))
  process.env.CLAUDE_CONFIG_DIR = home
  process.env.XDG_CONFIG_HOME = path.join(home, "xdg")
  process.env.ORCHESTRATOR_CLAUDE_BIN = bin
  process.env.ORCHESTRATOR_NO_CLIPBOARD = "1"
})
after(() => {
  server.close()
  setHostPaths(undefined)
  fs.rmSync(root, { recursive: true, force: true })
})

async function ok(command: string, args: Args = {}): Promise<Extract<Reply, { ok: true }>> {
  const reply = await run(command, args, project)
  assert.ok(reply.ok, reply.ok ? "" : `${command}: ${reply.error}`)
  return reply
}
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}
const agent = (id: string) => parseFrontmatter(fs.readFileSync(path.join(home, "agents", `${id}.md`), "utf8"))
const lines = (dialog: Dialog | undefined) => (dialog?.lines ?? []).join("\n")
const install = async (url: string) => {
  await ok("install.detect", { url })
  await ok("install.apply")
}

test("OpenCode paths are the default and unaffected by the Claude host", () => {
  setHostPaths(undefined)
  assert.equal(orchestratorDir(), path.join(home, "xdg", "opencode", "orchestrator"))
  assert.equal(skillsDir(), path.join(home, "xdg", "opencode", "skills"))
})

test("an agent gets exactly the base tools plus what is attached, also through a library", async () => {
  await ok("agent.create", { name: "Reviewer", description: 'Says "no": often', system: "Review it.", model: "anthropic/claude-opus-5-6#high" })
  assert.ok(!(agent("reviewer").data.tools as string[]).includes("Skill"))
  assert.equal(agent("reviewer").data.model, "claude-opus-5-6")
  assert.equal(agent("reviewer").data.effort, "high")
  assert.equal(agent("reviewer").body.trim(), "Review it.")

  await install(`${base}/demo/SKILL.md`)
  await install(`${base}/tool.json`)
  await install("https://mcp.example.com/mcp")
  await ok("agent.attach", { agent: "reviewer", block: "skill:demo" })
  await ok("library.create", { name: "Kit" })
  await ok("library.toggle", { library: "kit", block: "tool:echo" })
  await ok("library.toggle", { library: "kit", block: "mcp:example" })
  await ok("agent.attach", { agent: "reviewer", library: "kit" })
  const { data } = agent("reviewer")
  assert.deepEqual(data.skills, ["demo"])
  for (const tool of ["mcp__orchestrator__echo", "mcp__example__*", "ToolSearch"]) assert.ok((data.tools as string[]).includes(tool), tool)

  await ok("block.remove", { block: "mcp:example" })
  assert.ok(!(agent("reviewer").data.tools as string[]).includes("mcp__example__*"))
  await ok("agent.delete", { agent: "reviewer" })
  assert.ok(!fs.existsSync(path.join(home, "agents", "reviewer.md")))
})

test("agent files made by hand are never overwritten or removed", async () => {
  const file = path.join(home, "agents", "mine.md")
  write(file, "---\nname: mine\n---\nBy hand")
  const reply = await run("agent.create", { name: "Mine" }, project)
  assert.ok(!reply.ok && /not managed/.test(reply.error))
  await ok("agent.create", { name: "Other" })
  assert.match(fs.readFileSync(file, "utf8"), /By hand/)
})

test("an installed HTTP tool runs", async () => {
  await install(`${base}/tool.json`)
  assert.equal((await ok("tools")).tools?.[0].name, "echo")
  assert.equal((await ok("tool.run", { tool: "echo", input: '{"q":"hi"}' })).content, "/echo?q=hi")
})

test("a different MCP server of the same name is not replaced", async () => {
  write(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { example: { type: "http", url: "https://other.test/mcp" } } }))
  await ok("install.detect", { url: "https://mcp.example.com/mcp" })
  const reply = await run("install.apply", {}, project)
  assert.ok(!reply.ok && /different MCP server/.test(reply.error))
})

test("credentials stay out of the view, the command line and shared bundles", async () => {
  await install("https://mcp.example.com/mcp")
  await ok("block.edit", { block: "mcp:example", description: "", url: "https://mcp.example.com/mcp", headers: "Authorization: Bearer SECRET" })
  await ok("agent.create", { name: "Keeper", model: "opus" })
  await ok("agent.attach", { agent: "keeper", block: "mcp:example" })
  assert.match(fs.readFileSync(path.join(home, ".claude.json"), "utf8"), /SECRET/)
  assert.doesNotMatch(fs.readFileSync(path.join(home, "calls.log"), "utf8"), /SECRET/)
  assert.doesNotMatch(JSON.stringify(await ok("view")), /SECRET/)
  const code = encodeShareCode(parseBundleText(fs.readFileSync(lines((await ok("agent.share", { agent: "keeper" })).dialog).match(/Bundle: (.+)/)![1], "utf8")))
  assert.doesNotMatch(JSON.stringify(parseBundleText(code)), /SECRET/)
})

test("agents travel in both directions", async () => {
  await install(`${base}/demo/SKILL.md`)
  await ok("agent.create", { name: "Traveller", system: "Go.", model: "claude-opus-5-6" })
  await ok("agent.attach", { agent: "traveller", block: "skill:demo" })
  const file = lines((await ok("agent.share", { agent: "traveller" })).dialog).match(/Bundle: (.+)/)![1]
  const bundle = parseBundleText(fs.readFileSync(file, "utf8"))

  setHostPaths(undefined)
  const { state } = applyBundle(emptyState(), bundle)
  assert.equal(state.agents.traveller.model, "anthropic/claude-opus-5-6")
  assert.ok(fs.existsSync(path.join(home, "xdg", "opencode", "skills", "demo", "SKILL.md")))
  state.resources["plugin:npm-thing"] = { id: "plugin:npm-thing", kind: "plugin", name: "npm-thing", spec: "npm-thing", installedAt: "", updatedAt: "" }
  state.agents.traveller.attached.push("plugin:npm-thing")
  const openCodeState = path.join(home, "xdg", "opencode", "orchestrator", "state.json")
  write(openCodeState, JSON.stringify(state))

  await ok("agent.delete", { agent: "traveller" })
  const preview = await ok("opencode.copy", { agent: "traveller" })
  assert.match(lines(preview.dialog), /OpenCode only: npm-thing/)
  await ok("import.apply")
  assert.equal(agent("traveller").data.model, "claude-opus-5-6")
  assert.deepEqual(agent("traveller").data.skills, ["demo"])
  assert.equal(fs.readFileSync(openCodeState, "utf8"), JSON.stringify(state))
})

test("the scan finds every kind, protects what is delivered, and deletion goes to the trash", async () => {
  write(path.join(home, "skills", "old", "SKILL.md"), "---\nname: old\n---\nx")
  write(path.join(home, "skills", "synced", "corp", "SKILL.md"), "x")
  write(path.join(project, ".claude", "agents", "local.md"), "---\nname: local\ntools: Read\n---\nPrompt")
  write(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "db", args: ["--token", "SECRET"], env: { KEY: "SECRET" } } } }))
  const rows = (await ok("view")).view!.tabs.find((tab) => tab.id === "existing")!.rows
  assert.deepEqual(rows.map((row) => row.title).sort(), ["core@builtin", "corp@synced", "db", "local", "mine@shop", "off@shop", "old", "orchestrator@inline"])
  assert.doesNotMatch(JSON.stringify(rows), /SECRET/)
  assert.deepEqual(rows.filter((row) => !row.actions.length).map((row) => row.title).sort(), ["core@builtin", "corp@synced", "orchestrator@inline"])

  await ok("existing.remove", { item: `skill:${path.join(home, "skills", "old")}` })
  assert.ok(!fs.existsSync(path.join(home, "skills", "old")))
  const [slot] = fs.readdirSync(path.join(home, "orchestrator", "trash"))
  assert.ok(fs.existsSync(path.join(home, "orchestrator", "trash", slot, "old", "SKILL.md")))
})

test("each tab lists what is on the system below what Orchestrator manages", async () => {
  await install(`${base}/demo/SKILL.md`)
  await install("https://mcp.example.com/mcp")
  write(path.join(home, "skills", "byhand", "SKILL.md"), "x")
  write(path.join(home, "skills", "synced", "account", "corp", "SKILL.md"), "x")
  write(path.join(home, "cache", "mine", "skills", "helper", "SKILL.md"), "x")
  write(path.join(home, "cache", "mine", "agents", "bot.md"), "---\nname: bot\n---\nx")
  write(path.join(home, "cache", "off", "skills", "hidden", "SKILL.md"), "x")
  write(path.join(home, "commands", "deploy.md"), "Deploy")
  write(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { "my db": { command: "db" } } }))
  const tool = (name: string, isPlugin = false) => ({ name, description: name, isPlugin })
  const sessionTools = JSON.stringify([tool("Read"), tool("mcp__easel__chart", true), tool("mcp__orchestrator__echo", true), tool("mcp__my_db__query"), tool("mcp__claude_ai_Mail__send"), tool("mcp__example__find")])
  const { tabs } = (await ok("view", { sessionTools })).view!
  const rows = (id: string) => tabs.find((tab) => tab.id === id)!.rows
  const listed = (id: string) => rows(id).map((row) => `${row.title} (${row.tag ?? ""})`)
  assert.deepEqual(listed("skills"), ["demo ()", "byhand (user)", "corp (synced)", "deploy (command · user)", "mine:helper (plugin)"])
  assert.deepEqual(listed("agents"), ["mine:bot (plugin)"])
  assert.deepEqual(listed("tools"), ["mcp__easel__chart (plugin)", "Read (built-in)"])
  assert.deepEqual(listed("mcp"), ["example ()", "my db (project)", "Mail (claude.ai)"])
  assert.match(rows("mcp")[0].detail.join("\n"), /1 tool in this session: find/)
  assert.match(rows("mcp")[1].detail.join("\n"), /1 tool in this session: query/)
  assert.ok(listed("plugins").includes("mine@shop (user)"))
  assert.deepEqual(rows("skills").filter((row) => !row.actions.some((action) => action.isDanger)).map((row) => row.title), ["corp", "mine:helper"])

  const reply = await run("existing.remove", { item: `skill:${path.join(home, "cache", "mine", "skills", "helper")}` }, project)
  assert.ok(!reply.ok && /Comes with the plugin/.test(reply.error))
})

test("what is on the system can be attached, and unlinking never deletes it", async () => {
  const byhand = path.join(home, "skills", "byhand", "SKILL.md")
  write(byhand, "---\nname: byhand\ndescription: Mine\n---\nx")
  write(path.join(home, "skills", "manual", "SKILL.md"), "---\ndisable-model-invocation: true\n---\nx")
  write(path.join(home, "skills", "synced", "account", "corp", "SKILL.md"), "x")
  write(path.join(home, "cache", "mine", "skills", "helper", "SKILL.md"), "x")
  write(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { "my db": { command: "db" } } }))
  const sessionTools = JSON.stringify([{ name: "mcp__claude_ai_Mail__send" }, { name: "mcp__easel__chart", isPlugin: true }, { name: "Monitor" }, { name: "Read" }].map((tool) => ({ description: "", isPlugin: false, ...tool })))
  await ok("agent.create", { name: "Planner" })
  await ok("library.create", { name: "Kit" })
  const tab = async (id: string) => (await ok("view", { sessionTools })).view!.tabs.find((one) => one.id === id)!.rows
  const offered = (await tab("agents"))[0].actions.find((action) => action.key === "attach")!.dialog!
  assert.ok(offered.kind === "menu")
  const ids = offered.actions.map((action) => action.key.replace("linked//", "")).filter((key) => !key.startsWith("library:"))
  assert.deepEqual(ids.sort(), ["mcp:claude_ai_Mail", "mcp:my db", "skill:anthropic-skills:corp", "skill:byhand", "skill:mine:helper", "tool:Monitor", "tool:mcp__easel__chart"])

  for (const id of ids.filter((id) => id !== "skill:mine:helper")) await ok("agent.attach", { agent: "planner", block: id.replace(":", ":linked//"), sessionTools })
  await ok("library.toggle", { library: "kit", block: "skill:linked//mine:helper", sessionTools })
  await ok("agent.attach", { agent: "planner", library: "kit" })
  const { data } = agent("planner")
  assert.deepEqual((data.skills as string[]).sort(), ["anthropic-skills:corp", "byhand", "mine:helper"])
  for (const tool of ["mcp__claude_ai_Mail__*", "mcp__my_db__*", "mcp__easel__chart", "Monitor", "ToolSearch"]) assert.ok((data.tools as string[]).includes(tool), tool)
  const skills = await tab("skills")
  assert.deepEqual(skills.filter((row) => row.title === "byhand").map((row) => row.tag), ["linked"])
  assert.ok(!skills.find((row) => row.title === "manual")!.actions.some((action) => action.key === "attach"))

  const shared = lines((await ok("agent.share", { agent: "planner" })).dialog)
  assert.match(shared, /Not included.*byhand/)
  assert.deepEqual(parseBundleText(fs.readFileSync(shared.match(/Bundle: (.+)/)![1], "utf8")).resources, [])

  for (const id of ["skill:linked//byhand", "mcp:linked//my db"]) {
    assert.ok(!(await run("block.update", { block: id }, project)).ok)
    await ok("block.remove", { block: id })
  }
  assert.ok(fs.existsSync(byhand))
  assert.doesNotMatch(fs.readFileSync(path.join(home, "calls.log"), "utf8"), /mcp (remove|add)/)
  assert.ok(!(agent("planner").data.skills as string[]).includes("byhand"))

  await ok("agent.attach", { agent: "planner", block: "skill:linked//byhand" })
  await ok("existing.remove", { item: `skill:${path.dirname(byhand)}` })
  assert.ok(!(agent("planner").data.skills as string[]).includes("byhand"))
})

test("cleanup walks the items, remembers what was kept and finishes", async () => {
  write(path.join(home, "skills", "a", "SKILL.md"), "x")
  write(path.join(home, "skills", "b", "SKILL.md"), "x")
  assert.match((await ok("cleanup.next")).dialog!.title, /4 undecided/)
  await ok("cleanup.keep", { item: `skill:${path.join(home, "skills", "a")}` })
  assert.match((await ok("cleanup.delete", { item: `skill:${path.join(home, "skills", "b")}` })).dialog!.title, /2 undecided · 1 kept · 1 deleted/)
  const done = await ok("cleanup.keepAll")
  assert.equal(done.dialog, undefined)
  assert.equal(done.view!.isCleanupDone, true)
  assert.ok(fs.existsSync(path.join(home, "skills", "a")))
})

test("models translate between the hosts", () => {
  assert.deepEqual(claudeModel("openai/gpt-5"), { isForeign: true })
  assert.equal(claudeModel("opus").model, "opus")
  assert.equal(portableModel("opus"), undefined)
  assert.equal(portableModel("claude-x#high"), "anthropic/claude-x#high")
})
