import fs from "node:fs"
import path from "node:path"
import { parseFrontmatter, prettyPath } from "../shared/existing.ts"
import { nowIso, orchestratorDir, type State } from "../shared/state.ts"
import { PLUGIN_NAME, isManaged } from "./agents.ts"
import { HostError, claudeDir, claudeJsonPath, readJson, readText, runClaude, writeAtomic } from "./host.ts"

export interface ClaudeItem {
  key: string
  kind: "agent" | "skill" | "command" | "mcp" | "plugin"
  name: string
  scope: string
  detail: string[]
  /** Created through Orchestrator. */
  isManaged: boolean
  /** Why it cannot be deleted here. */
  protectedBy?: string
  /** File or folder to move to the trash (agents, skills, commands). */
  target?: string
  /** Directory the claude CLI has to run in for this scope. */
  cwd?: string
}

const MAX_PROMPT = 6000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function listDir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return []
  }
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function markdownFiles(dir: string, prefix = ""): string[] {
  return listDir(dir).flatMap((entry) => {
    if (entry.name.startsWith(".")) return []
    const rel = path.join(prefix, entry.name)
    if (entry.isDirectory()) return markdownFiles(path.join(dir, entry.name), rel)
    return entry.name.endsWith(".md") ? [rel] : []
  })
}

/** cwd and its parents, without the home folder: its .claude is the user scope. */
function projectDirs(cwd: string): string[] {
  const dirs: string[] = []
  const user = path.resolve(claudeDir())
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (path.join(dir, ".claude") !== user) dirs.push(dir)
    if (path.dirname(dir) === dir) return dirs
  }
}

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join(", ")
  if (isRecord(value)) return Object.keys(value).join(", ")
  return value === undefined || value === null ? "" : String(value)
}

function scanMarkdown(kind: "agent" | "command", root: string, scope: string): ClaudeItem[] {
  return markdownFiles(root).map((rel) => {
    const file = path.join(root, rel)
    const raw = readText(file) ?? ""
    const { data, body } = parseFrontmatter(raw)
    const name = (kind === "agent" && text(data.name)) || rel.replace(/\.md$/, "").split(path.sep).join(":")
    const detail = [`${prettyPath(file)} (${scope})`]
    if (data.description) detail.push(text(data.description))
    if (kind === "agent") {
      detail.push("", `Tools: ${text(data.tools) || "all (inherited)"}`)
      if (data.disallowedTools) detail.push(`Denied tools: ${text(data.disallowedTools)}`)
      if (data.skills) detail.push(`Skills: ${text(data.skills)}`)
      if (data.mcpServers) {
        const servers = Array.isArray(data.mcpServers) ? data.mcpServers : [data.mcpServers]
        detail.push(`MCP servers: ${servers.map(text).join(", ")}`)
      }
      detail.push(`Model: ${text(data.model) || "inherited"}`)
    }
    const prompt = body.trim()
    detail.push("", kind === "agent" ? "System prompt:" : "Prompt:", prompt.slice(0, MAX_PROMPT) || "(empty)")
    if (prompt.length > MAX_PROMPT) detail.push(`… ${prompt.length - MAX_PROMPT} more characters in the file`)
    return { key: `${kind}:${file}`, kind, name, scope, detail, target: file, isManaged: kind === "agent" && isManaged(raw) }
  })
}

function scanSkills(root: string, scope: string, state: State): ClaudeItem[] {
  const managed = new Set(Object.values(state.resources).map((resource) => resource.skillId))
  return listDir(root).flatMap((entry): ClaudeItem[] => {
    // "synced" holds skills claude.ai or the organization delivers; a deletion would come back.
    if (entry.name.startsWith(".") || entry.name === "synced") return []
    const dir = path.join(root, entry.name)
    if (!isFile(path.join(dir, "SKILL.md"))) return []
    const { data } = parseFrontmatter(readText(path.join(dir, "SKILL.md")) ?? "")
    const isPlugin = isFile(path.join(dir, ".claude-plugin", "plugin.json"))
    return [
      {
        key: `skill:${dir}`,
        kind: "skill",
        name: entry.name,
        scope,
        target: dir,
        isManaged: scope === "user" && managed.has(entry.name),
        detail: [
          `${prettyPath(dir)} (${scope})${entry.isSymbolicLink() ? " · symlink, only the link is removed" : ""}`,
          ...(isPlugin ? ["Also loads as a plugin."] : []),
          ...(data.description ? ["", text(data.description)] : []),
        ],
      },
    ]
  })
}

/** Names of env variables and headers only: their values are credentials. */
function describeServer(server: Record<string, unknown>): string[] {
  const lines: string[] = []
  if (typeof server.url === "string") lines.push(`${text(server.type) || "http"} · ${server.url.replace(/[?#].*$/, "")}`)
  if (typeof server.command === "string") {
    const count = Array.isArray(server.args) ? server.args.length : 0
    lines.push(`stdio · ${server.command}${count ? ` (${count} arguments)` : ""}`)
  }
  if (isRecord(server.headers) && Object.keys(server.headers).length) lines.push(`Headers: ${text(server.headers)} (values hidden)`)
  if (isRecord(server.env) && Object.keys(server.env).length) lines.push(`Environment: ${text(server.env)} (values hidden)`)
  return lines
}

function serverSources(cwd: string): Array<{ scope: string; file: string; servers: Record<string, unknown>; cwd?: string }> {
  const sources: Array<{ scope: string; file: string; servers: Record<string, unknown>; cwd?: string }> = []
  const config = readJson(claudeJsonPath())
  if (isRecord(config)) {
    if (isRecord(config.mcpServers)) sources.push({ scope: "user", file: claudeJsonPath(), servers: config.mcpServers })
    const projects = isRecord(config.projects) ? config.projects : {}
    const dir = projectDirs(cwd).find((candidate) => isRecord(projects[candidate]))
    const project = dir ? projects[dir] : undefined
    if (isRecord(project) && isRecord(project.mcpServers)) {
      sources.push({ scope: "local", file: claudeJsonPath(), servers: project.mcpServers, cwd: dir })
    }
  }
  for (const dir of projectDirs(cwd)) {
    const file = path.join(dir, ".mcp.json")
    const data = readJson(file)
    if (isRecord(data) && isRecord(data.mcpServers)) sources.push({ scope: "project", file, servers: data.mcpServers, cwd: dir })
  }
  return sources
}

export function userMcpServer(name: string): unknown {
  const config = readJson(claudeJsonPath())
  return isRecord(config) && isRecord(config.mcpServers) ? config.mcpServers[name] : undefined
}

function scanMcp(cwd: string, state: State): ClaudeItem[] {
  return serverSources(cwd).flatMap((source) =>
    Object.entries(source.servers).map(([name, server]): ClaudeItem => ({
      key: `mcp:${source.scope}:${source.cwd ?? ""}:${name}`,
      kind: "mcp",
      name,
      scope: source.scope,
      cwd: source.cwd,
      isManaged: source.scope === "user" && Boolean(state.resources[`mcp:${name}`]),
      detail: [`${prettyPath(source.file)} (${source.scope})`, ...describeServer(isRecord(server) ? server : {})],
    })),
  )
}

function scanPlugins(cwd: string, state: State): ClaudeItem[] {
  const parsed: unknown = JSON.parse(runClaude(["plugin", "list", "--json"], { cwd }))
  if (!Array.isArray(parsed)) return []
  return parsed.filter(isRecord).map((plugin): ClaudeItem => {
    const id = text(plugin.id)
    const scope = text(plugin.scope) || "user"
    let protectedBy: string | undefined
    if (id.split("@")[0] === PLUGIN_NAME) protectedBy = "This is Orchestrator itself."
    else if (id.endsWith("@builtin")) protectedBy = "Ships with Claude Code."
    else if (plugin.requiredByOrganization || !["user", "project", "local"].includes(scope)) {
      protectedBy = `Scope "${scope}": delivered by your organization, claude.ai or a skills folder, not removable here.`
    }
    return {
      key: `plugin:${scope}:${id}`,
      kind: "plugin",
      name: id,
      scope,
      cwd,
      protectedBy,
      isManaged: Boolean(state.resources[`plugin:${id}`]),
      detail: [
        `Version ${text(plugin.version) || "unknown"} · ${plugin.enabled === false ? "disabled" : "enabled"} · ${scope}`,
        ...(plugin.installPath ? [prettyPath(text(plugin.installPath))] : []),
      ],
    }
  })
}

export function scanClaude(state: State, cwd: string): { items: ClaudeItem[]; warnings: string[] } {
  const warnings: string[] = []
  const user = claudeDir()
  const items = [
    ...scanMarkdown("agent", path.join(user, "agents"), "user"),
    ...scanSkills(path.join(user, "skills"), "user", state),
    ...scanMarkdown("command", path.join(user, "commands"), "user"),
  ]
  for (const dir of projectDirs(cwd)) {
    items.push(
      ...scanMarkdown("agent", path.join(dir, ".claude", "agents"), "project"),
      ...scanSkills(path.join(dir, ".claude", "skills"), "project", state),
      ...scanMarkdown("command", path.join(dir, ".claude", "commands"), "project"),
    )
  }
  items.push(...scanMcp(cwd, state))
  try {
    items.push(...scanPlugins(cwd, state))
  } catch (error) {
    warnings.push(`Plugins could not be listed: ${error instanceof Error ? error.message : String(error)}`)
  }
  return { items, warnings }
}

export function trashDir(): string {
  return path.join(orchestratorDir(), "trash")
}

export function describeRemoval(item: ClaudeItem): string[] {
  if (item.target) return [`Moves ${prettyPath(item.target)}`, `to ${prettyPath(trashDir())}, from where you can restore it.`]
  if (item.kind === "mcp") {
    return [
      `Runs: claude mcp remove ${item.name} --scope ${item.scope}`,
      `Its configuration, credentials included, is kept in ${prettyPath(trashDir())} (readable by you only).`,
    ]
  }
  return [`Runs: claude plugin uninstall ${item.name} --scope ${item.scope}`, "Reinstall it from its marketplace to get it back."]
}

/** Files are moved, never erased. The caller drops matching entries from the Orchestrator state. */
export function removeItem(item: ClaudeItem, cwd: string): void {
  if (item.protectedBy) throw new HostError(item.protectedBy)
  const slot = path.join(trashDir(), `${nowIso().replace(/[:.]/g, "-")}-${item.kind}-${item.name.replace(/[^A-Za-z0-9_-]+/g, "_")}`)
  if (item.target) {
    fs.mkdirSync(slot, { recursive: true })
    const destination = path.join(slot, path.basename(item.target))
    try {
      fs.renameSync(item.target, destination)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
      fs.cpSync(item.target, destination, { recursive: true, verbatimSymlinks: true })
      fs.rmSync(item.target, { recursive: true })
    }
    return
  }
  if (item.kind === "mcp") {
    const source = serverSources(cwd).find((entry) => entry.scope === item.scope && entry.cwd === item.cwd && item.name in entry.servers)
    if (source) writeAtomic(path.join(slot, "mcp.json"), JSON.stringify({ [item.name]: source.servers[item.name] }, null, 2) + "\n")
    runClaude(["mcp", "remove", "--scope", item.scope, "--", item.name], { cwd: item.cwd })
    return
  }
  runClaude(["plugin", "uninstall", "--scope", item.scope, "--", item.name], { cwd: item.cwd })
}
