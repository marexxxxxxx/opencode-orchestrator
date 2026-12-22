import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { isLinked } from "./links.ts"
import { resolveAgentResources } from "./permissions.ts"
import {
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  InstallError,
  readSkillDirectory,
  overwriteSkillFiles,
  skillDirectoryExists,
} from "./install.ts"
import { nowIso, sharesDir, slugify, type AgentDef, type Library, type Resource, type State } from "./state.ts"

export interface BundleResource extends Resource {
  /** Complete skill directory contents (relative path -> text). Present for skill resources. */
  skillFiles?: Record<string, string>
}

export interface Bundle {
  format: typeof BUNDLE_FORMAT
  version: number
  exportedAt: string
  agent: AgentDef
  libraries: Library[]
  resources: BundleResource[]
  /** Claude Code plugins the agent used ("name@marketplace"). Informational; OpenCode ignores them. */
  claudePlugins?: string[]
}

const SHARE_PREFIX = "ocorch:v1:"
const SAFE_SKILL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SAFE_AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/

export function buildBundle(state: State, agentId: string): Bundle {
  const agent = state.agents[agentId]
  if (!agent) throw new InstallError(`Unknown agent: ${agentId}`)
  const libraries = agent.libraries
    .map((id) => state.libraries[id])
    .filter((library): library is Library => Boolean(library))
    .map((library) => ({ ...library, resourceIds: [...library.resourceIds] }))
  const resourceMap = new Map<string, Resource>()
  // Links stay behind: what they point to belongs to someone else and is not Orchestrator's to pass on.
  for (const resource of resolveAgentResources(agent, state)) if (!isLinked(resource)) resourceMap.set(resource.id, resource)
  const resources: BundleResource[] = []
  for (const resource of resourceMap.values()) {
    const copy: BundleResource = JSON.parse(JSON.stringify(resource)) as BundleResource
    if (resource.kind === "skill" && resource.skillId) {
      const files = readSkillDirectory(resource.skillId)
      if (!files["SKILL.md"]) {
        throw new InstallError(
          `Skill "${resource.name}" has no SKILL.md at ${path.join("skills", resource.skillId)}. Fix it before sharing.`,
        )
      }
      copy.skillFiles = files
    }
    resources.push(copy)
  }
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: nowIso(),
    agent: JSON.parse(JSON.stringify(agent)) as AgentDef,
    libraries,
    resources,
  }
}

/** Names of what an agent uses but its bundle leaves out. */
export function linkedNames(state: State, agentId: string): string[] {
  const agent = state.agents[agentId]
  return agent ? resolveAgentResources(agent, state).filter(isLinked).map((resource) => resource.name) : []
}

export function validateBundle(raw: unknown): Bundle {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InstallError("Bundle must be a JSON object.")
  const record = raw as Record<string, unknown>
  if (record.format !== BUNDLE_FORMAT) {
    throw new InstallError(`Not an orchestrator bundle (expected format "${BUNDLE_FORMAT}").`)
  }
  if (typeof record.version !== "number" || record.version > BUNDLE_VERSION) {
    throw new InstallError("This bundle was created by a newer orchestrator version.")
  }
  if (!record.agent || typeof record.agent !== "object" || Array.isArray(record.agent)) {
    throw new InstallError("Bundle has no agent definition.")
  }
  const agentRaw = record.agent as Record<string, unknown>
  if (typeof agentRaw.id !== "string" || !SAFE_AGENT_ID.test(agentRaw.id)) {
    throw new InstallError("Bundle agent id is missing or invalid.")
  }
  const resources: BundleResource[] = []
  if (!Array.isArray(record.resources)) throw new InstallError("Bundle has no resources array.")
  for (const rawResource of record.resources) {
    if (!rawResource || typeof rawResource !== "object" || Array.isArray(rawResource)) continue
    const res = rawResource as Record<string, unknown>
    const kind = res.kind
    if (kind !== "skill" && kind !== "tool" && kind !== "mcp" && kind !== "plugin") continue
    if (typeof res.id !== "string" || !res.id.startsWith(`${kind}:`)) {
      throw new InstallError(`Bundle resource has an invalid id for kind ${kind}.`)
    }
    if (isLinked({ id: res.id, kind })) continue
    const resource: BundleResource = {
      ...(res as unknown as BundleResource),
      installedAt: typeof res.installedAt === "string" ? res.installedAt : nowIso(),
      updatedAt: typeof res.updatedAt === "string" ? res.updatedAt : nowIso(),
    }
    if (resource.kind === "skill") {
      if (typeof resource.skillId !== "string" || !SAFE_SKILL_ID.test(resource.skillId)) {
        throw new InstallError(`Bundle skill "${String(res.name ?? res.id)}" has an invalid skill id.`)
      }
      if (resource.skillFiles && (typeof resource.skillFiles !== "object" || Array.isArray(resource.skillFiles))) {
        throw new InstallError(`Bundle skill "${resource.skillId}" has invalid files.`)
      }
      if (resource.skillFiles) {
        let hasMain = false
        for (const [file, content] of Object.entries(resource.skillFiles)) {
          if (typeof content !== "string") throw new InstallError(`Bundle skill "${resource.skillId}" has non-text file content.`)
          const normalized = file.replace(/\\/g, "/")
          if (normalized.startsWith("/") || normalized.split("/").some((part) => part === ".." || part === "" || part === ".")) {
            throw new InstallError(`Bundle skill "${resource.skillId}" contains an unsafe file path: ${file}`)
          }
          if (normalized === "SKILL.md") hasMain = true
        }
        if (!hasMain) throw new InstallError(`Bundle skill "${resource.skillId}" is missing SKILL.md.`)
      }
    }
    if (resource.kind === "tool") {
      if (!resource.manifest || typeof resource.manifest !== "object") {
        throw new InstallError(`Bundle tool "${resource.id}" has no manifest.`)
      }
    }
    if (resource.kind === "mcp") {
      if (typeof resource.url !== "string" || !/^https?:\/\//i.test(resource.url)) {
        throw new InstallError(`Bundle MCP server "${resource.id}" has no valid URL.`)
      }
    }
    if (resource.kind === "plugin" && typeof resource.spec !== "string") {
      throw new InstallError(`Bundle plugin "${resource.id}" has no package spec.`)
    }
    resources.push(resource)
  }
  const libraries: Library[] = []
  if (Array.isArray(record.libraries)) {
    for (const rawLibrary of record.libraries) {
      if (!rawLibrary || typeof rawLibrary !== "object" || Array.isArray(rawLibrary)) continue
      const lib = rawLibrary as Record<string, unknown>
      if (typeof lib.id !== "string" || !lib.id.trim()) continue
      libraries.push({
        id: slugify(lib.id, "library"),
        name: typeof lib.name === "string" && lib.name ? lib.name : lib.id,
        description: typeof lib.description === "string" ? lib.description : "",
        resourceIds: Array.isArray(lib.resourceIds)
          ? lib.resourceIds.filter((value): value is string => typeof value === "string")
          : [],
        createdAt: typeof lib.createdAt === "string" ? lib.createdAt : nowIso(),
        updatedAt: typeof lib.updatedAt === "string" ? lib.updatedAt : nowIso(),
      })
    }
  }
  const agent: AgentDef = {
    id: agentRaw.id,
    name: typeof agentRaw.name === "string" && agentRaw.name.trim() ? agentRaw.name : agentRaw.id,
    description: typeof agentRaw.description === "string" ? agentRaw.description : "",
    mode: agentRaw.mode === "subagent" || agentRaw.mode === "all" || agentRaw.mode === "primary" ? agentRaw.mode : "primary",
    system: typeof agentRaw.system === "string" ? agentRaw.system : "",
    model: typeof agentRaw.model === "string" && agentRaw.model.trim() ? agentRaw.model.trim() : undefined,
    color: typeof agentRaw.color === "string" && agentRaw.color.trim() ? agentRaw.color.trim() : undefined,
    steps: typeof agentRaw.steps === "number" && agentRaw.steps > 0 ? Math.floor(agentRaw.steps) : undefined,
    hidden: agentRaw.hidden === true ? true : undefined,
    attached: Array.isArray(agentRaw.attached)
      ? agentRaw.attached.filter((value): value is string => typeof value === "string")
      : [],
    libraries: Array.isArray(agentRaw.libraries)
      ? agentRaw.libraries.filter((value): value is string => typeof value === "string")
      : [],
    createdAt: typeof agentRaw.createdAt === "string" ? agentRaw.createdAt : nowIso(),
    updatedAt: typeof agentRaw.updatedAt === "string" ? agentRaw.updatedAt : nowIso(),
  }
  return {
    format: BUNDLE_FORMAT,
    version: record.version,
    exportedAt: typeof record.exportedAt === "string" ? record.exportedAt : nowIso(),
    agent,
    libraries,
    resources,
    ...(Array.isArray(record.claudePlugins)
      ? { claudePlugins: record.claudePlugins.filter((value): value is string => typeof value === "string") }
      : {}),
  }
}

export function encodeShareCode(bundle: Bundle): string {
  const json = JSON.stringify(bundle)
  const compressed = gzipSync(Buffer.from(json, "utf8"), { level: 9 })
  return `${SHARE_PREFIX}${compressed.toString("base64url")}`
}

export function parseBundleText(text: string): Bundle {
  const value = text.trim()
  if (!value) throw new InstallError("Empty bundle input.")
  if (value.startsWith("ocorch:")) {
    const prefixMatch = value.match(/^ocorch:v(\d+):(.+)$/s)
    if (!prefixMatch) throw new InstallError("Invalid share code.")
    if (prefixMatch[1] !== "1") throw new InstallError(`Unsupported share code version: v${prefixMatch[1]}`)
    try {
      const decoded = Buffer.from(prefixMatch[2].trim(), "base64url")
      const json = gunzipSync(decoded).toString("utf8")
      return validateBundle(JSON.parse(json))
    } catch (error) {
      if (error instanceof InstallError) throw error
      throw new InstallError("Share code could not be decoded. It may be truncated or corrupted.")
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new InstallError("Input is not a valid share code or bundle JSON.")
  }
  return validateBundle(parsed)
}

export function saveBundleFile(bundle: Bundle): { file: string; codeFile: string } {
  const dir = sharesDir()
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const base = `${slugify(bundle.agent.id, "agent")}-${stamp}`
  const file = path.join(dir, `${base}.ocorch.json`)
  fs.writeFileSync(file, JSON.stringify(bundle, null, 2) + "\n", { mode: 0o600 })
  const codeFile = path.join(dir, `${base}.ocorch.txt`)
  fs.writeFileSync(codeFile, encodeShareCode(bundle) + "\n", { mode: 0o600 })
  return { file, codeFile }
}

export function findImportConflicts(state: State, bundle: Bundle): string[] {
  const conflicts: string[] = []
  if (state.agents[bundle.agent.id]) conflicts.push(`agent "${bundle.agent.id}"`)
  for (const resource of bundle.resources) {
    if (state.resources[resource.id]) conflicts.push(`${resource.kind} "${resource.name}"`)
    else if (resource.kind === "skill" && resource.skillId && skillDirectoryExists(resource.skillId)) {
      conflicts.push(`existing skill folder "${resource.skillId}"`)
    }
  }
  for (const library of bundle.libraries) {
    if (state.libraries[library.id]) conflicts.push(`library "${library.name}"`)
  }
  return conflicts
}

export interface ImportResult {
  state: State
  agentId: string
  resources: number
  libraries: number
  pluginSpecs: string[]
}

/** Applies a bundle to a copy of state. Skill files are written to the global skills directory. */
export function applyBundle(state: State, bundle: Bundle, options: { overwrite?: boolean } = {}): ImportResult {
  const next: State = JSON.parse(JSON.stringify(state)) as State
  const now = nowIso()
  const pluginSpecs: string[] = []

  for (const resource of bundle.resources) {
    const { skillFiles, ...plain } = resource
    if (next.resources[resource.id] && !options.overwrite) {
      // merge update in place is allowed for resources that already exist only when overwrite was confirmed;
      // otherwise leave the existing managed resource untouched.
    }
    const record: Resource = {
      ...plain,
      installedAt: next.resources[resource.id]?.installedAt ?? now,
      updatedAt: now,
    }
    if (record.kind === "skill" && record.skillId) {
      const existing = next.resources[record.id]
      const dirExists = skillDirectoryExists(record.skillId)
      if (dirExists && !existing && !options.overwrite) {
        throw new InstallError(`Skill folder "${record.skillId}" already exists and is not managed. Re-run and confirm overwrite.`)
      }
      if (skillFiles) {
        overwriteSkillFiles(record.skillId, skillFiles)
      } else if (!dirExists) {
        throw new InstallError(`Bundle has no files for skill "${record.name}".`)
      }
    }
    next.resources[record.id] = record
    if (record.kind === "plugin" && record.spec) pluginSpecs.push(record.spec)
  }

  for (const library of bundle.libraries) {
    const id = slugify(library.id, "library")
    const resourceIds = library.resourceIds.filter((resourceId) => Boolean(next.resources[resourceId]))
    next.libraries[id] = {
      ...library,
      id,
      resourceIds,
      createdAt: next.libraries[id]?.createdAt ?? now,
      updatedAt: now,
    }
  }

  const attached = bundle.agent.attached.filter((id) => Boolean(next.resources[id]))
  const libraries = bundle.agent.libraries
    .map((id) => slugify(id, "library"))
    .filter((id) => Boolean(next.libraries[id]))
  next.agents[bundle.agent.id] = {
    ...bundle.agent,
    attached,
    libraries,
    createdAt: next.agents[bundle.agent.id]?.createdAt ?? now,
    updatedAt: now,
  }

  return {
    state: next,
    agentId: bundle.agent.id,
    resources: bundle.resources.length,
    libraries: bundle.libraries.length,
    pluginSpecs: Array.from(new Set(pluginSpecs)),
  }
}

export function copyToClipboard(text: string): boolean {
  const attempts: Array<{ command: string; args: string[] }> =
    process.platform === "darwin"
      ? [{ command: "pbcopy", args: [] }]
      : process.platform === "win32"
        ? [{ command: "clip", args: [] }]
        : [
            { command: "wl-copy", args: [] },
            { command: "xclip", args: ["-selection", "clipboard"] },
            { command: "xsel", args: ["--clipboard", "--input"] },
          ]
  for (const attempt of attempts) {
    try {
      const result = spawnSync(attempt.command, attempt.args, { input: text, timeout: 3000 })
      if (result.status === 0) return true
    } catch {
      // try next clipboard tool
    }
  }
  return false
}
