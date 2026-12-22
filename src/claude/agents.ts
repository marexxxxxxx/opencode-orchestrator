import fs from "node:fs"
import path from "node:path"
import { skillName } from "../shared/links.ts"
import { resolveAgentResources } from "../shared/permissions.ts"
import { normalizeMcpToolPart, type AgentDef, type State } from "../shared/state.ts"
import { HostError, agentsDir, readText, writeAtomic } from "./host.ts"

export const PLUGIN_NAME = "orchestrator"
const MARKER = "# managed-by: opencode-orchestrator (edit with /orchestrator, changes here are overwritten)"

/** The same set as BASE_ALLOWED_ACTIONS in shared/permissions.ts, in Claude Code's tool names. */
export const BASE_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  "Edit",
  "Write",
  "NotebookEdit",
  "Bash",
  "WebFetch",
  "WebSearch",
  "AskUserQuestion",
  "TodoWrite",
  "TaskCreate",
  "TaskGet",
  "TaskList",
  "TaskUpdate",
  "Agent",
] as const

const COLORS = new Set(["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"])
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"])
const RESERVED = new Set(["claude", "general-purpose", "statusline-setup", "claude-code-guide", "web-fetch"])

export function assertFreeAgentId(id: string): void {
  if (RESERVED.has(id)) throw new HostError(`Agent id "${id}" is used by a built-in Claude Code agent.`)
  const text = readText(agentFile(id))
  if (text !== undefined && !isManaged(text)) {
    throw new HostError(`${agentFile(id)} already exists and is not managed by Orchestrator. Choose another id.`)
  }
}

export function agentFile(id: string): string {
  return path.join(agentsDir(), `${id}.md`)
}

export function isManaged(text: string): boolean {
  return text.includes(`\n${MARKER}\n`)
}

/** "anthropic/claude-x#high" or "opus" -> Claude Code's model and effort. Other providers have no counterpart. */
export function claudeModel(model: string | undefined): { model?: string; effort?: string; isForeign?: true } {
  let value = model?.trim()
  if (!value) return {}
  let effort: string | undefined
  const hash = value.lastIndexOf("#")
  if (hash > 0) {
    const variant = value.slice(hash + 1)
    if (EFFORTS.has(variant)) effort = variant
    value = value.slice(0, hash)
  }
  if (value.startsWith("anthropic/")) value = value.slice("anthropic/".length)
  if (value.includes("/")) return { isForeign: true }
  return { model: value, effort }
}

/** The reverse, for bundles: OpenCode wants provider/model and has no aliases such as "opus". */
export function portableModel(model: string | undefined): string | undefined {
  const value = model?.trim()
  if (!value) return undefined
  if (value.includes("/")) return value
  return value.startsWith("claude-") ? `anthropic/${value}` : undefined
}

export function agentTools(agent: AgentDef, state: State): { tools: string[]; skills: string[] } {
  const extra: string[] = []
  const skills: string[] = []
  for (const resource of resolveAgentResources(agent, state)) {
    const skill = skillName(resource)
    if (skill) skills.push(skill)
    else if (resource.kind === "mcp") extra.push(`mcp__${normalizeMcpToolPart(resource.name)}__*`)
    else if (resource.kind === "tool" && resource.manifest) extra.push(`mcp__${PLUGIN_NAME}__${resource.manifest.name}`)
    else if (resource.kind === "plugin" || resource.kind === "tool") extra.push(...(resource.toolNames ?? []))
  }
  // MCP tools can be deferred; without ToolSearch the agent could not load them.
  if (extra.length) extra.unshift("ToolSearch")
  return { tools: Array.from(new Set([...BASE_TOOLS, ...extra])), skills: Array.from(new Set(skills)) }
}

export function renderAgent(agent: AgentDef, state: State): string {
  const { tools, skills } = agentTools(agent, state)
  const { model, effort } = claudeModel(agent.model)
  const lines = [
    "---",
    `name: ${agent.id}`,
    MARKER,
    `description: ${JSON.stringify(agent.description || agent.name)}`,
    "tools:",
    ...tools.map((tool) => `  - ${JSON.stringify(tool)}`),
  ]
  if (skills.length) lines.push("skills:", ...skills.map((skill) => `  - ${JSON.stringify(skill)}`))
  if (model) lines.push(`model: ${JSON.stringify(model)}`)
  if (effort) lines.push(`effort: ${effort}`)
  if (agent.steps) lines.push(`maxTurns: ${agent.steps}`)
  if (agent.color && COLORS.has(agent.color)) lines.push(`color: ${agent.color}`)
  return `${lines.join("\n")}\n---\n\n${agent.system.trim() || `You are ${agent.name}.`}\n`
}

/** Makes ~/.claude/agents match the state. Files without the marker are never touched. */
export function syncAgents(state: State): void {
  for (const agent of Object.values(state.agents)) {
    const text = readText(agentFile(agent.id))
    if (text !== undefined && !isManaged(text)) continue
    const next = renderAgent(agent, state)
    if (next !== text) writeAtomic(agentFile(agent.id), next, 0o644)
  }
  let names: string[] = []
  try {
    names = fs.readdirSync(agentsDir())
  } catch {
    return
  }
  for (const name of names) {
    if (!name.endsWith(".md") || state.agents[name.slice(0, -3)]) continue
    const file = path.join(agentsDir(), name)
    const text = readText(file)
    if (text !== undefined && isManaged(text)) fs.rmSync(file)
  }
}
