import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type ResourceKind = "skill" | "tool" | "mcp" | "plugin"
export type AgentMode = "primary" | "subagent" | "all"
export type PermissionEffect = "allow" | "deny" | "ask"

export interface PermissionRule {
  action: string
  resource: string
  effect: PermissionEffect
}

export interface SkillSource {
  type: "skill-md" | "skill-catalog"
  /** URL the user originally supplied (catalog URL or raw markdown URL). */
  url: string
  /** Files that belong to the skill, relative to the skill directory. */
  files: string[]
  /** Catalog entry name when installed from an index.json catalog. */
  entryName?: string
}

export interface ToolRequest {
  method?: string
  url: string
  query?: Record<string, string>
  headers?: Record<string, string>
  body?: unknown
}

export interface ToolManifest {
  name: string
  description: string
  version?: string
  input: Record<string, unknown>
  request: ToolRequest
}

export interface Resource {
  /** Stable id, e.g. skill:git-release, tool:weather, mcp:context7, plugin:<spec>. */
  id: string
  kind: ResourceKind
  /** Display name / tool name / MCP server name. */
  name: string
  description?: string
  version?: string
  originUrl?: string
  installedAt: string
  updatedAt: string

  // skill
  skillId?: string
  source?: SkillSource

  // tool (custom HTTP tool manifest)
  manifest?: ToolManifest

  // mcp (remote server)
  url?: string
  headers?: Record<string, string>

  // plugin (OpenCode plugin package installed through the OpenCode CLI)
  spec?: string
  toolNames?: string[]
}

export interface AgentDef {
  id: string
  name: string
  description: string
  mode: AgentMode
  system: string
  /** "provider/model" with an optional "#variant". Empty means inherit the model. */
  model?: string
  color?: string
  steps?: number
  hidden?: boolean
  /** Directly attached resource ids. */
  attached: string[]
  /** Attached library ids. */
  libraries: string[]
  createdAt: string
  updatedAt: string
}

export interface Library {
  id: string
  name: string
  description: string
  resourceIds: string[]
  createdAt: string
  updatedAt: string
}

export interface State {
  version: number
  agents: Record<string, AgentDef>
  resources: Record<string, Resource>
  libraries: Record<string, Library>
}

export const STATE_VERSION = 1

/** Agent ids that OpenCode already uses for built-ins. */
export const RESERVED_AGENT_IDS = new Set([
  "build",
  "plan",
  "general",
  "explore",
  "compaction",
  "summary",
  "title",
])

export function nowIso(): string {
  return new Date().toISOString()
}

export function opencodeConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  const base = xdg ? xdg : path.join(os.homedir(), ".config")
  return path.join(base, "opencode")
}

/** Where a host other than OpenCode keeps its data. */
export interface HostPaths {
  orchestratorDir: string
  skillsDir: string
}

let hostPaths: HostPaths | undefined

/** Points state, shares and skills at another host. Never called in OpenCode, whose paths are the default. */
export function setHostPaths(paths: HostPaths | undefined): void {
  hostPaths = paths
}

export function orchestratorDir(): string {
  return hostPaths?.orchestratorDir ?? path.join(opencodeConfigDir(), "orchestrator")
}

export function statePath(): string {
  return path.join(orchestratorDir(), "state.json")
}

export function skillsDir(): string {
  return hostPaths?.skillsDir ?? path.join(opencodeConfigDir(), "skills")
}

export function sharesDir(): string {
  return path.join(orchestratorDir(), "shares")
}

export function emptyState(): State {
  return { version: STATE_VERSION, agents: {}, resources: {}, libraries: {} }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function normalizeState(raw: unknown): State {
  const state = emptyState()
  if (!isObject(raw)) return state

  if (isObject(raw.agents)) {
    for (const [id, value] of Object.entries(raw.agents)) {
      if (!isObject(value)) continue
      const mode: AgentMode =
        value.mode === "subagent" || value.mode === "all" || value.mode === "primary" ? value.mode : "primary"
      state.agents[id] = {
        id,
        name: typeof value.name === "string" && value.name.trim() ? value.name : id,
        description: typeof value.description === "string" ? value.description : "",
        mode,
        system: typeof value.system === "string" ? value.system : "",
        model: typeof value.model === "string" && value.model.trim() ? value.model.trim() : undefined,
        color: typeof value.color === "string" && value.color.trim() ? value.color.trim() : undefined,
        steps: typeof value.steps === "number" && value.steps > 0 ? Math.floor(value.steps) : undefined,
        hidden: value.hidden === true ? true : undefined,
        attached: Array.isArray(value.attached) ? value.attached.filter((v): v is string => typeof v === "string") : [],
        libraries: Array.isArray(value.libraries)
          ? value.libraries.filter((v): v is string => typeof v === "string")
          : [],
        createdAt: typeof value.createdAt === "string" ? value.createdAt : nowIso(),
        updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : nowIso(),
      }
    }
  }

  if (isObject(raw.resources)) {
    for (const [id, value] of Object.entries(raw.resources)) {
      if (!isObject(value)) continue
      const kind = value.kind
      if (kind !== "skill" && kind !== "tool" && kind !== "mcp" && kind !== "plugin") continue
      const resource: Resource = {
        id,
        kind,
        name: typeof value.name === "string" && value.name ? value.name : id,
        description: typeof value.description === "string" ? value.description : undefined,
        version: typeof value.version === "string" || typeof value.version === "number" ? String(value.version) : undefined,
        originUrl: typeof value.originUrl === "string" ? value.originUrl : undefined,
        installedAt: typeof value.installedAt === "string" ? value.installedAt : nowIso(),
        updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : nowIso(),
        skillId: typeof value.skillId === "string" ? value.skillId : undefined,
        source: isObject(value.source)
          ? {
              type: value.source.type === "skill-catalog" ? "skill-catalog" : "skill-md",
              url: typeof value.source.url === "string" ? value.source.url : "",
              files: Array.isArray(value.source.files)
                ? value.source.files.filter((v): v is string => typeof v === "string")
                : [],
              entryName: typeof value.source.entryName === "string" ? value.source.entryName : undefined,
            }
          : undefined,
        manifest: isObject(value.manifest) ? (value.manifest as unknown as ToolManifest) : undefined,
        url: typeof value.url === "string" ? value.url : undefined,
        headers: isObject(value.headers)
          ? Object.fromEntries(
              Object.entries(value.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
            )
          : undefined,
        spec: typeof value.spec === "string" ? value.spec : undefined,
        toolNames: Array.isArray(value.toolNames)
          ? value.toolNames.filter((v): v is string => typeof v === "string")
          : undefined,
      }
      state.resources[id] = resource
    }
  }

  if (isObject(raw.libraries)) {
    for (const [id, value] of Object.entries(raw.libraries)) {
      if (!isObject(value)) continue
      state.libraries[id] = {
        id,
        name: typeof value.name === "string" && value.name ? value.name : id,
        description: typeof value.description === "string" ? value.description : "",
        resourceIds: Array.isArray(value.resourceIds)
          ? value.resourceIds.filter((v): v is string => typeof v === "string")
          : [],
        createdAt: typeof value.createdAt === "string" ? value.createdAt : nowIso(),
        updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : nowIso(),
      }
    }
  }

  return state
}

export function loadState(): State {
  try {
    const raw = fs.readFileSync(statePath(), "utf8")
    return normalizeState(JSON.parse(raw))
  } catch {
    return emptyState()
  }
}

/** Reads the raw state file for change detection. Returns undefined when the file does not exist. */
export function readStateRaw(): string | undefined {
  try {
    return fs.readFileSync(statePath(), "utf8")
  } catch {
    return undefined
  }
}

export function saveState(state: State): void {
  const dir = orchestratorDir()
  fs.mkdirSync(dir, { recursive: true })
  const target = statePath()
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 })
  fs.renameSync(tmp, target)
}

export function slugify(input: string, fallback = "item"): string {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return slug || fallback
}

/** Normalizes names the same way OpenCode normalizes MCP server names for tool ids. */
export function normalizeMcpToolPart(input: string): string {
  return input.replace(/[^A-Za-z0-9_-]/g, "_")
}

export function normalizeResourceName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
}

export function toolPermissionAction(toolName: string): string {
  return `orch_tool_${normalizeMcpToolPart(toolName)}`
}

export function cloneState(state: State): State {
  return JSON.parse(JSON.stringify(state)) as State
}
