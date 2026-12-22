import type { Action, Dialog, Row, SessionTool, Tab, View } from "../../claude-code/types/index.d.ts"
import { prettyPath } from "../shared/existing.ts"
import { isLinked, linkId, linkResource, type LinkTarget } from "../shared/links.ts"
import { agentsUsingLibrary, agentsUsingResource } from "../shared/ops.ts"
import { normalizeMcpToolPart, type AgentDef, type Library, type Resource, type ResourceKind, type State } from "../shared/state.ts"
import { BASE_TOOLS, PLUGIN_NAME, agentFile, claudeModel } from "./agents.ts"
import { describeRemoval, type ClaudeItem } from "./existing.ts"

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)
const KIND: Record<ResourceKind, string> = { skill: "Skill", tool: "Tool", mcp: "MCP server", plugin: "Plugin" }

function confirm(title: string, lines: string[], label: string, cmd: string, args: Action["args"]): Dialog {
  return { kind: "menu", title, lines, actions: [{ key: "yes", label, hotkey: "y", isDanger: true, cmd, args }] }
}

function names(items: Array<{ name: string }>): string {
  return items.map((item) => item.name).join(", ") || "none"
}

export const newAgentForm: Dialog = {
  kind: "form",
  title: "New agent",
  submit: "Create",
  cmd: "agent.create",
  fields: [
    { key: "name", label: "Name" },
    { key: "id", label: "Id", placeholder: "optional, made from the name" },
    { key: "description", label: "When to use it", placeholder: "Claude reads this to decide when to delegate" },
    { key: "model", label: "Model", placeholder: "empty = inherit, e.g. opus or claude-opus-5-6#high" },
    { key: "system", label: "System prompt", rows: 6 },
  ],
}

const installForm: Dialog = {
  kind: "form",
  title: "Install from URL",
  lines: ["SKILL.md, skill catalog index.json, HTTP tool manifest, MCP endpoint, agent bundle,", "a GitHub repository with a Claude Code plugin marketplace, or plugin@marketplace.", "Also a command: npx skills add owner/repo --skill name"],
  submit: "Check",
  cmd: "install.detect",
  fields: [{ key: "url", label: "URL or command" }],
}

const importForm: Dialog = {
  kind: "form",
  title: "Import an agent",
  lines: ["A share code (ocorch:v1:…), a bundle URL or a file path. Bundles from OpenCode work too."],
  submit: "Check",
  cmd: "import.preview",
  fields: [{ key: "source", label: "Source" }],
}

/** What is on the system and could be attached, but is not a building block yet. */
export function linkCandidates(items: ClaudeItem[], tools: SessionTool[], state: State): Resource[] {
  const targets: LinkTarget[] = items.flatMap((item) => (item.link && !item.isManaged ? [item.link] : []))
  const servers = new Set([...targets, ...Object.values(state.resources)].filter((one) => one.kind === "mcp").map((one) => normalizeMcpToolPart(one.name)))
  for (const tool of tools) {
    const server = tool.name.match(/^mcp__(.+?)__/)?.[1]
    if (server === PLUGIN_NAME) continue
    if (server && !tool.isPlugin) {
      if (servers.has(server)) continue
      servers.add(server)
      targets.push({ kind: "mcp", name: server, description: "MCP server connected in the session" })
    } else if (!BASE_NAMES.has(tool.name)) {
      targets.push({ kind: "tool", name: tool.name, description: tool.description.split("\n")[0].slice(0, 200), toolNames: [tool.name] })
    }
  }
  const links = new Map(targets.map((target) => [linkId(target.kind, target.name), target]))
  return [...links].filter(([id]) => !state.resources[id]).map(([, target]) => linkResource(target)).sort((x, y) => LINK_ORDER.indexOf(x.kind) - LINK_ORDER.indexOf(y.kind) || byName(x, y))
}

const LINK_ORDER: ResourceKind[] = ["skill", "mcp", "tool", "plugin"]
const BASE_NAMES = new Set<string>(BASE_TOOLS)

function linkActions(link: Resource, state: State): Action[] {
  const agents = Object.values(state.agents).sort(byName)
  const libraries = Object.values(state.libraries).sort(byName)
  return [
    {
      key: "attach",
      label: "Attach",
      hotkey: "t",
      dialog: {
        kind: "menu",
        title: `Attach ${link.name} to`,
        lines: agents.length ? [] : ["No agents yet. Create one on the Agents tab."],
        actions: agents.map((agent) => ({ key: agent.id, label: agent.name, cmd: "agent.attach", args: { agent: agent.id, block: link.id } })),
      },
    },
    {
      key: "library",
      label: "Add to library",
      hotkey: "l",
      dialog: {
        kind: "menu",
        title: `Add ${link.name} to`,
        lines: libraries.length ? [] : ["No libraries yet. Create one on the Libraries tab."],
        actions: libraries.map((library) => ({ key: library.id, label: library.name, cmd: "library.toggle", args: { library: library.id, block: link.id } })),
      },
    },
  ]
}

function agentRow(agent: AgentDef, state: State, candidates: Resource[]): Row {
  const attached = agent.attached.map((id) => state.resources[id]).filter((r): r is Resource => Boolean(r))
  const libraries = agent.libraries.map((id) => state.libraries[id]).filter((l): l is Library => Boolean(l))
  const blocks = Object.values(state.resources).filter((r) => !agent.attached.includes(r.id)).sort(byName)
  const freeLibraries = Object.values(state.libraries).filter((l) => !agent.libraries.includes(l.id)).sort(byName)
  const model = claudeModel(agent.model)
  return {
    key: `agent:${agent.id}`,
    title: agent.name,
    tag: `${attached.length} blocks`,
    detail: [
      `${agent.id} · ${prettyPath(agentFile(agent.id))}`,
      ...(agent.description ? [agent.description] : []),
      "",
      `Model: ${model.isForeign ? `inherited (${agent.model} is not available in Claude Code)` : agent.model || "inherited"}`,
      `Blocks: ${attached.map((r) => `${r.name} (${KIND[r.kind]})`).join(", ") || "none"}`,
      `Libraries: ${names(libraries)}`,
      `Run it as the main agent: claude --agent ${agent.id}`,
      "",
      "System prompt:",
      agent.system || "(empty)",
    ],
    actions: [
      {
        key: "prompt",
        label: "Prompt",
        hotkey: "p",
        dialog: {
          kind: "form",
          title: `System prompt of ${agent.name}`,
          submit: "Save",
          cmd: "agent.update",
          args: { agent: agent.id },
          fields: [{ key: "system", label: "System prompt", value: agent.system, rows: 14 }],
        },
      },
      {
        key: "edit",
        label: "Edit",
        hotkey: "e",
        dialog: {
          kind: "form",
          title: `Edit ${agent.name}`,
          submit: "Save",
          cmd: "agent.update",
          args: { agent: agent.id },
          fields: [
            { key: "name", label: "Name", value: agent.name },
            { key: "description", label: "When to use it", value: agent.description },
            { key: "model", label: "Model", value: agent.model ?? "", placeholder: "empty = inherit" },
            { key: "steps", label: "Turn limit", value: agent.steps ? String(agent.steps) : "", placeholder: "empty = none" },
            { key: "color", label: "Color", value: agent.color ?? "", placeholder: "red, blue, green, yellow, purple, orange, pink, cyan" },
          ],
        },
      },
      {
        key: "attach",
        label: "Attach",
        hotkey: "t",
        dialog: {
          kind: "menu",
          title: `Attach to ${agent.name}`,
          lines: blocks.length || freeLibraries.length || candidates.length ? [] : ["Nothing left to attach. Install a building block first."],
          actions: [
            ...freeLibraries.map((l) => ({ key: `library:${l.id}`, label: `${l.name} (Library, ${l.resourceIds.length} blocks)`, cmd: "agent.attach", args: { agent: agent.id, library: l.id } })),
            ...[...blocks, ...candidates].map((r) => ({ key: r.id, label: `${r.name} (${KIND[r.kind]})`, cmd: "agent.attach", args: { agent: agent.id, block: r.id } })),
          ],
        },
      },
      {
        key: "detach",
        label: "Detach",
        hotkey: "x",
        dialog: {
          kind: "menu",
          title: `Detach from ${agent.name}`,
          lines: attached.length || libraries.length ? [] : ["Nothing is attached."],
          actions: [
            ...libraries.map((l) => ({ key: `library:${l.id}`, label: `${l.name} (Library)`, cmd: "agent.detach", args: { agent: agent.id, library: l.id } })),
            ...attached.map((r) => ({ key: r.id, label: `${r.name} (${KIND[r.kind]})`, cmd: "agent.detach", args: { agent: agent.id, block: r.id } })),
          ],
        },
      },
      { key: "share", label: "Share", hotkey: "s", cmd: "agent.share", args: { agent: agent.id } },
      {
        key: "delete",
        label: "Delete",
        hotkey: "d",
        isDanger: true,
        dialog: confirm(`Delete ${agent.name}?`, [`Removes ${prettyPath(agentFile(agent.id))}. Its building blocks stay installed.`], "Delete", "agent.delete", { agent: agent.id }),
      },
    ],
  }
}

function editBlock(resource: Resource): Action | undefined {
  if (isLinked(resource)) return undefined
  const form = (fields: Extract<Dialog, { kind: "form" }>["fields"], lines?: string[]): Action => ({
    key: "edit",
    label: "Edit",
    hotkey: "e",
    dialog: { kind: "form", title: `Edit ${resource.name}`, lines, submit: "Save", cmd: "block.edit", args: { block: resource.id }, fields },
  })
  if (resource.kind === "tool") return form([{ key: "description", label: "Description", value: resource.description ?? "" }])
  if (resource.kind === "mcp") {
    return form(
      [
        { key: "description", label: "Description", value: resource.description ?? "" },
        { key: "url", label: "URL", value: resource.url ?? "" },
        { key: "headers", label: "Headers", placeholder: "empty = keep, - = remove all, or Name: value, Name: value" },
      ],
      ["Header values are stored in Claude Code's configuration and in the Orchestrator state, both on this machine."],
    )
  }
  if (resource.kind === "plugin") {
    return form(
      [{ key: "toolNames", label: "Tools agents may use", value: (resource.toolNames ?? []).join(", "), placeholder: "e.g. mcp__plugin_name_server__*" }],
      ["Only MCP tools need this. Run /mcp to see their names."],
    )
  }
  return undefined
}

function blockRow(resource: Resource, state: State): Row {
  const users = agentsUsingResource(state, resource.id)
  const edit = editBlock(resource)
  const agents = Object.values(state.agents).filter((agent) => !agent.attached.includes(resource.id)).sort(byName)
  const libraries = Object.values(state.libraries).filter((l) => !l.resourceIds.includes(resource.id)).sort(byName)
  const isLink = isLinked(resource)
  const removal = [`Agents using it: ${names(users)}`]
  if (isLink) removal.push("They lose access to it. It stays on this system, nothing is deleted or uninstalled.")
  else if (resource.kind === "skill") removal.push(`Deletes the folder skills/${resource.skillId}.`)
  if (!isLink && resource.kind === "mcp") removal.push(`Runs: claude mcp remove ${resource.name} --scope user`)
  if (resource.kind === "plugin") removal.push(`Runs: claude plugin uninstall ${resource.name} --scope user`)
  return {
    key: resource.id,
    title: resource.name,
    tag: isLink ? "linked" : resource.version,
    detail: [
      ...(resource.description ? [resource.description, ""] : []),
      ...(resource.url ? [`URL: ${resource.url.replace(/[?#].*$/, "")}`] : []),
      ...(resource.headers ? [`Headers: ${Object.keys(resource.headers).join(", ")} (values hidden)`] : []),
      ...(resource.manifest ? [`Request: ${resource.manifest.request.method ?? "GET"} ${resource.manifest.request.url.replace(/[?#].*$/, "")}`] : []),
      ...(resource.toolNames ? [`Tools for agents: ${resource.toolNames.join(", ") || "none set"}`] : []),
      ...(isLink ? ["Linked: attached from what was already on this system."] : []),
      ...(resource.originUrl ? [`Source: ${resource.originUrl.replace(/[?#].*$/, "")}`] : []),
      `Used by: ${names(users)}`,
    ],
    actions: [
      {
        key: "attach",
        label: "Attach",
        hotkey: "t",
        dialog: {
          kind: "menu",
          title: `Attach ${resource.name} to`,
          lines: agents.length ? [] : ["No agent without it."],
          actions: agents.map((agent) => ({ key: agent.id, label: agent.name, cmd: "agent.attach", args: { agent: agent.id, block: resource.id } })),
        },
      },
      {
        key: "library",
        label: "Add to library",
        hotkey: "l",
        dialog: {
          kind: "menu",
          title: `Add ${resource.name} to`,
          lines: libraries.length ? [] : ["No library without it. Create one on the Libraries tab."],
          actions: libraries.map((l) => ({ key: l.id, label: l.name, cmd: "library.toggle", args: { library: l.id, block: resource.id } })),
        },
      },
      ...(isLink ? [] : [{ key: "update", label: "Update", hotkey: "u", cmd: "block.update", args: { block: resource.id } }]),
      ...(edit ? [edit] : []),
      {
        key: "remove",
        label: isLink ? "Unlink" : "Remove",
        hotkey: "d",
        isDanger: true,
        dialog: confirm(`${isLink ? "Unlink" : "Remove"} ${resource.name}?`, removal, isLink ? "Unlink" : "Remove", "block.remove", { block: resource.id }),
      },
    ],
  }
}

/** Stays open while blocks are toggled, so the command that toggles answers with it again. */
export function libraryBlocksDialog(state: State, library: Library): Dialog {
  const blocks = Object.values(state.resources).sort(byName)
  return {
    kind: "menu",
    title: `Blocks in ${library.name}`,
    lines: blocks.length ? ["Agents with this library get every change at once."] : ["No building blocks installed yet."],
    actions: blocks.map((r) => ({
      key: r.id,
      label: `${library.resourceIds.includes(r.id) ? "[x]" : "[ ]"} ${r.name} (${KIND[r.kind]})`,
      cmd: "library.toggle",
      args: { library: library.id, block: r.id, stay: true },
    })),
  }
}

function libraryRow(library: Library, state: State): Row {
  const users = agentsUsingLibrary(state, library.id)
  const agents = Object.values(state.agents).sort(byName)
  const pick = (key: string, label: string, hotkey: string, cmd: string, list: AgentDef[]): Action => ({
    key,
    label,
    hotkey,
    dialog: {
      kind: "menu",
      title: `${label} ${library.name}`,
      lines: list.length ? [] : ["No matching agent."],
      actions: list.map((agent) => ({ key: agent.id, label: agent.name, cmd, args: { agent: agent.id, library: library.id } })),
    },
  })
  return {
    key: `library:${library.id}`,
    title: library.name,
    tag: `${library.resourceIds.length} blocks`,
    detail: [
      ...(library.description ? [library.description, ""] : []),
      ...library.resourceIds.map((id) => `- ${state.resources[id]?.name ?? id}`),
      `Used by: ${names(users)}`,
    ],
    actions: [
      { key: "blocks", label: "Blocks", hotkey: "m", dialog: libraryBlocksDialog(state, library) },
      {
        key: "edit",
        label: "Edit",
        hotkey: "e",
        dialog: {
          kind: "form",
          title: `Edit ${library.name}`,
          submit: "Save",
          cmd: "library.update",
          args: { library: library.id },
          fields: [
            { key: "name", label: "Name", value: library.name },
            { key: "description", label: "Description", value: library.description },
          ],
        },
      },
      pick("attach", "Attach", "t", "agent.attach", agents.filter((agent) => !users.includes(agent))),
      pick("detach", "Detach", "x", "agent.detach", users),
      { key: "delete", label: "Delete", hotkey: "d", isDanger: true, dialog: confirm(`Delete ${library.name}?`, ["Its building blocks stay installed.", `Agents using it: ${names(users)}`], "Delete", "library.delete", { library: library.id }) },
    ],
  }
}

const EXISTING_KIND = { agent: "Agent", skill: "Skill", command: "Command", mcp: "MCP server", plugin: "Plugin" }

function existingRow(item: ClaudeItem): Row {
  return {
    key: `existing:${item.key}`,
    title: item.name,
    tag: `${EXISTING_KIND[item.kind]}${item.isManaged ? " · managed" : ""}${item.protectedBy ? " · protected" : ""}`,
    detail: [...item.detail, ...(item.protectedBy ? ["", item.protectedBy] : [])],
    actions: item.protectedBy
      ? []
      : [
          {
            key: "delete",
            label: "Delete from system",
            hotkey: "d",
            isDanger: true,
            dialog: confirm(`Delete ${item.name}?`, describeRemoval(item), "Delete", "existing.remove", { item: item.key }),
          },
        ],
  }
}

/** The same item on the tab of its kind, where the kind goes without saying. */
function foreignRow(item: ClaudeItem, state: State): Row {
  const row = existingRow(item)
  return { ...row, actions: [...(item.link ? linkActions(linkResource(item.link), state) : []), ...row.actions], tag: item.kind === "command" ? `command · ${item.scope}` : item.scope, detail: [...row.detail, ...(item.protectedBy ? [] : ["", NOT_MANAGED])] }
}

const NOT_MANAGED = "Not installed through Orchestrator."

/** Tools of the running session: built-in ones and those of plugins get a row, MCP tools are grouped by server. */
function sessionRows(tools: SessionTool[], items: ClaudeItem[], state: State): { tools: Row[]; servers: Row[]; toolsOf: (name: string) => string[] } {
  const servers = new Map<string, string[]>()
  const single: Row[] = []
  for (const tool of tools) {
    const [, server, name] = tool.name.match(/^mcp__(.+?)__(.+)$/) ?? []
    if (server === PLUGIN_NAME) continue
    if (server && !tool.isPlugin) servers.set(server, [...(servers.get(server) ?? []), name])
    else single.push({ key: `session:${tool.name}`, title: tool.name, tag: tool.isPlugin ? "plugin" : "built-in", detail: [tool.description, "", tool.isPlugin ? "Added by a plugin." : "Part of Claude Code.", ...(BASE_NAMES.has(tool.name) ? ["Every agent made here has it."] : [])],
      actions: BASE_NAMES.has(tool.name) ? [] : linkActions(linkResource({ kind: "tool", name: tool.name }), state) })
  }
  const toolsOf = (name: string) => {
    const found = servers.get(normalizeMcpToolPart(name))
    return found ? ["", `${found.length} ${found.length === 1 ? "tool" : "tools"} in this session: ${found.join(", ")}`] : []
  }
  const configured = new Set([...items, ...Object.values(state.resources)].filter((item) => item.kind === "mcp").map((item) => normalizeMcpToolPart(item.name)))
  const rest = [...servers.keys()].filter((name) => !configured.has(name)).sort()
  return {
    toolsOf,
    tools: single.sort((a, b) => a.title.localeCompare(b.title)),
    servers: rest.map((name) => ({
      key: `session:mcp:${name}`,
      title: name.replace(/^claude_ai_/, "").replace(/_/g, " "),
      tag: name.startsWith("claude_ai_") ? "claude.ai" : name.startsWith("plugin_") ? "plugin" : "session",
      detail: ["Connected in this session, not set up in a configuration file on this machine.", ...toolsOf(name)],
      actions: linkActions(linkResource({ kind: "mcp", name }), state),
    })),
  }
}

export function cleanupDialog(left: ClaudeItem[], kept: number, deleted: number): Dialog {
  const item = left[0]
  return {
    kind: "menu",
    title: `Cleanup · ${left.length} undecided · ${kept} kept · ${deleted} deleted`,
    lines: [`${EXISTING_KIND[item.kind]}: ${item.name}`, ...item.detail],
    actions: [
      { key: "keep", label: "Keep", hotkey: "k", cmd: "cleanup.keep", args: { item: item.key } },
      { key: "delete", label: "Delete", hotkey: "d", isDanger: true, dialog: confirm(`Delete ${item.name}?`, describeRemoval(item), "Delete", "cleanup.delete", { item: item.key }) },
      { key: "keep-all", label: "Keep all", hotkey: "a", cmd: "cleanup.keepAll" },
      {
        key: "delete-all",
        label: "Delete all",
        hotkey: "x",
        isDanger: true,
        dialog: confirm(
          `Delete all ${left.length} undecided items?`,
          [...left.slice(0, 30).map((entry) => `- ${EXISTING_KIND[entry.kind]}: ${entry.name}`), ...(left.length > 30 ? [`… and ${left.length - 30} more`] : [])],
          "Delete all",
          "cleanup.deleteAll",
          { items: left.map((entry) => entry.key) },
        ),
      },
    ],
  }
}

export function buildView(state: State, items: ClaudeItem[], isCleanupDone: boolean, sessionTools: SessionTool[] = []): View {
  const install: Action = { key: "install", label: "Install from URL", hotkey: "a", dialog: installForm }
  const blocks = (kind: ResourceKind) =>
    Object.values(state.resources).filter((r) => r.kind === kind).sort(byName).map((r) => blockRow(r, state))
  // Below what Orchestrator manages, each tab lists what else is there.
  const foreign = (...kinds: Array<ClaudeItem["kind"]>) => items.filter((item) => kinds.includes(item.kind) && !item.isManaged && !(item.link && state.resources[linkId(item.link.kind, item.link.name)])).sort(byName).map((item) => foreignRow(item, state))
  const candidates = linkCandidates(items, sessionTools, state)
  const session = sessionRows(sessionTools, items, state)
  const withTools = (row: Row): Row => ({ ...row, detail: [...row.detail, ...session.toolsOf(row.title)] })
  const blockTab = (id: string, title: string, hint: string, rows: Row[]): Tab => ({ id, title, hint, rows, actions: [install] })
  return {
    isCleanupDone,
    tabs: [
      {
        id: "agents",
        title: "Agents",
        hint: "No agents yet.",
        rows: [...Object.values(state.agents).sort(byName).map((agent) => agentRow(agent, state, candidates)), ...foreign("agent")],
        actions: [
          { key: "new", label: "New agent", hotkey: "a", dialog: newAgentForm },
          { key: "import", label: "Import", hotkey: "i", dialog: importForm },
          { key: "from-opencode", label: "Copy from OpenCode", hotkey: "o", cmd: "opencode.list" },
        ],
      },
      blockTab("skills", "Skills", "No skills on this system yet.", [...blocks("skill"), ...foreign("skill", "command")]),
      blockTab("tools", "Tools", "No tools yet.", [...blocks("tool"), ...session.tools.filter((row) => !state.resources[linkId("tool", row.title)])]),
      blockTab("mcp", "MCP", "No MCP servers yet.", [...[...blocks("mcp"), ...foreign("mcp")].map(withTools), ...session.servers]),
      blockTab("plugins", "Plugins", "No plugins yet.", [...blocks("plugin"), ...foreign("plugin")]),
      {
        id: "libraries",
        title: "Libraries",
        hint: "No libraries yet. A library groups building blocks.",
        rows: Object.values(state.libraries).sort(byName).map((library) => libraryRow(library, state)),
        actions: [
          {
            key: "new",
            label: "New library",
            hotkey: "a",
            dialog: { kind: "form", title: "New library", submit: "Create", cmd: "library.create", fields: [{ key: "name", label: "Name" }, { key: "description", label: "Description" }] },
          },
        ],
      },
      {
        id: "existing",
        title: "Existing",
        hint: "Nothing found on this system.",
        rows: items.map(existingRow),
        actions: [
          { key: "rescan", label: "Rescan", hotkey: "r", cmd: "view" },
          { key: "cleanup", label: "Cleanup", hotkey: "w", cmd: "cleanup.restart" },
        ],
      },
    ],
  }
}
