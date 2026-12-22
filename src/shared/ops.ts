import { isLinked } from "./links.ts"
import { removeSkillDirectory } from "./install.ts"
import {
  nowIso,
  slugify,
  RESERVED_AGENT_IDS,
  type AgentDef,
  type AgentMode,
  type Library,
  type Resource,
  type State,
} from "./state.ts"

export class OpError extends Error {}

export const AGENT_ID_PATTERN = /^[a-z][a-z0-9_-]{1,47}$/

export function validateAgentId(id: string, state: State, ignoreExisting = false): string {
  const value = id.trim().toLowerCase()
  if (!AGENT_ID_PATTERN.test(value)) {
    throw new OpError('Agent id must be 2-48 characters: lowercase letters, digits, "_" or "-", starting with a letter.')
  }
  if (RESERVED_AGENT_IDS.has(value)) {
    throw new OpError(`Agent id "${value}" is reserved by OpenCode's built-in agents.`)
  }
  if (!ignoreExisting && state.agents[value]) {
    throw new OpError(`An agent with id "${value}" already exists.`)
  }
  return value
}

export function uniquifyAgentId(base: string, state: State): string {
  let candidate = slugify(base, "agent").replace(/^[^a-z]+/, "") || "agent"
  if (candidate.length < 2) candidate = `${candidate}-agent`
  candidate = candidate.slice(0, 44)
  if (!RESERVED_AGENT_IDS.has(candidate) && !state.agents[candidate]) return candidate
  for (let index = 2; index < 1000; index += 1) {
    const next = `${candidate.slice(0, 45)}-${index}`
    if (!RESERVED_AGENT_IDS.has(next) && !state.agents[next]) return next
  }
  throw new OpError("Could not generate a free agent id.")
}

export function agentModelLabel(agent: AgentDef): string {
  return agent.model?.trim() ? agent.model : "inherit default model"
}

export interface NewAgentInput {
  id?: string
  name: string
  description?: string
  mode?: AgentMode
  model?: string
  system?: string
}

export function createAgent(state: State, input: NewAgentInput): AgentDef {
  const name = input.name.trim()
  if (!name) throw new OpError("Agent name must not be empty.")
  const id = input.id ? validateAgentId(input.id, state) : uniquifyAgentId(name, state)
  const now = nowIso()
  const agent: AgentDef = {
    id,
    name: name.slice(0, 80),
    description: (input.description ?? "").trim(),
    mode: input.mode ?? "primary",
    system: input.system ?? "",
    model: input.model?.trim() || undefined,
    attached: [],
    libraries: [],
    createdAt: now,
    updatedAt: now,
  }
  state.agents[id] = agent
  return agent
}

export type AgentPatch = Partial<Pick<AgentDef, "name" | "description" | "mode" | "system" | "model" | "color" | "steps" | "hidden">>

export function updateAgent(state: State, id: string, patch: AgentPatch): AgentDef {
  const agent = state.agents[id]
  if (!agent) throw new OpError(`Unknown agent: ${id}`)
  if (patch.name !== undefined) {
    const name = patch.name.trim()
    if (!name) throw new OpError("Agent name must not be empty.")
    agent.name = name.slice(0, 80)
  }
  if (patch.description !== undefined) agent.description = patch.description.trim()
  if (patch.mode !== undefined) agent.mode = patch.mode
  if (patch.system !== undefined) agent.system = patch.system
  if (patch.model !== undefined) agent.model = patch.model.trim() || undefined
  if (patch.color !== undefined) agent.color = patch.color.trim() || undefined
  if (patch.steps !== undefined) agent.steps = patch.steps > 0 ? Math.floor(patch.steps) : undefined
  if (patch.hidden !== undefined) agent.hidden = patch.hidden ? true : undefined
  agent.updatedAt = nowIso()
  return agent
}

export function deleteAgent(state: State, id: string): boolean {
  if (!state.agents[id]) return false
  delete state.agents[id]
  return true
}

export function attachToAgent(state: State, agentId: string, resourceId: string): boolean {
  const agent = state.agents[agentId]
  if (!agent) throw new OpError(`Unknown agent: ${agentId}`)
  if (!state.resources[resourceId]) throw new OpError(`Unknown building block: ${resourceId}`)
  if (agent.attached.includes(resourceId)) return false
  agent.attached.push(resourceId)
  agent.updatedAt = nowIso()
  return true
}

export function detachFromAgent(state: State, agentId: string, resourceId: string): boolean {
  const agent = state.agents[agentId]
  if (!agent) throw new OpError(`Unknown agent: ${agentId}`)
  const before = agent.attached.length
  agent.attached = agent.attached.filter((id) => id !== resourceId)
  if (agent.attached.length === before) return false
  agent.updatedAt = nowIso()
  return true
}

export function attachLibraryToAgent(state: State, agentId: string, libraryId: string): boolean {
  const agent = state.agents[agentId]
  if (!agent) throw new OpError(`Unknown agent: ${agentId}`)
  if (!state.libraries[libraryId]) throw new OpError(`Unknown library: ${libraryId}`)
  if (agent.libraries.includes(libraryId)) return false
  agent.libraries.push(libraryId)
  agent.updatedAt = nowIso()
  return true
}

export function detachLibraryFromAgent(state: State, agentId: string, libraryId: string): boolean {
  const agent = state.agents[agentId]
  if (!agent) throw new OpError(`Unknown agent: ${agentId}`)
  const before = agent.libraries.length
  agent.libraries = agent.libraries.filter((id) => id !== libraryId)
  if (agent.libraries.length === before) return false
  agent.updatedAt = nowIso()
  return true
}

export function createLibrary(state: State, name: string, description = ""): Library {
  const trimmed = name.trim()
  if (!trimmed) throw new OpError("Library name must not be empty.")
  const base = slugify(trimmed, "library")
  let id = base
  for (let index = 2; state.libraries[id]; index += 1) id = `${base}-${index}`
  const now = nowIso()
  const library: Library = {
    id,
    name: trimmed.slice(0, 80),
    description: description.trim(),
    resourceIds: [],
    createdAt: now,
    updatedAt: now,
  }
  state.libraries[id] = library
  return library
}

export function updateLibrary(state: State, id: string, patch: { name?: string; description?: string }): Library {
  const library = state.libraries[id]
  if (!library) throw new OpError(`Unknown library: ${id}`)
  if (patch.name !== undefined) {
    const name = patch.name.trim()
    if (!name) throw new OpError("Library name must not be empty.")
    library.name = name.slice(0, 80)
  }
  if (patch.description !== undefined) library.description = patch.description.trim()
  library.updatedAt = nowIso()
  return library
}

export function deleteLibrary(state: State, id: string): boolean {
  if (!state.libraries[id]) return false
  delete state.libraries[id]
  for (const agent of Object.values(state.agents)) {
    if (agent.libraries.includes(id)) {
      agent.libraries = agent.libraries.filter((libraryId) => libraryId !== id)
      agent.updatedAt = nowIso()
    }
  }
  return true
}

export function addResourceToLibrary(state: State, libraryId: string, resourceId: string): boolean {
  const library = state.libraries[libraryId]
  if (!library) throw new OpError(`Unknown library: ${libraryId}`)
  if (!state.resources[resourceId]) throw new OpError(`Unknown building block: ${resourceId}`)
  if (library.resourceIds.includes(resourceId)) return false
  library.resourceIds.push(resourceId)
  library.updatedAt = nowIso()
  return true
}

export function removeResourceFromLibrary(state: State, libraryId: string, resourceId: string): boolean {
  const library = state.libraries[libraryId]
  if (!library) throw new OpError(`Unknown library: ${libraryId}`)
  const before = library.resourceIds.length
  library.resourceIds = library.resourceIds.filter((id) => id !== resourceId)
  if (library.resourceIds.length === before) return false
  library.updatedAt = nowIso()
  return true
}

export interface RemoveResourceResult {
  removed: boolean
  detachedFromAgents: number
  removedFromLibraries: number
}

export function removeResource(state: State, resourceId: string): RemoveResourceResult {
  const resource = state.resources[resourceId]
  if (!resource) return { removed: false, detachedFromAgents: 0, removedFromLibraries: 0 }
  let detachedFromAgents = 0
  for (const agent of Object.values(state.agents)) {
    const before = agent.attached.length
    agent.attached = agent.attached.filter((id) => id !== resourceId)
    if (agent.attached.length !== before) {
      detachedFromAgents += 1
      agent.updatedAt = nowIso()
    }
  }
  let removedFromLibraries = 0
  for (const library of Object.values(state.libraries)) {
    const before = library.resourceIds.length
    library.resourceIds = library.resourceIds.filter((id) => id !== resourceId)
    if (library.resourceIds.length !== before) {
      removedFromLibraries += 1
      library.updatedAt = nowIso()
    }
  }
  if (resource.kind === "skill" && resource.skillId) {
    // Only delete the native skill folder when no other managed resource points at it.
    const shared = Object.values(state.resources).some(
      (other) => other.id !== resourceId && other.kind === "skill" && !isLinked(other) && other.skillId === resource.skillId,
    )
    if (!shared) {
      try {
        removeSkillDirectory(resource.skillId)
      } catch {
        // folder already gone
      }
    }
  }
  delete state.resources[resourceId]
  return { removed: true, detachedFromAgents, removedFromLibraries }
}

export function resourcesFromLibrary(state: State, library: Library): Resource[] {
  const result: Resource[] = []
  for (const id of library.resourceIds) {
    const resource = state.resources[id]
    if (resource) result.push(resource)
  }
  return result
}

export function agentsUsingResource(state: State, resourceId: string): AgentDef[] {
  return Object.values(state.agents)
    .filter((agent) => {
      if (agent.attached.includes(resourceId)) return true
      return agent.libraries.some((libraryId) => state.libraries[libraryId]?.resourceIds.includes(resourceId))
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function agentsUsingLibrary(state: State, libraryId: string): AgentDef[] {
  return Object.values(state.agents)
    .filter((agent) => agent.libraries.includes(libraryId))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function setPluginToolNames(state: State, resourceId: string, toolNames: string[]): void {
  const resource = state.resources[resourceId]
  if (!resource || resource.kind !== "plugin") throw new OpError("Not a plugin resource.")
  const unique = Array.from(new Set(toolNames.map((name) => name.trim()).filter(Boolean)))
  resource.toolNames = unique
  resource.updatedAt = nowIso()
}

export function setMcpDetails(
  state: State,
  resourceId: string,
  patch: { description?: string; url?: string; headers?: Record<string, string> },
): void {
  const resource = state.resources[resourceId]
  if (!resource || resource.kind !== "mcp") throw new OpError("Not an MCP server resource.")
  if (patch.description !== undefined) resource.description = patch.description.trim()
  if (patch.url !== undefined) {
    const url = patch.url.trim()
    if (!/^https?:\/\//i.test(url)) throw new OpError("MCP URL must start with http:// or https://")
    resource.url = url
  }
  if (patch.headers !== undefined) resource.headers = Object.keys(patch.headers).length ? patch.headers : undefined
  resource.updatedAt = nowIso()
}

export function setToolDescription(state: State, resourceId: string, description: string): void {
  const resource = state.resources[resourceId]
  if (!resource || resource.kind !== "tool" || !resource.manifest) throw new OpError("Not a tool resource.")
  const trimmed = description.trim()
  if (!trimmed) throw new OpError("Tool description must not be empty.")
  resource.description = trimmed
  resource.manifest = { ...resource.manifest, description: trimmed }
  resource.updatedAt = nowIso()
}

export function parseHeadersInput(input: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const part of input.split(/[\n,]+/)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const index = trimmed.indexOf(":")
    if (index <= 0) throw new OpError(`Header must look like "Name: value": ${trimmed}`)
    result[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim()
  }
  return result
}
