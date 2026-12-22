import type { AgentDef, PermissionRule, Resource, State } from "./state.ts"
import { skillName } from "./links.ts"
import { normalizeMcpToolPart, toolPermissionAction } from "./state.ts"

/**
 * Tools every orchestrator-managed agent keeps. Everything else has to be
 * attached explicitly as a building block (skill, custom tool, MCP server or plugin).
 * Code Mode (`execute`) is intentionally not allowed so attached tools are listed directly
 * and their own permission actions are enforced.
 */
export const BASE_ALLOWED_ACTIONS = [
  "read",
  "glob",
  "grep",
  "edit",
  "shell",
  "webfetch",
  "websearch",
  "question",
  "external_directory",
  "todowrite",
  "todoread",
  "subagent",
] as const

export function resolveAgentResources(agent: AgentDef, state: State): Resource[] {
  const ids = new Set<string>(agent.attached)
  for (const libraryId of agent.libraries) {
    const library = state.libraries[libraryId]
    if (!library) continue
    for (const resourceId of library.resourceIds) ids.add(resourceId)
  }
  const resources: Resource[] = []
  for (const id of ids) {
    const resource = state.resources[id]
    if (resource) resources.push(resource)
  }
  return resources
}

export function buildPermissions(agent: AgentDef, state: State): PermissionRule[] {
  const permissions: PermissionRule[] = [{ action: "*", resource: "*", effect: "deny" }]
  for (const action of BASE_ALLOWED_ACTIONS) {
    permissions.push({ action, resource: "*", effect: "allow" })
  }
  for (const resource of resolveAgentResources(agent, state)) {
    const skill = skillName(resource)
    if (skill) {
      permissions.push({ action: "skill", resource: skill, effect: "allow" })
    } else if (resource.kind === "mcp" && resource.name) {
      permissions.push({
        action: `${normalizeMcpToolPart(resource.name)}_*`,
        resource: "*",
        effect: "allow",
      })
    } else if (resource.kind === "tool" && resource.manifest) {
      permissions.push({
        action: toolPermissionAction(resource.manifest.name),
        resource: "*",
        effect: "allow",
      })
    } else if (resource.kind === "plugin" || resource.kind === "tool") {
      for (const toolName of resource.toolNames ?? []) {
        if (!toolName.trim()) continue
        permissions.push({ action: toolName.trim(), resource: "*", effect: "allow" })
      }
    }
  }
  return permissions
}

export function parseAgentModel(input: string): { providerID: string; id: string; variant?: string } | undefined {
  const value = input.trim()
  if (!value) return undefined
  const slash = value.indexOf("/")
  if (slash <= 0 || slash === value.length - 1) return undefined
  const providerID = value.slice(0, slash)
  let rest = value.slice(slash + 1)
  let variant: string | undefined
  const hash = rest.lastIndexOf("#")
  if (hash > 0 && hash < rest.length - 1) {
    variant = rest.slice(hash + 1)
    rest = rest.slice(0, hash)
  }
  if (!rest) return undefined
  return variant ? { providerID, id: rest, variant } : { providerID, id: rest }
}
