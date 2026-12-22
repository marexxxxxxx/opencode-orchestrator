import type { ExistingItem } from "./existing.ts"
import { nowIso, type Resource, type ResourceKind, type State } from "./state.ts"

/**
 * A link makes something Orchestrator did not install attachable to agents. It is a resource that
 * holds a name only: removing it detaches it and never touches the skill, server or file behind it.
 * The id marks it, not a field, so a version that does not know links cannot mistake it for its own.
 */
const MARK = "linked//"

export interface LinkTarget {
  kind: ResourceKind
  /** What the host calls it: skill id, MCP server, tool or plugin. */
  name: string
  description?: string
  /** Tool names agents get with it (tools and plugins). */
  toolNames?: string[]
}

export function linkId(kind: ResourceKind, name: string): string {
  return `${kind}:${MARK}${name}`
}

export function isLinked(resource: { id: string; kind: ResourceKind }): boolean {
  return resource.id.startsWith(`${resource.kind}:${MARK}`)
}

export function linkResource(target: LinkTarget): Resource {
  const now = nowIso()
  return {
    id: linkId(target.kind, target.name),
    kind: target.kind,
    name: target.name,
    description: target.description,
    installedAt: now,
    updatedAt: now,
    ...(target.kind === "plugin" ? { spec: target.name } : {}),
    ...(target.toolNames ? { toolNames: target.toolNames } : {}),
  }
}

/** Adds the link unless it is there already. */
export function ensureLink(state: State, link: Resource): Resource {
  return (state.resources[link.id] ??= link)
}

/** The id agents need to load a skill. */
export function skillName(resource: Resource): string | undefined {
  if (resource.kind !== "skill") return undefined
  return isLinked(resource) ? resource.name : resource.skillId
}

/** The state as far as Orchestrator owns it. */
export function withoutLinks(state: State): State {
  return { ...state, resources: Object.fromEntries(Object.entries(state.resources).filter(([, resource]) => !isLinked(resource))) }
}

/** What an item found by the OpenCode scanner links to. Undefined where there is nothing an agent could be granted. */
export function linkTargetOf(item: ExistingItem): LinkTarget | undefined {
  switch (item.kind) {
    case "skill":
      return item.sourceKind === "catalog-url" ? undefined : { kind: "skill", name: item.id, description: item.description }
    case "mcp":
      return { kind: "mcp", name: item.name, description: `MCP server from ${item.scope} config` }
    case "tool":
      // A tool file can export several tools: <file> and <file>_<export>.
      return item.origin === "file" ? { kind: "tool", name: item.name, description: `Custom tool file (${item.scope})`, toolNames: [item.name, `${item.name}_*`] } : undefined
    case "plugin":
      return item.isSelf ? undefined : { kind: "plugin", name: item.spec, description: `OpenCode plugin ${item.spec}`, toolNames: [] }
    default:
      return undefined
  }
}
