import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Args, Dialog, Reply, SessionTool } from "../../claude-code/types/index.d.ts"
import { applyBundle, buildBundle, copyToClipboard, encodeShareCode, findImportConflicts, linkedNames, parseBundleText, saveBundleFile, validateBundle, type Bundle } from "../shared/bundle.ts"
import { loadCleanupProgress, saveCleanupProgress } from "../shared/cleanup.ts"
import { executeHttpTool } from "../shared/http-tool.ts"
import {
  buildCatalogSkill,
  detectSource,
  fetchURL,
  skillDirectoryExists,
  updateResourceInState,
  upsertMcpResource,
  upsertPluginResource,
  upsertSkillResource,
  upsertToolResource,
  type Detection,
  type SkillInstall,
} from "../shared/install.ts"
import { ensureLink, isLinked, linkId } from "../shared/links.ts"
import * as ops from "../shared/ops.ts"
import { loadState, orchestratorDir, saveState, setHostPaths, type Resource, type State } from "../shared/state.ts"
import { assertFreeAgentId, portableModel, syncAgents } from "./agents.ts"
import { removeItem, scanClaude, userMcpServer, type ClaudeItem } from "./existing.ts"
import { HostError, readJson, runClaude, useClaudeHost, writeAtomic } from "./host.ts"
import { buildView, cleanupDialog, libraryBlocksDialog, linkCandidates } from "./view.ts"

type Pending = { detection: Detection | { kind: "marketplace"; source: string } } | { bundle: Bundle }
type Done = Extract<Reply, { ok: true }>

const PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/
const PLUGIN_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function str(args: Args, key: string): string {
  const value = args[key]
  return typeof value === "string" ? value : ""
}

function commit(state: State): void {
  saveState(state)
  syncAgents(state)
}

function pendingPath(): string {
  return path.join(orchestratorDir(), "pending.json")
}

/** What was checked is what gets installed: the second step never downloads again. */
function savePending(pending: Pending): void {
  writeAtomic(pendingPath(), JSON.stringify(pending))
}

function takePending(): Pending {
  const pending = readJson(pendingPath())
  fs.rmSync(pendingPath(), { force: true })
  if (!pending || typeof pending !== "object") throw new HostError("Nothing is waiting to be installed. Check the source again.")
  return pending as Pending
}

/* MCP servers */

function applyMcp(resource: Resource, wasManaged: boolean): void {
  const existing = userMcpServer(resource.name)
  const url = resource.url ?? ""
  if (existing !== undefined) {
    if (!wasManaged) {
      // The same server is already set up: use it as it is.
      if ((existing as { url?: unknown }).url === url) return
      throw new HostError(`Claude Code already has a different MCP server named "${resource.name}". Remove it on the Existing tab first.`)
    }
    runClaude(["mcp", "remove", "--scope", "user", "--", resource.name])
  }
  const type = /\/sse\/?$/.test(new URL(url).pathname) ? "sse" : "http"
  // Through stdin: arguments show up in the process list, and headers hold credentials.
  runClaude(["mcp", "add-json", "--scope", "user", "--", resource.name, "-"], {
    input: JSON.stringify({ type, url, ...(resource.headers ? { headers: resource.headers } : {}) }),
  })
}

/* Install */

async function detect(url: string): Promise<Done> {
  const input = url.trim()
  if (PLUGIN_ID.test(input)) {
    savePending({ detection: { kind: "plugin", spec: input, url: input } })
    return { ok: true, dialog: installDialog(`Install plugin ${input}?`, pluginWarning(input)) }
  }
  const found = await detectSource(input)
  if (found.kind === "bundle") return previewBundle(validateBundle(found.bundle))
  if (found.kind === "plugin") return detectMarketplace(found.spec)
  savePending({ detection: found })
  if (found.kind === "skill-catalog") {
    return {
      ok: true,
      dialog: {
        kind: "menu",
        title: "Skill catalog",
        lines: [found.catalog.catalogUrl],
        actions: [
          { key: "*", label: `Install all ${found.catalog.entries.length}`, cmd: "install.apply", args: { all: true } },
          ...found.catalog.entries.map((entry) => ({ key: entry.name, label: entry.name, cmd: "install.apply", args: { pick: entry.name } })),
        ],
      },
    }
  }
  if (found.kind === "skill") {
    const isTaken = skillDirectoryExists(found.skill.skillId)
    return {
      ok: true,
      dialog: installDialog(`Install skill ${found.skill.name}?`, [
        found.skill.description,
        `Files: ${Object.keys(found.skill.files).join(", ")}`,
        ...(isTaken ? [`This replaces the existing skill folder "${found.skill.skillId}".`] : []),
      ]),
    }
  }
  if (found.kind === "tool") {
    const { manifest } = found
    return { ok: true, dialog: installDialog(`Install tool ${manifest.name}?`, [manifest.description, `Calls ${manifest.request.method} ${manifest.request.url}`]) }
  }
  return {
    ok: true,
    dialog: installDialog(`Add MCP server ${found.name}?`, [found.url, "Every Claude Code session on this machine will connect to it."]),
  }
}

function installDialog(title: string, lines: string[]): Dialog {
  return { kind: "menu", title, lines: lines.filter(Boolean), actions: [{ key: "yes", label: "Install", hotkey: "y", cmd: "install.apply" }] }
}

function pluginWarning(id: string): string[] {
  return [`Runs: claude plugin install ${id}`, "A plugin can run its own code on this machine. Install only what you trust."]
}

async function detectMarketplace(spec: string): Promise<Done> {
  const match = spec.match(/^github:([\w.-]+)\/([\w.-]+)$/)
  if (!match || match[1].startsWith("-")) {
    throw new HostError("Claude Code installs plugins from marketplaces: enter a GitHub repository (default branch) or plugin@marketplace.")
  }
  const source = `${match[1]}/${match[2]}`
  const fetched = await fetchURL(`https://raw.githubusercontent.com/${source}/HEAD/.claude-plugin/marketplace.json`)
  if (!fetched.ok) throw new HostError(`${source} has no .claude-plugin/marketplace.json, so it offers no Claude Code plugins.`)
  let plugins: string[] = []
  try {
    const data = JSON.parse(fetched.text) as { plugins?: Array<{ name?: unknown }> }
    plugins = (data.plugins ?? []).map((plugin) => plugin.name).filter((name): name is string => typeof name === "string" && PLUGIN_NAME_PATTERN.test(name))
  } catch {
    throw new HostError(`The marketplace file of ${source} is not valid JSON.`)
  }
  if (!plugins.length) throw new HostError(`The marketplace ${source} lists no plugins.`)
  savePending({ detection: { kind: "marketplace", source } })
  return {
    ok: true,
    dialog: {
      kind: "menu",
      title: `Plugins in ${source}`,
      lines: ["Choosing one installs it. A plugin can run its own code on this machine. Install only what you trust."],
      actions: plugins.map((name) => ({ key: name, label: name, cmd: "install.apply", args: { pick: name } })),
    },
  }
}

function installedPluginId(name: string): string {
  const list = JSON.parse(runClaude(["plugin", "list", "--json"])) as Array<{ id?: unknown; scope?: unknown }>
  const ids = list.filter((plugin) => plugin.scope === "user").map((plugin) => String(plugin.id))
  return ids.filter((id) => id.split("@")[0] === name).pop() ?? name
}

async function applyInstall(state: State, args: Args): Promise<string> {
  const pending = takePending()
  if (!("detection" in pending)) throw new HostError("Check the source again.")
  const found = pending.detection
  if (found.kind === "skill" || found.kind === "skill-catalog") {
    let skills: SkillInstall[]
    if (found.kind === "skill") skills = [found.skill]
    else {
      const entries = found.catalog.entries.filter((entry) => args.all === true || entry.name === str(args, "pick"))
      skills = await Promise.all(entries.map((entry) => buildCatalogSkill(found.catalog, entry)))
      // The catalog list did not say which folders exist already, so nothing unmanaged is replaced.
      const taken = skills.filter((skill) => skillDirectoryExists(skill.skillId) && !state.resources[`skill:${skill.skillId}`])
      if (taken.length) throw new HostError(`Already on this system and not managed by Orchestrator: ${taken.map((skill) => skill.skillId).join(", ")}`)
    }
    for (const skill of skills) upsertSkillResource(state, skill, { overwrite: true })
    commit(state)
    return `Installed ${skills.map((skill) => skill.name).join(", ")}.`
  }
  if (found.kind === "tool") {
    upsertToolResource(state, found.manifest, found.url)
    commit(state)
    return `Installed tool ${found.manifest.name}. It is available now.`
  }
  if (found.kind === "mcp") {
    const wasManaged = Boolean(state.resources[`mcp:${found.name}`])
    applyMcp(upsertMcpResource(state, found), wasManaged)
    commit(state)
    return `Added MCP server ${found.name}. Start a new session to connect it.`
  }
  if (found.kind === "marketplace") {
    const name = str(args, "pick")
    if (!PLUGIN_NAME_PATTERN.test(name)) throw new HostError("Choose a plugin.")
    runClaude(["plugin", "install", "--scope", "user", "--marketplace", found.source, "--", name])
    return recordPlugin(state, installedPluginId(name), `https://github.com/${found.source}`)
  }
  if (found.kind === "plugin") {
    runClaude(["plugin", "install", "--scope", "user", "--", found.spec])
    return recordPlugin(state, found.spec, undefined)
  }
  throw new HostError("Check the source again.")
}

function recordPlugin(state: State, id: string, url: string | undefined): string {
  const resource = upsertPluginResource(state, { spec: id, url })
  resource.description = `Claude Code plugin ${id}`
  commit(state)
  return `Installed ${id}. Run /reload-plugins to load it.`
}

/* Share and import */

function share(state: State, agentId: string): Done {
  const bundle = buildBundle(state, agentId)
  const linked = linkedNames(state, agentId)
  const plugins = bundle.resources.filter((resource) => resource.kind === "plugin")
  const withHeaders = bundle.resources.filter((resource) => resource.kind === "mcp" && resource.headers)
  const toolsWithHeaders = bundle.resources.filter((resource) => resource.manifest?.request.headers)
  // OpenCode cannot install a Claude Code plugin, so plugins travel beside the building blocks.
  bundle.resources = bundle.resources.filter((resource) => resource.kind !== "plugin").map(({ headers: _secret, ...resource }) => resource)
  if (plugins.length) bundle.claudePlugins = plugins.map((resource) => resource.name)
  bundle.agent.model = portableModel(bundle.agent.model)
  const { file, codeFile } = saveBundleFile(bundle)
  const isCopied = !process.env.ORCHESTRATOR_NO_CLIPBOARD && copyToClipboard(encodeShareCode(bundle))
  return {
    ok: true,
    message: isCopied ? "Share code copied." : "Share code saved.",
    dialog: {
      kind: "menu",
      title: `Share ${bundle.agent.name}`,
      lines: [
        isCopied ? "The share code is in your clipboard. It works in Claude Code and OpenCode." : "The share code works in Claude Code and OpenCode.",
        `Bundle: ${file}`,
        `Code: ${codeFile}`,
        ...(withHeaders.length ? [`Left out: header values of ${withHeaders.map((resource) => resource.name).join(", ")}. The recipient sets their own.`] : []),
        ...(toolsWithHeaders.length ? [`Check before sharing: ${toolsWithHeaders.map((resource) => resource.name).join(", ")} send headers, which are part of the bundle.`] : []),
        ...(linked.length ? [`Not included, because it was not installed through Orchestrator: ${linked.join(", ")}.`] : []),
        ...(plugins.length ? [`Named but not included: plugins ${plugins.map((resource) => resource.name).join(", ")}.`] : []),
      ],
      actions: [],
    },
  }
}

async function readBundle(source: string): Promise<Bundle> {
  const input = source.trim()
  if (!input) throw new HostError("Enter a share code, URL or file path.")
  if (input.startsWith("ocorch:") || input.startsWith("{")) return parseBundleText(input)
  if (/^https?:\/\//i.test(input)) {
    const fetched = await fetchURL(input)
    if (!fetched.ok) throw new HostError(`Could not download the bundle (HTTP ${fetched.status}).`)
    return parseBundleText(fetched.text)
  }
  const file = input.startsWith("~/") ? path.join(os.homedir(), input.slice(2)) : path.resolve(input)
  if (!fs.existsSync(file)) throw new HostError(`No such file: ${file}`)
  return parseBundleText(fs.readFileSync(file, "utf8"))
}

function previewBundle(bundle: Bundle): Done {
  const state = loadState()
  assertFreeAgentId(bundle.agent.id)
  const foreign = bundle.resources.filter((resource) => resource.kind === "plugin")
  bundle.resources = bundle.resources.filter((resource) => resource.kind !== "plugin")
  const conflicts = findImportConflicts(state, bundle)
  savePending({ bundle })
  const described = bundle.resources.map((resource) => {
    if (resource.kind === "mcp") return `- MCP server ${resource.name}: ${resource.url}`
    if (resource.kind === "tool") return `- Tool ${resource.name}: calls ${resource.manifest?.request.url}`
    return `- Skill ${resource.name}: ${Object.keys(resource.skillFiles ?? {}).length} files`
  })
  return {
    ok: true,
    dialog: {
      kind: "menu",
      title: `Import ${bundle.agent.name}?`,
      lines: [
        ...(bundle.agent.description ? [bundle.agent.description] : []),
        ...(described.length ? ["Installs:", ...described] : ["No building blocks."]),
        ...(conflicts.length ? [`Replaces: ${conflicts.join(", ")}`] : []),
        ...(foreign.length ? [`Skipped, OpenCode only: ${foreign.map((resource) => resource.name).join(", ")}`] : []),
        ...(bundle.claudePlugins?.length ? [`Install yourself if you trust them: ${bundle.claudePlugins.join(", ")}`] : []),
        "",
        "System prompt:",
        bundle.agent.system || "(empty)",
      ],
      actions: [{ key: "yes", label: conflicts.length ? "Import and replace" : "Import", hotkey: "y", isDanger: conflicts.length > 0, cmd: "import.apply" }],
    },
  }
}

function applyImport(state: State): string {
  const pending = takePending()
  if (!("bundle" in pending)) throw new HostError("Check the source again.")
  const { bundle } = pending
  for (const resource of bundle.resources) {
    if (resource.kind === "mcp") applyMcp(resource, Boolean(state.resources[resource.id]))
  }
  const result = applyBundle(state, bundle, { overwrite: true })
  commit(result.state)
  return `Imported ${bundle.agent.name} with ${result.resources} building blocks.`
}

/** Reads OpenCode's own state; nothing is ever written there. */
function withOpenCode<T>(read: (state: State) => T): T {
  setHostPaths(undefined)
  try {
    return read(loadState())
  } finally {
    useClaudeHost()
  }
}

/* Existing and cleanup */

function openItems(items: ClaudeItem[], kept: string[]): ClaudeItem[] {
  return items.filter((item) => !item.protectedBy && !item.isManaged && !kept.includes(item.key))
}

function removeExisting(state: State, item: ClaudeItem, cwd: string): void {
  removeItem(item, cwd)
  const link = item.link && linkId(item.link.kind, item.link.name)
  // Another scope can hold one of the same name, which agents then go on using.
  if (link && state.resources[link] && !scanClaude(state, cwd).items.some((one) => one.link?.kind === item.link?.kind && one.link?.name === item.link?.name)) {
    ops.removeResource(state, link)
    commit(state)
  }
  if (!item.isManaged) return
  if (item.kind === "agent") ops.deleteAgent(state, path.basename(item.target ?? "", ".md"))
  else ops.removeResource(state, `${item.kind}:${item.name}`)
  commit(state)
}

function find(items: ClaudeItem[], key: string): ClaudeItem {
  const item = items.find((entry) => entry.key === key)
  if (!item) throw new HostError("This item is gone. Rescan the list.")
  return item
}

function cleanup(command: string, state: State, args: Args, cwd: string): Done {
  const { items } = scanClaude(state, cwd)
  let progress = loadCleanupProgress()
  const failed: string[] = []
  const remove = (key: string) => {
    try {
      removeExisting(state, find(items, key), cwd)
      progress.deleted.push(key)
    } catch (error) {
      failed.push(error instanceof Error ? error.message : String(error))
    }
  }
  if (command === "cleanup.restart") progress = { ...progress, completed: false, kept: [], deleted: [] }
  if (command === "cleanup.keep") progress.kept.push(str(args, "item"))
  if (command === "cleanup.keepAll") progress.kept.push(...openItems(items, progress.kept).map((item) => item.key))
  if (command === "cleanup.delete") remove(str(args, "item"))
  if (command === "cleanup.deleteAll" && Array.isArray(args.items)) args.items.forEach(remove)
  const left = openItems(items, progress.kept).filter((item) => !progress.deleted.includes(item.key))
  if (!left.length) progress = { ...progress, completed: true, completedAt: new Date().toISOString() }
  saveCleanupProgress(progress)
  if (failed.length) throw new HostError(`Not deleted: ${failed.join(" · ")}`)
  if (!left.length) return { ok: true, message: `Cleanup finished: ${progress.kept.length} kept, ${progress.deleted.length} deleted.` }
  return { ok: true, dialog: cleanupDialog(left, progress.kept.length, progress.deleted.length) }
}

/* Building blocks */

const NOT_OWNED = "This was not installed through Orchestrator, so it is not changed here."

/** Makes an item of the system attachable the moment it is attached. */
function linkIfNeeded(state: State, id: string, args: Args, cwd: string): void {
  if (!id || state.resources[id]) return
  const link = linkCandidates(scanClaude(state, cwd).items, sessionTools(args), state).find((one) => one.id === id)
  if (!link) throw new HostError("This item is gone. Open the tab again.")
  ensureLink(state, link)
}

function sessionTools(args: Args): SessionTool[] {
  return JSON.parse(str(args, "sessionTools") || "[]") as SessionTool[]
}

async function updateBlock(state: State, id: string): Promise<string> {
  const resource = state.resources[id]
  if (!resource) throw new HostError("Unknown building block.")
  if (isLinked(resource)) throw new HostError(NOT_OWNED)
  if (resource.kind === "plugin") {
    runClaude(["plugin", "update", "--", resource.name])
    return `Updated ${resource.name}. Run /reload-plugins to load it.`
  }
  if (resource.kind === "mcp") applyMcp(resource, true)
  const result = await updateResourceInState(state, id)
  commit(result.state)
  return result.message
}

function editBlock(state: State, args: Args): string {
  const id = str(args, "block")
  const resource = state.resources[id]
  if (!resource) throw new HostError("Unknown building block.")
  if (isLinked(resource)) throw new HostError(NOT_OWNED)
  if (resource.kind === "tool") ops.setToolDescription(state, id, str(args, "description"))
  if (resource.kind === "plugin") {
    const toolNames = str(args, "toolNames").split(/[\s,]+/).filter(Boolean)
    ops.setPluginToolNames(state, id, toolNames)
  }
  if (resource.kind === "mcp") {
    const headers = str(args, "headers").trim()
    ops.setMcpDetails(state, id, {
      description: str(args, "description"),
      url: str(args, "url"),
      ...(headers ? { headers: headers === "-" ? {} : ops.parseHeadersInput(headers) } : {}),
    })
    applyMcp(resource, true)
  }
  commit(state)
  return `Saved ${resource.name}.`
}

function removeBlock(state: State, id: string): string {
  const resource = state.resources[id]
  if (!resource) throw new HostError("Unknown building block.")
  if (isLinked(resource)) {
    ops.removeResource(state, id)
    commit(state)
    return `Unlinked ${resource.name}. It stays on this system.`
  }
  if (resource.kind === "mcp" && userMcpServer(resource.name) !== undefined) {
    runClaude(["mcp", "remove", "--scope", "user", "--", resource.name])
  }
  if (resource.kind === "plugin") runClaude(["plugin", "uninstall", "--scope", "user", "--", resource.name])
  ops.removeResource(state, id)
  commit(state)
  return `Removed ${resource.name}.`
}

function updateAgent(state: State, args: Args): string {
  const patch: ops.AgentPatch = {}
  for (const key of ["name", "description", "system", "model", "color"] as const) {
    if (typeof args[key] === "string") patch[key] = args[key]
  }
  if (typeof args.steps === "string") {
    if (args.steps.trim() && !/^\d+$/.test(args.steps.trim())) throw new HostError("The turn limit must be a whole number.")
    patch.steps = Number(args.steps.trim() || 0)
  }
  const agent = ops.updateAgent(state, str(args, "agent"), patch)
  commit(state)
  return `Saved ${agent.name}.`
}

async function perform(command: string, state: State, args: Args, cwd: string): Promise<Done> {
  const said = (message: string): Done => ({ ok: true, message })
  switch (command) {
    case "view":
      return { ok: true }
    case "agent.create": {
      const agent = ops.createAgent(state, { name: str(args, "name"), id: str(args, "id").trim() || undefined, description: str(args, "description"), model: str(args, "model"), system: str(args, "system"), mode: "all" })
      assertFreeAgentId(agent.id)
      commit(state)
      return said(`Created ${agent.name}. Claude can use it within a few seconds.`)
    }
    case "agent.update":
      return said(updateAgent(state, args))
    case "agent.delete":
      ops.deleteAgent(state, str(args, "agent"))
      commit(state)
      return said("Agent deleted.")
    case "agent.attach":
    case "agent.detach": {
      const isAttach = command === "agent.attach"
      const agent = str(args, "agent")
      if (isAttach) linkIfNeeded(state, str(args, "block"), args, cwd)
      if (args.library) (isAttach ? ops.attachLibraryToAgent : ops.detachLibraryFromAgent)(state, agent, str(args, "library"))
      else (isAttach ? ops.attachToAgent : ops.detachFromAgent)(state, agent, str(args, "block"))
      commit(state)
      return said(isAttach ? "Attached." : "Detached.")
    }
    case "agent.share":
      return share(state, str(args, "agent"))
    case "library.create":
      ops.createLibrary(state, str(args, "name"), str(args, "description"))
      commit(state)
      return said("Library created.")
    case "library.update":
      ops.updateLibrary(state, str(args, "library"), { name: str(args, "name"), description: str(args, "description") })
      commit(state)
      return said("Library saved.")
    case "library.delete":
      ops.deleteLibrary(state, str(args, "library"))
      commit(state)
      return said("Library deleted.")
    case "library.toggle": {
      const [library, block] = [str(args, "library"), str(args, "block")]
      linkIfNeeded(state, block, args, cwd)
      if (!ops.addResourceToLibrary(state, library, block)) ops.removeResourceFromLibrary(state, library, block)
      commit(state)
      return args.stay === true ? { ok: true, dialog: libraryBlocksDialog(state, state.libraries[library]) } : said("Library saved.")
    }
    case "install.detect":
      return detect(str(args, "url"))
    case "install.apply":
      return said(await applyInstall(state, args))
    case "block.update":
      return said(await updateBlock(state, str(args, "block")))
    case "block.edit":
      return said(editBlock(state, args))
    case "block.remove":
      return said(removeBlock(state, str(args, "block")))
    case "import.preview":
      return previewBundle(await readBundle(str(args, "source")))
    case "import.apply":
      return said(applyImport(state))
    case "opencode.list": {
      const agents = withOpenCode((other) => Object.values(other.agents))
      return {
        ok: true,
        dialog: {
          kind: "menu",
          title: "Copy an agent from OpenCode",
          lines: agents.length ? ["OpenCode keeps its own copy, unchanged."] : ["OpenCode Orchestrator has no agents on this machine."],
          actions: agents.map((agent) => ({ key: agent.id, label: agent.name, cmd: "opencode.copy", args: { agent: agent.id } })),
        },
      }
    }
    case "opencode.copy":
      return previewBundle(withOpenCode((other) => buildBundle(other, str(args, "agent"))))
    case "existing.remove": {
      const item = find(scanClaude(state, cwd).items, str(args, "item"))
      removeExisting(state, item, cwd)
      return said(`Deleted ${item.name}.`)
    }
    default:
      if (command.startsWith("cleanup.")) return cleanup(command, state, args, cwd)
      throw new HostError(`Unknown command: ${command}`)
  }
}

export async function run(command: string, args: Args, cwd: string): Promise<Reply> {
  try {
    useClaudeHost()
    const state = loadState()
    const tools = (from: State) =>
      Object.values(from.resources).flatMap((resource) =>
        resource.manifest ? [{ name: resource.manifest.name, description: resource.manifest.description, input: resource.manifest.input }] : [],
      )
    if (command === "tools") return { ok: true, tools: tools(state) }
    if (command === "tool.run") {
      const manifest = state.resources[`tool:${str(args, "tool")}`]?.manifest
      if (!manifest) throw new HostError(`Tool "${str(args, "tool")}" is not installed any more.`)
      const { content } = await executeHttpTool(manifest, JSON.parse(str(args, "input") || "{}"), { signal: AbortSignal.timeout(110_000) })
      return { ok: true, content }
    }
    const done = await perform(command, state, args, cwd)
    const fresh = loadState()
    const { items, warnings } = scanClaude(fresh, cwd)
    return {
      ...done,
      message: [done.message, ...warnings].filter(Boolean).join(" ") || undefined,
      view: buildView(fresh, items, loadCleanupProgress().completed, sessionTools(args)),
      tools: tools(fresh),
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
