/** @jsxImportSource @opentui/solid */
import { usePlugin, Plugin } from "@opencode/plugin/tui"
import { For, Show, Switch, Match, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import type {
  DialogAlertOptions,
  DialogConfirmOptions,
  DialogPromptOptions,
  DialogSelectOptions,
  KeymapCommand,
} from "@opencode/plugin/tui/context"
import type { BoxRenderable, ScrollBoxRenderable, TextareaRenderable } from "@opentui/core"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  applyBundle,
  buildBundle,
  copyToClipboard,
  encodeShareCode,
  linkedNames,
  findImportConflicts,
  parseBundleText,
  saveBundleFile,
  validateBundle,
  type Bundle,
} from "./shared/bundle.ts"
import {
  InstallError,
  buildCatalogSkill,
  detectSource,
  fetchURL,
  skillDirectoryExists,
  updateResourceInState,
  upsertMcpResource,
  upsertPluginResource,
  upsertSkillResource,
  upsertToolResource,
  type CatalogInstall,
  type SkillInstall,
} from "./shared/install.ts"
import { loadCleanupProgress, saveCleanupProgress, type CleanupProgress } from "./shared/cleanup.ts"
import {
  describeRemoval,
  emptyExistingScan,
  existingAgentsUsing,
  existingAttachedCount,
  existingDisplayName,
  existingKindLabel,
  existingSummary,
  prettyPath,
  removeExisting,
  scanExisting,
  type ExistingAgent,
  type ExistingItem,
  type ExistingMcp,
  type ExistingPlugin,
  type ExistingScanResult,
  type ExistingSkill,
  type ExistingTool,
} from "./shared/existing.ts"
import {
  addResourceToLibrary,
  agentModelLabel,
  agentsUsingLibrary,
  agentsUsingResource,
  attachLibraryToAgent,
  attachToAgent,
  createAgent,
  createLibrary,
  deleteAgent,
  deleteLibrary,
  detachFromAgent,
  detachLibraryFromAgent,
  parseHeadersInput,
  removeResourceFromLibrary,
  removeResource,
  setMcpDetails,
  setPluginToolNames,
  setToolDescription,
  updateAgent,
  updateLibrary,
  validateAgentId,
  type AgentPatch,
} from "./shared/ops.ts"
import { ensureLink, isLinked, linkId, linkResource, linkTargetOf } from "./shared/links.ts"
import { resolveAgentResources } from "./shared/permissions.ts"
import {
  cloneState,
  loadState,
  normalizeMcpToolPart,
  nowIso,
  saveState,
  slugify,
  toolPermissionAction,
  type AgentDef,
  type AgentMode,
  type Library,
  type Resource,
  type ResourceKind,
  type State,
} from "./shared/state.ts"

/* ------------------------------------------------------------------ */
/* Static presentation data                                           */
/* ------------------------------------------------------------------ */

const TABS = [
  { id: "agents", label: "Agents", key: "1" },
  { id: "skills", label: "Skills", key: "2" },
  { id: "tools", label: "Tools", key: "3" },
  { id: "mcp", label: "MCP", key: "4" },
  { id: "plugins", label: "Plugins", key: "5" },
  { id: "libraries", label: "Libraries", key: "6" },
  { id: "install", label: "Install", key: "7" },
  { id: "import", label: "Import", key: "8" },
  { id: "existing", label: "Existing", key: "9" },
] as const

type Tab = (typeof TABS)[number]["id"]

const KIND_BY_TAB: Partial<Record<Tab, ResourceKind>> = {
  skills: "skill",
  tools: "tool",
  mcp: "mcp",
  plugins: "plugin",
}

/** Row ids of items found on the system, to keep them apart from resource and agent ids. */
const EXISTING_ROW = "existing:"

const KIND_LABEL: Record<ResourceKind, string> = {
  skill: "Skill",
  tool: "Tool",
  mcp: "MCP server",
  plugin: "Plugin",
}

const KIND_HINT: Record<ResourceKind, string> = {
  skill: "a install URL · t attach to agent · l add to library · u re-download · d remove",
  tool: "t attach · l add to library · e edit description · u refresh manifest · d remove",
  mcp: "t attach · l add to library · e edit endpoint/headers · u re-apply · d remove",
  plugin: "t attach · l add to library · e allowed tool names · u update plugin · d remove",
}

const AGENT_MODES: Array<{ title: string; value: AgentMode; description: string }> = [
  { title: "Primary", value: "primary", description: "Selectable as the main agent of a session" },
  { title: "Subagent", value: "subagent", description: "Only callable by other agents as a subagent" },
  { title: "All", value: "all", description: "Usable as primary agent and as subagent" },
]

const INSTALL_KINDS: Array<{ tag: string; example: string; note: string }> = [
  {
    tag: "Skill",
    example: "https://example.com/skills/release/SKILL.md",
    note: "Single skill file. Referenced support files (references/, scripts/, assets/, templates/) are downloaded too.",
  },
  {
    tag: "Catalog",
    example: "https://example.com/skills/index.json",
    note: 'Skill catalog in OpenCode format: { "skills": [ { "name", "version", "files" } ] }. Install one or all.',
  },
  {
    tag: "Tool",
    example: "https://example.com/tools/weather.json",
    note: "Custom HTTP tool manifest: name, description, input JSON schema, request (method, url, headers, body).",
  },
  {
    tag: "MCP",
    example: "https://mcp.example.com/mcp",
    note: "Remote MCP server endpoint (Streamable HTTP or SSE). Installed as a managed MCP server.",
  },
  {
    tag: "Plugin",
    example: "https://www.npmjs.com/package/… · https://github.com/owner/repo",
    note: "OpenCode plugin via `opencode plugin add`. Set the tool names agents may use afterwards (e key).",
  },
  {
    tag: "Agent",
    example: "https://example.com/share/agent.ocorch.json",
    note: "Complete agent bundle exported from Orchestrator. Opens in the Import flow.",
  },
]

const INSTALL_TIPS: Array<{ tag: string; text: string }> = [
  { tag: "Share code", text: "ocorch:v1:… from the Share action (also in the .ocorch.txt file)" },
  { tag: "Bundle URL", text: "https://…/agent.ocorch.json served by any static host" },
  { tag: "File path", text: "~/…/agent.ocorch.json or a .ocorch.txt share code file" },
]

/* ------------------------------------------------------------------ */
/* Pure helpers                                                       */
/* ------------------------------------------------------------------ */

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function truncate(input: string, max: number): string {
  const single = input.replace(/\s+/g, " ").trim()
  if (max <= 1) return single.slice(0, Math.max(0, max))
  return single.length > max ? `${single.slice(0, max - 1)}…` : single
}

function hostOf(url: string | undefined): string {
  if (!url) return "local"
  try {
    return new URL(url).host
  } catch {
    return truncate(url, 24)
  }
}

function promptPreview(system: string): string {
  const lines = system.replace(/\r\n/g, "\n").split("\n")
  const head = lines.slice(0, 10).join("\n")
  return lines.length > 10 ? `${head}\n… (${lines.length - 10} more lines)` : head
}

function serializeHeaders(headers: Record<string, string> | undefined): string {
  if (!headers) return ""
  return Object.entries(headers)
    .map(([key, value]) => `${key}: ${value}`)
    .join(", ")
}

function headersValue(input: string): Record<string, string> | undefined {
  const trimmed = input.trim()
  if (!trimmed) return undefined
  return parseHeadersInput(trimmed)
}

function toolInputNames(resource: Resource): string[] {
  const props = (resource.manifest?.input as { properties?: Record<string, unknown> } | undefined)?.properties
  return props ? Object.keys(props) : []
}

interface Row {
  id: string
  title: string
  tag?: string
  sub?: string
}

/* ------------------------------------------------------------------ */
/* Custom dialogs (module scope components using usePlugin)           */
/* ------------------------------------------------------------------ */

interface PromptEditorProps {
  title: string
  hint: string
  initial: string
  placeholder?: string
  onDone: (value: string | undefined) => void
}

function PromptEditorDialog(props: PromptEditorProps) {
  const ctx = usePlugin()
  const theme = ctx.theme
  let area: TextareaRenderable | undefined
  const save = () => props.onDone(area?.plainText ?? "")
  ctx.keymap.layer(() => ({
    mode: "modal",
    priority: 2,
    commands: [
      { bind: "escape", run: () => props.onDone(undefined) },
      { bind: "ctrl+s", run: save },
    ],
  }))
  return (
    <box flexDirection="column" width="100%" gap={1}>
      <text fg={theme.text.base} attributes={1}>
        {props.title}
      </text>
      <text fg={theme.text.muted} wrapMode="word">
        {props.hint}
      </text>
      <textarea
        ref={(el: TextareaRenderable) => {
          area = el
          setTimeout(() => {
            try {
              el.gotoBufferEnd()
            } catch {
              // older OpenTUI without gotoBufferEnd
            }
          }, 0)
        }}
        initialValue={props.initial}
        focused
        width="100%"
        height={14}
        wrapMode="word"
        textColor={theme.text.base}
        backgroundColor={theme.background.raised.base}
        focusedTextColor={theme.text.base}
        focusedBackgroundColor={theme.background.raised.base}
        placeholder={props.placeholder ?? "Write here…"}
        placeholderColor={theme.text.faint}
        onSubmit={save}
      />
      <text fg={theme.text.faint}>Enter or Ctrl+S: save · Ctrl+J (or Alt+Enter): new line · Esc: cancel</text>
    </box>
  )
}

/* ------------------------------------------------------------------ */
/* Plugin definition                                                  */
/* ------------------------------------------------------------------ */

export default Plugin.define({
  id: "opencode.orchestrator",
  setup(context) {
    const [state, setState] = createSignal<State>(loadState())
    const [tab, setTab] = createSignal<Tab>("agents")
    const [existing, setExisting] = createSignal<ExistingScanResult>(emptyExistingScan())
    const [cleanup, setCleanup] = createSignal(false)
    const [progress, setProgress] = createSignal<CleanupProgress>(loadCleanupProgress())
    const [wizardIndex, setWizardIndex] = createSignal(0)
    const [index, setIndex] = createSignal(0)
    const [mounted, setMounted] = createSignal(false)
    const [modalOpen, setModalOpen] = createSignal(false)
    const [busy, setBusy] = createSignal<string | undefined>(undefined)

    /* ---------------- core state helpers ---------------- */

    const refresh = () => {
      const s = loadState()
      setState(s)
      setExisting(scanExisting(s))
    }

    const mutate = (fn: (draft: State) => void) => {
      const draft = cloneState(state())
      fn(draft)
      saveState(draft)
      setState(draft)
      setExisting(scanExisting(draft))
    }

    const notify = (message: string, variant: "success" | "error" | "info" | "warning" = "success") => {
      context.ui.toast.show({
        title: "Orchestrator",
        message,
        variant,
        duration: variant === "error" ? 7000 : 3500,
      })
    }

    const fail = (prefix: string, error: unknown) => notify(`${prefix}: ${errorMessage(error)}`, "error")

    const withBusy = async (label: string, fn: () => Promise<void>) => {
      if (busy()) {
        notify(`Still working: ${busy()}`, "info")
        return
      }
      setBusy(label)
      try {
        await fn()
      } catch (error) {
        fail(label, error)
      } finally {
        setBusy(undefined)
        refresh()
      }
    }

    const ask = async <T,>(fn: () => Promise<T | undefined>): Promise<T | undefined> => {
      if (modalOpen()) return undefined
      setModalOpen(true)
      try {
        return await fn()
      } finally {
        setModalOpen(false)
      }
    }

    const prompt = (options: DialogPromptOptions) => ask(() => context.ui.dialog.prompt(options))

    const confirm = (options: DialogConfirmOptions) => ask(() => context.ui.dialog.confirm(options))

    const alert = (options: DialogAlertOptions) => ask(() => context.ui.dialog.alert(options))

    const selectDialog = <T,>(options: DialogSelectOptions<T>) => ask(() => context.ui.dialog.select<T>(options))

    function customDialog<T>(
      size: "medium" | "large" | "xlarge",
      render: (finish: (value: T | undefined) => void) => JSX.Element,
    ): Promise<T | undefined> {
      setModalOpen(true)
      return new Promise((resolve) => {
        let settled = false
        const finish = (value: T | undefined) => {
          if (settled) return
          settled = true
          setModalOpen(false)
          context.ui.dialog.clear()
          resolve(value)
        }
        context.ui.dialog.show(
          () => render(finish),
          () => {
            if (settled) return
            settled = true
            setModalOpen(false)
            resolve(undefined)
          },
        )
        context.ui.dialog.set({ size, centered: true })
      })
    }

    const editText = (title: string, hint: string, initial: string, placeholder?: string) =>
      customDialog<string>("large", (finish) => (
        <PromptEditorDialog title={title} hint={hint} initial={initial} placeholder={placeholder} onDone={finish} />
      ))

    const runCli = (args: string[], timeout = 180000): { ok: boolean; output: string } => {
      try {
        const result = spawnSync("opencode", args, {
          encoding: "utf8",
          timeout,
          env: { ...process.env, NO_COLOR: "1" },
        })
        const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim()
        if (result.error) {
          return { ok: false, output: `${result.error.message}${output ? `\n${output}` : ""}` }
        }
        return { ok: result.status === 0, output: output.slice(0, 700) }
      } catch (error) {
        return { ok: false, output: errorMessage(error) }
      }
    }

    /* ---------------- derived data ---------------- */

    /** What is on the system for a building block or agent tab without being managed by Orchestrator. */
    const foreignItems = (id: Tab): ExistingItem[] => {
      const kind = id === "agents" ? "agent" : KIND_BY_TAB[id]
      return existing()
        .items.filter((item) => item.kind === kind && !item.managed && !isLinkedItem(item))
        .sort((a, b) => existingDisplayName(a).localeCompare(existingDisplayName(b)))
    }

    const isLinkedItem = (item: ExistingItem): boolean => {
      const target = linkTargetOf(item)
      return Boolean(target && state().resources[linkId(target.kind, target.name)])
    }

    /** What is on the system and could be attached, but is not a building block yet. */
    const linkCandidates = (): Resource[] =>
      (["skills", "tools", "mcp", "plugins"] as const).flatMap((id) =>
        foreignItems(id).flatMap((item) => {
          const target = linkTargetOf(item)
          return target ? [linkResource(target)] : []
        }),
      )

    const foreignRows = (id: Tab): Row[] =>
      foreignItems(id).map((item) => ({
        id: `${EXISTING_ROW}${item.key}`,
        title: truncate(existingDisplayName(item), 22),
        tag: "existing",
        sub: truncate(existingSummary(item), 34),
      }))

    const rows = createMemo<Row[]>(() => {
      const s = state()
      const current = tab()
      if (current === "existing") {
        return existing().items.map((item) => ({
          id: item.key,
          title: truncate(existingDisplayName(item), 24),
          tag: truncate(item.kind, 8),
          sub: truncate(existingSummary(item), 42),
        }))
      }
      if (current === "agents") {
        return Object.values(s.agents)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((agent): Row => {
            const resolved = resolveAgentResources(agent, s)
            return {
              id: agent.id,
              title: truncate(agent.name, 24),
              tag: agent.mode,
              sub: truncate(
                `${resolved.length} block${resolved.length === 1 ? "" : "s"}${
                  agent.libraries.length ? ` · ${agent.libraries.length} librar${agent.libraries.length === 1 ? "y" : "ies"}` : ""
                }${agent.system.trim() ? "" : " · no prompt"}`,
                34,
              ),
            }
          })
          .concat(foreignRows(current))
      }
      const kind = KIND_BY_TAB[current]
      if (kind) {
        return Object.values(s.resources)
          .filter((resource) => resource.kind === kind)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((resource): Row => {
            let tag = isLinked(resource) ? "linked" : resource.version ? `v${resource.version}` : ""
            if (!tag && resource.kind === "mcp") tag = "remote"
            if (!tag && resource.kind === "plugin") tag = "plugin"
            let sub = resource.description ?? ""
            if (!sub && resource.kind === "mcp") sub = resource.url ?? ""
            if (!sub && resource.kind === "plugin") sub = resource.spec ?? ""
            return {
              id: resource.id,
              title: truncate(resource.name, 22),
              tag: truncate(tag, 8),
              sub: sub ? truncate(sub, 34) : undefined,
            }
          })
          .concat(foreignRows(current))
      }
      if (current === "libraries") {
        return Object.values(s.libraries)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((library) => ({
            id: library.id,
            title: truncate(library.name, 24),
            tag: `${library.resourceIds.length}`,
            sub: truncate(library.description || `${library.resourceIds.length} building block(s)`, 34),
          }))
      }
      return []
    })

    const currentIndex = createMemo(() => Math.min(index(), Math.max(0, rows().length - 1)))
    const selectedRow = createMemo(() => rows()[currentIndex()])

    const selectedAgent = createMemo<AgentDef | undefined>(() => {
      if (tab() !== "agents") return undefined
      const row = selectedRow()
      return row ? state().agents[row.id] : undefined
    })

    const selectedResource = createMemo<Resource | undefined>(() => {
      const kind = KIND_BY_TAB[tab()]
      if (!kind) return undefined
      const row = selectedRow()
      const resource = row ? state().resources[row.id] : undefined
      return resource && resource.kind === kind ? resource : undefined
    })

    /** The selected building block, or the link an item found on the system would become. */
    const attachable = (): Resource | undefined => {
      const item = tab() === "existing" ? undefined : selectedExisting()
      const target = item && linkTargetOf(item)
      return target ? linkResource(target) : selectedResource()
    }

    const selectedLibrary = createMemo<Library | undefined>(() => {
      if (tab() !== "libraries") return undefined
      const row = selectedRow()
      return row ? state().libraries[row.id] : undefined
    })

    const selectedExisting = createMemo<ExistingItem | undefined>(() => {
      const row = selectedRow()
      if (!row) return undefined
      if (tab() === "existing") return existing().items.find((item) => item.key === row.id)
      if (!row.id.startsWith(EXISTING_ROW)) return undefined
      return existing().items.find((item) => item.key === row.id.slice(EXISTING_ROW.length))
    })

    const listTitle = createMemo(() => {
      switch (tab()) {
        case "agents":
          return "Agents"
        case "skills":
          return "Skills"
        case "tools":
          return "Custom tools"
        case "mcp":
          return "MCP servers"
        case "plugins":
          return "Plugins"
        case "libraries":
          return "Libraries"
        case "existing":
          return "Existing on system"
        default:
          return ""
      }
    })

    const emptyHint = createMemo(() => {
      switch (tab()) {
        case "agents":
          return "No agents yet.\n\nPress a to create your first agent.\nAgents show up in OpenCode's agent picker right after saving."
        case "skills":
          return "No skills installed.\n\nPress a to install a skill or catalog from a URL.\nInstalled skills live in ~/.config/opencode/skills."
        case "tools":
          return "No custom tools installed.\n\nPress a and paste a tool manifest URL."
        case "mcp":
          return "No MCP servers installed.\n\nPress a and paste an MCP endpoint URL (…/mcp)."
        case "plugins":
          return "No plugins registered.\n\nPress a and paste an npm or GitHub plugin URL."
        case "libraries":
          return "No libraries yet.\n\nPress a to create a library, then add building blocks from the Skills, Tools, MCP and Plugins tabs (l)."
        case "existing":
          return "Nothing discovered on this system.\n\nOrchestrator scans OpenCode config files, agent folders (agents/agent/modes/mode), OpenCode skill folders, MCP servers, plugins and tool settings. Claude Code plugins/skills and other-agent compatibility folders are ignored.\n\nPress r to rescan."
        default:
          return ""
      }
    })

    const footerHints = createMemo(() => {
      if (tab() !== "existing" && selectedExisting()) return "↑↓ select · enter menu · t attach · l library · d delete from system · a new"
      switch (tab()) {
        case "agents":
          return "↑↓ select · enter menu · a new · p prompt · e details · t attach · x detach · s share · d delete"
        case "skills":
        case "tools":
        case "mcp":
        case "plugins":
          return "↑↓ select · enter menu · a install URL · t attach · l library · u update · e edit · d remove"
        case "libraries":
          return "↑↓ select · enter menu · a new · e details · m manage blocks · t attach · x detach · d delete"
        case "install":
          return "a install from URL · i install from URL · ←→ switch tab · esc home"
        case "import":
          return "a import agent · i install from URL · ←→ switch tab · esc home"
        case "existing":
          return "↑↓ select · enter menu · d delete · w cleanup wizard · r rescan · pgup/pgdn scroll"
        default:
          return ""
      }
    })

    const tabCount = (id: Tab): number => {
      const s = state()
      switch (id) {
        case "agents":
          return Object.keys(s.agents).length + foreignItems(id).length
        case "skills":
          return Object.values(s.resources).filter((r) => r.kind === "skill").length + foreignItems(id).length
        case "tools":
          return Object.values(s.resources).filter((r) => r.kind === "tool").length + foreignItems(id).length
        case "mcp":
          return Object.values(s.resources).filter((r) => r.kind === "mcp").length + foreignItems(id).length
        case "plugins":
          return Object.values(s.resources).filter((r) => r.kind === "plugin").length + foreignItems(id).length
        case "libraries":
          return Object.keys(s.libraries).length
        case "existing":
          return existing().items.length
        default:
          return 0
      }
    }

    /* ---------------- navigation ---------------- */

    const refreshExisting = (announce = false) => {
      const result = scanExisting(state())
      setExisting(result)
      if (announce) {
        if (result.warnings.length > 0) {
          notify(`Scanned ${result.items.length} item(s) with ${result.warnings.length} warning(s): ${truncate(result.warnings[0], 120)}`, "warning")
        } else {
          notify(`Scanned ${result.items.length} item(s) from OpenCode config, agents, skills, MCP, plugins and tools.`, "info")
        }
      }
    }

    const selectTab = (next: Tab) => {
      if (next === "existing") refreshExisting()
      if (tab() !== next) {
        setTab(next)
        setIndex(0)
      }
    }

    const focusRow = (id: string) => {
      const found = rows().findIndex((row) => row.id === id)
      if (found >= 0) setIndex(found)
    }

    const move = (delta: number) => {
      const count = rows().length
      if (count === 0) return
      setIndex((currentIndex() + delta + count) % count)
    }

    const scrollDetail = (direction: 1 | -1) => {
      try {
        const target = cleanup() ? wizardScroll : detailScroll
        target?.scrollBy(direction, "viewport")
      } catch {
        // scrolling is best-effort
      }
    }

    const cycleTab = (delta: number) => {
      const current = TABS.findIndex((item) => item.id === tab())
      const next = TABS[(current + delta + TABS.length) % TABS.length]
      selectTab(next.id)
    }

    const openPage = () => {
      refresh()
      context.ui.router.navigate({ type: "plugin", name: "orchestrator" })
    }

    const goHome = () => {
      context.ui.router.navigate({ type: "home" })
    }

    const routeIsOurs = () => {
      const route = context.ui.router.current()
      return route.type === "plugin" && route.name === "orchestrator"
    }

    const keysEnabled = () => mounted() && !modalOpen() && !busy() && routeIsOurs()

    /* ---------------- agent actions ---------------- */

    const agentNew = async () => {
      const name = await prompt({
        title: "New agent · Name",
        description: "Display name shown in OpenCode's agent picker.",
        placeholder: "Release Engineer",
      })
      if (name === undefined) return
      if (!name.trim()) {
        notify("Agent name must not be empty.", "error")
        return
      }
      const draft = cloneState(state())
      let suggested = ""
      try {
        suggested = createAgent(draft, { name: name.trim() }).id
      } catch (error) {
        notify(errorMessage(error), "error")
        return
      }
      const idInput = await prompt({
        title: "New agent · Agent ID",
        description: 'Unique lowercase id used by OpenCode ("/agent <id>" and @-mentions). Letters, digits, "_" and "-".',
        placeholder: suggested,
        value: suggested,
      })
      if (idInput === undefined) return
      let id: string
      try {
        id = validateAgentId(idInput, state())
      } catch (error) {
        notify(errorMessage(error), "error")
        return
      }
      const system = await editText(
        `System prompt · ${name.trim()}`,
        "Describe the agent's role, rules, tools and workflow. You can edit this at any time with p.",
        "",
        "You are a release engineer. Your job is to…",
      )
      if (system === undefined) return
      try {
        mutate((draftState) => {
          createAgent(draftState, { id, name: name.trim(), system })
        })
        notify(`Agent "${name.trim()}" created and available in OpenCode.`, "success")
        selectTab("agents")
        focusRow(id)
      } catch (error) {
        fail("Could not create agent", error)
      }
    }

    const agentEditPrompt = async () => {
      const agent = selectedAgent()
      if (!agent) {
        notify("Select an agent first (or press a to create one).", "info")
        return
      }
      const system = await editText(
        `System prompt · ${agent.name}`,
        "Describe the agent's role, rules, tools and workflow. Saves apply live in OpenCode.",
        agent.system,
        "You are a release engineer. Your job is to…",
      )
      if (system === undefined) return
      try {
        mutate((draft) => {
          updateAgent(draft, agent.id, { system })
        })
        notify(`System prompt of "${agent.name}" saved.`, "success")
      } catch (error) {
        fail("Could not save prompt", error)
      }
    }

    const agentEditDetails = async () => {
      const agent = selectedAgent()
      if (!agent) {
        notify("Select an agent first (or press a to create one).", "info")
        return
      }
      const name = await prompt({ title: "Edit agent · Name", value: agent.name })
      if (name === undefined) return
      const description = await prompt({
        title: "Edit agent · Description",
        description: "Short summary shown in OpenCode's agent picker.",
        placeholder: "Plans and ships releases",
        value: agent.description,
      })
      if (description === undefined) return
      const mode = await selectDialog<AgentMode>({
        title: "Edit agent · Mode",
        current: agent.mode,
        options: AGENT_MODES.map((entry) => ({ ...entry })),
      })
      if (mode === undefined) return
      const model = await prompt({
        title: "Edit agent · Model",
        description: 'Format: "provider/model" or "provider/model#variant". Leave empty to inherit the session model.',
        placeholder: "inherit session model",
        value: agent.model ?? "",
      })
      if (model === undefined) return
      const modelValue = model.trim()
      if (modelValue && !/^[^/\s]+\/[^\s]+$/.test(modelValue)) {
        notify('Model must look like "provider/model" or "provider/model#variant".', "error")
        return
      }
      try {
        const patch: AgentPatch = { name: name.trim(), description, mode, model: modelValue }
        mutate((draft) => {
          updateAgent(draft, agent.id, patch)
        })
        notify(`Agent "${name.trim()}" updated (model: ${modelValue || "inherit"}).`, "success")
      } catch (error) {
        fail("Could not update agent", error)
      }
    }

    const agentDelete = async () => {
      const agent = selectedAgent()
      if (!agent) {
        notify("Select an agent first.", "info")
        return
      }
      const ok = await confirm({
        title: `Delete agent "${agent.name}"?`,
        message: `The agent "${agent.id}" is removed from OpenCode immediately. Installed building blocks and libraries stay.`,
        label: { confirm: "Delete agent", cancel: "Cancel" },
      })
      if (!ok) return
      try {
        mutate((draft) => {
          deleteAgent(draft, agent.id)
        })
        notify(`Agent "${agent.name}" deleted.`, "success")
      } catch (error) {
        fail("Could not delete agent", error)
      }
    }

    const agentAttach = async () => {
      const agent = selectedAgent()
      if (!agent) {
        notify("Select an agent first (or press a to create one).", "info")
        return
      }
      const s = state()
      const available = resolveAgentResources(agent, s).map((resource) => resource.id)
      const options: Array<{ title: string; value: string; description?: string; category?: string }> = []
      const links = linkCandidates()
      for (const resource of [...Object.values(s.resources), ...links].sort((a, b) => a.name.localeCompare(b.name))) {
        if (available.includes(resource.id)) continue
        options.push({
          title: resource.name,
          value: `r:${resource.id}`,
          description: resource.description || resource.originUrl || resource.id,
          category: KIND_LABEL[resource.kind],
        })
      }
      for (const library of Object.values(s.libraries).sort((a, b) => a.name.localeCompare(b.name))) {
        if (agent.libraries.includes(library.id)) continue
        options.push({
          title: library.name,
          value: `l:${library.id}`,
          description: `${library.resourceIds.length} building block(s) — attach the whole library`,
          category: "Library",
        })
      }
      if (options.length === 0) {
        notify(
          Object.keys(s.resources).length === 0 && links.length === 0 && Object.keys(s.libraries).length === 0
            ? "Nothing to attach yet. Install a skill, tool, MCP server or plugin first (press 7)."
            : "Everything is already attached to this agent.",
          "info",
        )
        return
      }
      const choice = await selectDialog<string>({
        title: `Attach to "${agent.name}"`,
        placeholder: "Filter building blocks and libraries…",
        options,
      })
      if (!choice) return
      try {
        const [prefix, rest] = [choice.slice(0, 1), choice.slice(2)]
        mutate((draft) => {
          const link = links.find((one) => one.id === rest)
          if (prefix === "r" && link) ensureLink(draft, link)
          if (prefix === "r") attachToAgent(draft, agent.id, rest)
          else attachLibraryToAgent(draft, agent.id, rest)
        })
        const label = prefix === "r" ? state().resources[rest]?.name : state().libraries[rest]?.name
        notify(`Attached "${label ?? rest}" to "${agent.name}".`, "success")
      } catch (error) {
        fail("Could not attach", error)
      }
    }

    const agentDetach = async () => {
      const agent = selectedAgent()
      if (!agent) {
        notify("Select an agent first.", "info")
        return
      }
      const s = state()
      const options: Array<{ title: string; value: string; description?: string; category?: string }> = []
      for (const id of agent.attached) {
        const resource = s.resources[id]
        if (resource) {
          options.push({
            title: resource.name,
            value: `r:${id}`,
            description: KIND_LABEL[resource.kind],
            category: "Directly attached",
          })
        }
      }
      for (const id of agent.libraries) {
        const library = s.libraries[id]
        if (library) {
          options.push({
            title: library.name,
            value: `l:${id}`,
            description: `${library.resourceIds.length} building block(s)`,
            category: "Libraries",
          })
        }
      }
      if (options.length === 0) {
        notify(`"${agent.name}" has no directly attached building blocks or libraries.`, "info")
        return
      }
      const choice = await selectDialog<string>({
        title: `Detach from "${agent.name}"`,
        options,
      })
      if (!choice) return
      try {
        const prefix = choice.slice(0, 1)
        const rest = choice.slice(2)
        mutate((draft) => {
          if (prefix === "r") detachFromAgent(draft, agent.id, rest)
          else detachLibraryFromAgent(draft, agent.id, rest)
        })
        notify(`Detached from "${agent.name}".`, "success")
      } catch (error) {
        fail("Could not detach", error)
      }
    }

    const agentShare = async () => {
      const agent = selectedAgent()
      if (!agent) {
        notify("Select an agent first.", "info")
        return
      }
      try {
        const bundle = buildBundle(state(), agent.id)
        const files = saveBundleFile(bundle)
        const code = encodeShareCode(bundle)
        const copied = copyToClipboard(code)
        const fmt = (file: string) => {
          try {
            return context.ui.format.path(file)
          } catch {
            return file
          }
        }
        const pluginNote = bundle.resources.some((resource) => resource.kind === "plugin")
          ? "\n\nThis agent references plugins. The recipient still needs them installed via opencode plugin add <spec>."
          : ""
        const linked = linkedNames(state(), agent.id)
        const linkNote = linked.length ? `\n\nNot included, because it was not installed through Orchestrator: ${linked.join(", ")}.` : ""
        await alert({
          title: `Share agent "${agent.name}"`,
          message: [
            `Bundle (${bundle.resources.length} building block(s), ${bundle.libraries.length} library(ies)) written to:`,
            fmt(files.file),
            "",
            `Share code (${code.length} chars) ${copied ? "copied to your clipboard" : "saved to"}:`,
            fmt(files.codeFile),
            "",
            "Import it on another OpenCode: Orchestrator → Import (8), then paste the share code, the file path or a URL hosting the bundle JSON.",
          ].join("\n") + pluginNote + linkNote,
        })
        notify(`Share bundle and code saved${copied ? " (code copied to clipboard)" : ""}.`, "success")
      } catch (error) {
        fail("Could not share agent", error)
      }
    }

    const agentMenu = async () => {
      const agent = selectedAgent()
      if (!agent) {
        notify("Create an agent first (press a).", "info")
        return
      }
      const action = await selectDialog<string>({
        title: `Agent · ${agent.name}`,
        options: [
          { title: "Attach building block or library…", value: "attach", description: "Skills, tools, MCP servers, plugins or whole libraries" },
          { title: "Detach building block or library…", value: "detach" },
          { title: "Edit system prompt", value: "prompt", description: "Multi-line editor · Enter/Ctrl+S saves · Ctrl+J new line" },
          { title: "Edit details", value: "details", description: "Name, description, mode, model" },
          { title: "Share agent", value: "share", description: "Bundle file + compact ocorch share code copied to clipboard" },
          { title: "Delete agent", value: "delete" },
        ],
      })
      if (action === "attach") await agentAttach()
      else if (action === "detach") await agentDetach()
      else if (action === "prompt") await agentEditPrompt()
      else if (action === "details") await agentEditDetails()
      else if (action === "share") await agentShare()
      else if (action === "delete") await agentDelete()
    }

    /* ---------------- resource actions ---------------- */

    const applySkill = async (skill: SkillInstall, originUrl: string): Promise<string | undefined> => {
      const resourceId = `skill:${skill.skillId}`
      const existing = state().resources[resourceId]
      const folderExists = skillDirectoryExists(skill.skillId)
      const conflictingSource = Boolean(existing) && existing.source?.url !== skill.source.url
      if (conflictingSource) {
        const ok = await confirm({
          title: `Replace skill "${existing!.name}"?`,
          message: `Skill id "${skill.skillId}" is already managed by Orchestrator from ${existing!.originUrl ?? existing!.source?.url ?? "another source"}. Overwrite it with "${skill.name}" from ${originUrl}?`,
          label: { confirm: "Overwrite skill", cancel: "Cancel" },
        })
        if (!ok) return undefined
      } else if (!existing && folderExists) {
        const ok = await confirm({
          title: `Overwrite unmanaged skill folder "${skill.skillId}"?`,
          message: `~/.config/opencode/skills/${skill.skillId}/ already exists and is not managed by Orchestrator. Overwrite its files with "${skill.name}"?`,
          label: { confirm: "Overwrite folder", cancel: "Cancel" },
        })
        if (!ok) return undefined
      }
      const overwrite = Boolean(existing) || folderExists
      mutate((draft) => {
        upsertSkillResource(draft, skill, { overwrite })
      })
      return resourceId
    }

    const installSkill = async (skill: SkillInstall, originUrl: string) => {
      const id = await applySkill(skill, originUrl)
      if (!id) return
      selectTab("skills")
      focusRow(id)
      notify(`Skill "${skill.name}" installed. Attach it to an agent with t.`, "success")
    }

    const installCatalog = async (catalog: CatalogInstall, catalogUrl: string) => {
      const entries = catalog.entries
      if (entries.length === 0) throw new InstallError("This skill catalog does not list any skills.")
      const ALL = "__all__"
      const options: Array<{ title: string; value: string; description?: string; footer?: string }> = entries.map((entry) => ({
        title: entry.name,
        value: entry.name,
        description: `${entry.files.length} file(s) · ${entry.files.slice(0, 4).join(", ")}`,
        footer: entry.version !== undefined ? `v${entry.version}` : undefined,
      }))
      if (entries.length > 1) {
        options.unshift({
          title: `Install all ${entries.length} skills`,
          value: ALL,
          description: "Fetch and register every skill listed in this catalog",
        })
      }
      const choice = await selectDialog<string>({
        title: `Skill catalog · ${hostOf(catalogUrl)}`,
        options,
      })
      if (!choice) return
      const selected = choice === ALL ? entries : entries.filter((entry) => entry.name === choice)
      let installed = 0
      let firstId: string | undefined
      for (const entry of selected) {
        const skill = await buildCatalogSkill(catalog, entry)
        const id = await applySkill(skill, catalogUrl)
        if (id) {
          installed += 1
          firstId = firstId ?? id
        }
      }
      if (installed === 0) return
      selectTab("skills")
      if (firstId) focusRow(firstId)
      notify(
        installed === 1
          ? `Skill "${selected[0].name}" installed. Attach it to an agent with t.`
          : `${installed} skill(s) installed from the catalog. Attach them to agents with t.`,
        "success",
      )
    }

    const installToolManifest = async (manifest: NonNullable<Resource["manifest"]>, originUrl: string) => {
      const ok = await confirm({
        title: `Install tool "${manifest.name}"?`,
        message: `${manifest.description}\n\n${manifest.request.method ?? "GET"} ${manifest.request.url}`,
        label: { confirm: "Install tool", cancel: "Cancel" },
      })
      if (!ok) return
      mutate((draft) => {
        upsertToolResource(draft, manifest, originUrl)
      })
      selectTab("tools")
      focusRow(`tool:${manifest.name}`)
      notify(`Tool "${manifest.name}" installed. Attach it to an agent with t.`, "success")
    }

    const installMcp = async (detection: { name: string; url: string; headers?: Record<string, string>; originUrl: string }) => {
      const nameInput = await prompt({
        title: "Install MCP server · Name",
        description: `Endpoint: ${detection.url}\nLowercase letters, digits, "_" or "-".`,
        placeholder: detection.name,
        value: detection.name,
      })
      if (nameInput === undefined) return
      const name = nameInput.trim().toLowerCase()
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) {
        notify('MCP server name must be 1-32 characters: lowercase letters, digits, "_" or "-".', "error")
        return
      }
      const existing = state().resources[`mcp:${name}`]
      if (existing) {
        const ok = await confirm({
          title: `Replace MCP server "${name}"?`,
          message: `Already configured as ${existing.url}. Replace it with ${detection.url}?`,
          label: { confirm: "Replace server", cancel: "Cancel" },
        })
        if (!ok) return
      }
      mutate((draft) => {
        upsertMcpResource(draft, {
          name,
          url: detection.url,
          headers: detection.headers,
          originUrl: detection.originUrl,
        })
      })
      selectTab("mcp")
      focusRow(`mcp:${name}`)
      notify(`MCP server "${name}" installed. Attach it to an agent to grant its tools (t).`, "success")
    }

    const installPlugin = async (spec: string, url: string) => {
      const ok = await confirm({
        title: "Install OpenCode plugin?",
        message: `Runs "opencode plugin add ${spec}" and registers it as a building block.\n\nAfterwards press e on the plugin to list the tool names agents may use, then restart OpenCode so the plugin loads.`,
        label: { confirm: "Install plugin", cancel: "Cancel" },
      })
      if (!ok) return
      const result = runCli(["plugin", "add", spec], 180000)
      if (!result.ok) {
        throw new InstallError(`opencode plugin add failed: ${result.output || "unknown error"}`)
      }
      mutate((draft) => {
        upsertPluginResource(draft, { spec, url })
      })
      selectTab("plugins")
      focusRow(`plugin:${spec}`)
      notify(`Plugin "${spec}" added. Set allowed tool names with e, then restart OpenCode.`, "success")
    }

    const importBundle = async (bundle: Bundle, sourceLabel: string) => {
      const conflicts = findImportConflicts(state(), bundle)
      if (conflicts.length > 0) {
        const shown = conflicts.slice(0, 6).join("\n• ")
        const more = conflicts.length > 6 ? `\n… and ${conflicts.length - 6} more` : ""
        const ok = await confirm({
          title: "Import with conflicts?",
          message: `These ids already exist:\n• ${shown}${more}\n\nContinuing overwrites the agent, libraries and managed building blocks with the same ids.`,
          label: { confirm: "Overwrite & import", cancel: "Cancel" },
        })
        if (!ok) return
      }
      const result = applyBundle(state(), bundle, { overwrite: conflicts.length > 0 })
      saveState(result.state)
      setState(result.state)
      const plugins = result.pluginSpecs
      const pluginNote = plugins.length
        ? `\n\nPlugins still to install: ${plugins.join(", ")} — run "opencode plugin add <spec>".`
        : ""
      notify(
        `Imported agent "${bundle.agent.name}" (${sourceLabel}) with ${result.resources} building block(s) and ${result.libraries} library(ies).${pluginNote}`,
        "success",
      )
      selectTab("agents")
      focusRow(result.agentId)
    }

    const installFromUrl = async () => {
      if (busy()) {
        notify(`Still working: ${busy()}`, "info")
        return
      }
      const url = await prompt({
        title: "Install from URL",
        description:
          "Paste a SKILL.md, skill catalog index.json, tool manifest JSON, MCP endpoint (/mcp), npm/GitHub plugin page or agent bundle URL, or an \"npx skills add owner/repo --skill name\" command. Type is detected automatically.",
        placeholder: "https://…",
      })
      if (url === undefined || !url.trim()) return
      await withBusy("Installing…", async () => {
        const detection = await detectSource(url.trim())
        switch (detection.kind) {
          case "skill":
            await installSkill(detection.skill, url.trim())
            break
          case "skill-catalog":
            await installCatalog(detection.catalog, detection.catalog.catalogUrl)
            break
          case "tool":
            await installToolManifest(detection.manifest, detection.url)
            break
          case "mcp":
            await installMcp(detection)
            break
          case "plugin":
            await installPlugin(detection.spec, detection.url)
            break
          case "bundle": {
            const bundle = validateBundle(detection.bundle)
            await importBundle(bundle, hostOf(detection.url))
            break
          }
        }
      })
    }

    const importPrompt = async () => {
      if (busy()) {
        notify(`Still working: ${busy()}`, "info")
        return
      }
      const input = await prompt({
        title: "Import agent",
        description:
          "Paste a share code (ocorch:v1:…), a bundle URL (https://…/agent.ocorch.json) or a file path (~/…/agent.ocorch.json or .ocorch.txt).",
        placeholder: "ocorch:v1:… or https://… or ~/agent.ocorch.json",
      })
      if (input === undefined || !input.trim()) return
      await withBusy("Importing…", async () => {
        const value = input.trim()
        if (/^ocorch:/i.test(value)) {
          const bundle = parseBundleText(value)
          await importBundle(bundle, "share code")
          return
        }
        if (/^https?:\/\//i.test(value)) {
          const fetched = await fetchURL(value)
          if (!fetched.ok) throw new InstallError(`Could not download bundle (${fetched.status}) from ${value}`)
          const bundle = parseBundleText(fetched.text)
          await importBundle(bundle, hostOf(value))
          return
        }
        const file = value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value
        let text: string
        try {
          text = fs.readFileSync(file, "utf8")
        } catch (error) {
          throw new InstallError(`Could not read file ${file}: ${errorMessage(error)}`)
        }
        const bundle = parseBundleText(text)
        await importBundle(bundle, path.basename(file))
      })
    }

    const resourceAttachToAgent = async () => {
      const resource = attachable()
      if (!resource) {
        notify("Select a building block first.", "info")
        return
      }
      const s = state()
      const agents = Object.values(s.agents).sort((a, b) => a.name.localeCompare(b.name))
      if (agents.length === 0) {
        notify("No agents yet. Create one in the Agents tab (1, then a).", "info")
        return
      }
      const agentId = await selectDialog<string>({
        title: `Attach "${resource.name}" to agent`,
        options: agents.map((agent) => {
          const available = resolveAgentResources(agent, s).some((item) => item.id === resource.id)
          return {
            title: agent.name,
            value: agent.id,
            description: `${agent.mode}${available ? " · already available" : ""} · ${agentModelLabel(agent)}`,
          }
        }),
      })
      if (!agentId) return
      const agent = s.agents[agentId]
      if (resolveAgentResources(agent, s).some((item) => item.id === resource.id)) {
        notify(`"${resource.name}" is already available to "${agent.name}".`, "info")
        return
      }
      try {
        mutate((draft) => {
          if (isLinked(resource)) ensureLink(draft, resource)
          attachToAgent(draft, agentId, resource.id)
        })
        notify(
          `Attached "${resource.name}" to "${agent.name}".${resource.kind === "plugin" && !resource.toolNames?.length ? " Press e to name the tools it may use." : ""}`,
          "success",
        )
      } catch (error) {
        fail("Could not attach", error)
      }
    }

    const resourceAddToLibrary = async () => {
      const resource = attachable()
      if (!resource) {
        notify("Select a building block first.", "info")
        return
      }
      const s = state()
      const libraries = Object.values(s.libraries).sort((a, b) => a.name.localeCompare(b.name))
      const NEW = "__new__"
      const options: Array<{ title: string; value: string; description?: string }> = [
        { title: "New library…", value: NEW, description: "Create a library and add this building block" },
        ...libraries.map((library) => ({
          title: library.name,
          value: library.id,
          description: `${library.resourceIds.length} block(s)${library.resourceIds.includes(resource.id) ? " · already included" : ""}`,
        })),
      ]
      const choice = await selectDialog<string>({
        title: `Add "${resource.name}" to library`,
        options,
      })
      if (!choice) return
      try {
        if (choice === NEW) {
          const name = await prompt({
            title: "New library · Name",
            description: "Group building blocks so you can attach them to agents all at once.",
            placeholder: "Release toolkit",
          })
          if (name === undefined) return
          const description = await prompt({
            title: "New library · Description",
            description: "Optional — what is this collection for?",
            placeholder: "Everything a release agent needs",
          })
          if (description === undefined) return
          let libraryId = ""
          mutate((draft) => {
            const library = createLibrary(draft, name, description)
            if (isLinked(resource)) ensureLink(draft, resource)
            addResourceToLibrary(draft, library.id, resource.id)
            libraryId = library.id
          })
          notify(`Library "${name.trim()}" created with "${resource.name}".`, "success")
          selectTab("libraries")
          focusRow(libraryId)
          return
        }
        const already = state().libraries[choice]?.resourceIds.includes(resource.id)
        if (already) {
          notify(`"${resource.name}" is already in that library.`, "info")
          return
        }
        mutate((draft) => {
          if (isLinked(resource)) ensureLink(draft, resource)
          addResourceToLibrary(draft, choice, resource.id)
        })
        notify(`Added "${resource.name}" to library "${state().libraries[choice]?.name ?? choice}".`, "success")
      } catch (error) {
        fail("Could not add to library", error)
      }
    }

    const resourceUpdate = async () => {
      const resource = selectedResource()
      if (!resource) {
        notify("Select a building block first.", "info")
        return
      }
      if (isLinked(resource)) {
        notify(`"${resource.name}" was not installed through Orchestrator, so it is not updated here.`, "info")
        return
      }
      if (resource.kind === "plugin") {
        await withBusy(`Updating plugin ${resource.spec ?? resource.name}…`, async () => {
          const result = runCli(["plugin", "update", resource.spec ?? resource.name])
          if (!result.ok) throw new InstallError(result.output || "opencode plugin update failed")
          mutate((draft) => {
            const draftResource = draft.resources[resource.id]
            if (draftResource) draftResource.updatedAt = nowIso()
          })
          notify(
            `Plugin update finished${result.output ? `: ${truncate(result.output, 140)}` : ""}. Restart OpenCode to load the new version.`,
            "success",
          )
        })
        return
      }
      await withBusy(`Updating ${resource.name}…`, async () => {
        const result = await updateResourceInState(state(), resource.id)
        saveState(result.state)
        setState(result.state)
        notify(`${resource.name}: ${result.message}`, result.changed ? "success" : "info")
      })
    }

    const resourceRemove = async () => {
      const resource = selectedResource()
      if (!resource) {
        notify("Select a building block first.", "info")
        return
      }
      const s = state()
      const users = agentsUsingResource(s, resource.id)
      const libraries = Object.values(s.libraries).filter((library) => library.resourceIds.includes(resource.id))
      const lines = [
        isLinked(resource)
          ? "This only unlinks it. It stays on this system, nothing is deleted or uninstalled."
          : resource.kind === "skill"
          ? `This deletes the building block from Orchestrator and removes the skill folder ~/.config/opencode/skills/${resource.skillId}/.`
          : "This deletes the building block from Orchestrator.",
      ]
      if (users.length) lines.push(`Detaches it from ${users.length} agent(s): ${users.map((agent) => agent.name).join(", ")}.`)
      else lines.push("It is not attached to any agent.")
      if (libraries.length) lines.push(`Removes it from libraries: ${libraries.map((library) => library.name).join(", ")}.`)
      if (resource.kind === "mcp" && !isLinked(resource)) lines.push("The MCP server is unregistered and its tools disappear from agents.")
      if (resource.kind === "plugin" && !isLinked(resource)) lines.push("The npm package stays installed; remove it with opencode plugin remove if needed.")
      const ok = await confirm({
        title: `Remove ${KIND_LABEL[resource.kind].toLowerCase()} "${resource.name}"?`,
        message: lines.join("\n"),
        label: { confirm: "Remove", cancel: "Cancel" },
      })
      if (!ok) return
      try {
        mutate((draft) => {
          removeResource(draft, resource.id)
        })
        notify(`${KIND_LABEL[resource.kind]} "${resource.name}" removed.`, "success")
      } catch (error) {
        fail("Could not remove", error)
      }
    }

    const resourceEdit = async () => {
      const resource = selectedResource()
      if (!resource) {
        notify("Select a building block first.", "info")
        return
      }
      if (isLinked(resource) && resource.kind !== "plugin") {
        notify(`"${resource.name}" was not installed through Orchestrator, so it is not changed here.`, "info")
        return
      }
      if (resource.kind === "tool" && resource.manifest) {
        const description = await prompt({
          title: `Edit tool "${resource.name}" · Description`,
          description: "Shown to the model so it knows when to call this tool.",
          value: resource.description ?? resource.manifest.description,
        })
        if (description === undefined) return
        try {
          mutate((draft) => {
            setToolDescription(draft, resource.id, description)
          })
          notify(`Description of tool "${resource.name}" updated.`, "success")
        } catch (error) {
          fail("Could not update tool", error)
        }
        return
      }
      if (resource.kind === "mcp") {
        const url = await prompt({
          title: `Edit MCP server "${resource.name}" · Endpoint`,
          description: "Remote MCP endpoint (http:// or https://).",
          placeholder: "https://mcp.example.com/mcp",
          value: resource.url ?? "",
        })
        if (url === undefined) return
        const rawHeaders = await prompt({
          title: `Edit MCP server "${resource.name}" · Headers`,
          description: 'Optional "Name: value" pairs separated by commas, e.g. Authorization: Bearer abc. Leave empty for none.',
          placeholder: "Authorization: Bearer …",
          value: serializeHeaders(resource.headers),
        })
        if (rawHeaders === undefined) return
        try {
          const headers = headersValue(rawHeaders) ?? {}
          mutate((draft) => {
            setMcpDetails(draft, resource.id, { url, headers })
          })
          notify(`MCP server "${resource.name}" updated.`, "success")
        } catch (error) {
          fail("Could not update MCP server", error)
        }
        return
      }
      if (resource.kind === "plugin") {
        const names = await prompt({
          title: `Edit plugin "${resource.name}" · Allowed tools`,
          description:
            "Comma-separated tool names from this plugin that attached agents may call. Leave empty to allow none. Restart OpenCode after the plugin loads to see its tool names.",
          placeholder: "weather, forecast",
          value: (resource.toolNames ?? []).join(", "),
        })
        if (names === undefined) return
        try {
          mutate((draft) => {
            setPluginToolNames(
              draft,
              resource.id,
              names.split(/[\s,]+/).filter(Boolean),
            )
          })
          notify(`Allowed tools for plugin "${resource.name}" updated.`, "success")
        } catch (error) {
          fail("Could not update plugin", error)
        }
        return
      }
      notify("Skills are edited at their source and refreshed with u.", "info")
    }

    const resourceMenu = async () => {
      const resource = selectedResource()
      if (!resource) return
      const options: Array<{ title: string; value: string; description?: string }> = [
        { title: "Attach to agent…", value: "attach", description: "Grant this building block to an agent" },
        { title: "Add to library…", value: "library", description: "Group it for one-click attaching" },
      ]
      const isLink = isLinked(resource)
      if (!isLink) options.push({ title: "Update from source", value: "update", description: "Download the latest version and replace it" })
      if (resource.kind === "tool" && !isLink) options.push({ title: "Edit description…", value: "edit" })
      if (resource.kind === "mcp" && !isLink) options.push({ title: "Edit endpoint & headers…", value: "edit" })
      if (resource.kind === "plugin") options.push({ title: "Edit allowed tool names…", value: "edit" })
      options.push({ title: `${isLink ? "Unlink" : "Remove"} ${KIND_LABEL[resource.kind].toLowerCase()}…`, value: "remove" })
      const action = await selectDialog<string>({
        title: `${KIND_LABEL[resource.kind]} · ${resource.name}`,
        options,
      })
      if (action === "attach") await resourceAttachToAgent()
      else if (action === "library") await resourceAddToLibrary()
      else if (action === "update") await resourceUpdate()
      else if (action === "edit") await resourceEdit()
      else if (action === "remove") await resourceRemove()
    }

    /* ---------------- library actions ---------------- */

    const libraryNew = async () => {
      const name = await prompt({
        title: "New library · Name",
        description: "A library bundles building blocks so you can attach them to agents all at once.",
        placeholder: "Release toolkit",
      })
      if (name === undefined) return
      if (!name.trim()) {
        notify("Library name must not be empty.", "error")
        return
      }
      const description = await prompt({
        title: "New library · Description",
        description: "Optional — what is this collection for?",
        placeholder: "Everything a release agent needs",
      })
      if (description === undefined) return
      try {
        let id = ""
        mutate((draft) => {
          id = createLibrary(draft, name, description).id
        })
        notify(`Library "${name.trim()}" created. Add building blocks with m.`, "success")
        selectTab("libraries")
        focusRow(id)
      } catch (error) {
        fail("Could not create library", error)
      }
    }

    const libraryEdit = async () => {
      const library = selectedLibrary()
      if (!library) {
        notify("Select a library first.", "info")
        return
      }
      const name = await prompt({ title: "Edit library · Name", value: library.name })
      if (name === undefined) return
      const description = await prompt({
        title: "Edit library · Description",
        description: "Optional summary.",
        value: library.description,
      })
      if (description === undefined) return
      try {
        mutate((draft) => {
          updateLibrary(draft, library.id, { name, description })
        })
        notify(`Library "${name.trim()}" updated.`, "success")
      } catch (error) {
        fail("Could not update library", error)
      }
    }

    const libraryAddBlock = async () => {
      const library = selectedLibrary()
      if (!library) return
      const s = state()
      const inLibrary = new Set(library.resourceIds)
      const options = Object.values(s.resources)
        .filter((resource) => !inLibrary.has(resource.id))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((resource) => ({
          title: resource.name,
          value: resource.id,
          description: resource.description || resource.originUrl || resource.id,
          category: KIND_LABEL[resource.kind],
        }))
      if (options.length === 0) {
        notify("Every installed building block is already in this library.", "info")
        return
      }
      const resourceId = await selectDialog<string>({
        title: `Add to library "${library.name}"`,
        placeholder: "Filter building blocks…",
        options,
      })
      if (!resourceId) return
      try {
        mutate((draft) => {
          addResourceToLibrary(draft, library.id, resourceId)
        })
        notify(`Added "${state().resources[resourceId]?.name ?? resourceId}" to "${library.name}".`, "success")
      } catch (error) {
        fail("Could not add to library", error)
      }
    }

    const libraryRemoveBlock = async () => {
      const library = selectedLibrary()
      if (!library) return
      const s = state()
      const options = library.resourceIds
        .map((id) => s.resources[id])
        .filter((resource): resource is Resource => Boolean(resource))
        .map((resource) => ({
          title: resource.name,
          value: resource.id,
          description: KIND_LABEL[resource.kind],
        }))
      if (options.length === 0) {
        notify("This library has no building blocks yet.", "info")
        return
      }
      const resourceId = await selectDialog<string>({
        title: `Remove from library "${library.name}"`,
        options,
      })
      if (!resourceId) return
      try {
        mutate((draft) => {
          removeResourceFromLibrary(draft, library.id, resourceId)
        })
        notify(`Removed "${state().resources[resourceId]?.name ?? resourceId}" from "${library.name}".`, "success")
      } catch (error) {
        fail("Could not remove from library", error)
      }
    }

    const libraryAttach = async () => {
      const library = selectedLibrary()
      if (!library) {
        notify("Select a library first.", "info")
        return
      }
      const agents = Object.values(state().agents).sort((a, b) => a.name.localeCompare(b.name))
      if (agents.length === 0) {
        notify("No agents yet. Create one in the Agents tab (1, then a).", "info")
        return
      }
      const agentId = await selectDialog<string>({
        title: `Attach library "${library.name}" to agent`,
        options: agents.map((agent) => ({
          title: agent.name,
          value: agent.id,
          description: `${agent.mode} · ${library.resourceIds.length} block(s)${agent.libraries.includes(library.id) ? " · already attached" : ""}`,
        })),
      })
      if (!agentId) return
      const agent = state().agents[agentId]
      if (agent.libraries.includes(library.id)) {
        notify(`Library "${library.name}" is already attached to "${agent.name}".`, "info")
        return
      }
      try {
        mutate((draft) => {
          attachLibraryToAgent(draft, agentId, library.id)
        })
        notify(`Library "${library.name}" attached to "${agent.name}" (${library.resourceIds.length} block(s)).`, "success")
      } catch (error) {
        fail("Could not attach library", error)
      }
    }

    const libraryDetach = async () => {
      const library = selectedLibrary()
      if (!library) {
        notify("Select a library first.", "info")
        return
      }
      const users = agentsUsingLibrary(state(), library.id)
      if (users.length === 0) {
        notify(`Library "${library.name}" is not attached to any agent.`, "info")
        return
      }
      const agentId = await selectDialog<string>({
        title: `Detach library "${library.name}" from agent`,
        options: users.map((agent) => ({ title: agent.name, value: agent.id, description: agent.mode })),
      })
      if (!agentId) return
      try {
        mutate((draft) => {
          detachLibraryFromAgent(draft, agentId, library.id)
        })
        const agent = state().agents[agentId]
        const stillAttached = agent ? resolveAgentResources(agent, state()).filter((resource) => library.resourceIds.includes(resource.id)).length : 0
        notify(
          `Library "${library.name}" detached from "${agent?.name ?? "agent"}".${stillAttached ? ` ${stillAttached} block(s) remain available through other attachments.` : ""}`,
          "success",
        )
      } catch (error) {
        fail("Could not detach library", error)
      }
    }

    const libraryDelete = async () => {
      const library = selectedLibrary()
      if (!library) {
        notify("Select a library first.", "info")
        return
      }
      const users = agentsUsingLibrary(state(), library.id)
      const ok = await confirm({
        title: `Delete library "${library.name}"?`,
        message: `The library is deleted. Its ${library.resourceIds.length} building block(s) stay installed.${users.length ? `\nDetaches it from ${users.length} agent(s): ${users.map((agent) => agent.name).join(", ")}.` : ""}`,
        label: { confirm: "Delete library", cancel: "Cancel" },
      })
      if (!ok) return
      try {
        mutate((draft) => {
          deleteLibrary(draft, library.id)
        })
        notify(`Library "${library.name}" deleted.`, "success")
      } catch (error) {
        fail("Could not delete library", error)
      }
    }

    const libraryMenu = async () => {
      const library = selectedLibrary()
      if (!library) {
        notify("Create a library first (press a).", "info")
        return
      }
      const action = await selectDialog<string>({
        title: `Library · ${library.name}`,
        options: [
          { title: "Add building block…", value: "add", description: "Pick an installed skill, tool, MCP server or plugin" },
          { title: "Remove building block…", value: "remove", description: "Take a block out of this library" },
          { title: "Attach whole library to agent…", value: "attach" },
          { title: "Detach library from agent…", value: "detach" },
          { title: "Edit name & description", value: "edit" },
          { title: "Delete library", value: "delete" },
        ],
      })
      if (action === "add") await libraryAddBlock()
      else if (action === "remove") await libraryRemoveBlock()
      else if (action === "attach") await libraryAttach()
      else if (action === "detach") await libraryDetach()
      else if (action === "edit") await libraryEdit()
      else if (action === "delete") await libraryDelete()
    }

    /* ---------------- existing on system actions ---------------- */

    const existingDelete = async () => {
      const item = selectedExisting()
      if (!item) {
        notify("Select an existing item first (press 9 to scan).", "info")
        return
      }
      if (item.kind === "plugin" && item.isSelf) {
        notify("This is the Orchestrator plugin itself. Remove it with ./uninstall.sh instead.", "error")
        return
      }
      const ok = await confirm({
        title: `Delete ${existingKindLabel(item).toLowerCase()} "${existingDisplayName(item)}" from the system?`,
        message: describeRemoval(item, state()).join("\n"),
        label: { confirm: "Delete from system", cancel: "Cancel" },
      })
      if (!ok) return
      await withBusy(`Deleting ${existingDisplayName(item)}…`, async () => {
        const result = removeExisting(item, state())
        if (result.stateChanged) {
          saveState(result.nextState)
          setState(result.nextState)
        }
        setExisting(scanExisting(result.nextState))
        const changes = [
          ...result.removedPaths.map((entry) => `deleted ${prettyPath(entry)}`),
          ...result.editedConfigs.map((entry) => `updated ${prettyPath(entry)}`),
        ]
        const note = result.warnings.length ? ` (${truncate(result.warnings[0], 70)})` : ""
        try {
          await context.client.location.reload()
        } catch {
          // The config watcher reloads on its own; ignore reload errors here.
        }
        notify(
          `Deleted ${item.kind} "${existingDisplayName(item)}" from the system${
            changes.length ? ` — ${truncate(changes.join(", "), 110)}` : ""
          }.${note}`,
          "success",
        )
      })
    }

    const existingMenu = async () => {
      const item = selectedExisting()
      if (!item) {
        refreshExisting(true)
        return
      }
      const options: Array<{ title: string; value: string; description?: string }> = []
      if (item.kind === "agent" && item.system.trim()) {
        options.push({
          title: "View system prompt…",
          value: "prompt",
          description: `${item.system.split(/\r?\n/).length} line(s)`,
        })
      }
      if (tab() !== "existing" && linkTargetOf(item)) {
        options.push({ title: "Attach to agent…", value: "attach", description: "Grant it to an agent; its files stay as they are" })
        options.push({ title: "Add to library…", value: "library", description: "Group it for one-click attaching" })
      }
      options.push({
        title: "Delete from system…",
        value: "delete",
        description: "Removes files, config entries and Orchestrator state for this item",
      })
      options.push({
        title: "Open cleanup wizard…",
        value: "wizard",
        description: "Review existing items one by one: delete or keep each, save progress",
      })
      options.push({ title: "Rescan system", value: "rescan", description: "Scan config files and folders again" })
      const action = await selectDialog<string>({
        title: `${existingKindLabel(item)} · ${existingDisplayName(item)}`,
        options,
      })
      if (action === "delete") await existingDelete()
      else if (action === "attach") await resourceAttachToAgent()
      else if (action === "library") await resourceAddToLibrary()
      else if (action === "wizard") openCleanupWizard()
      else if (action === "rescan") refreshExisting(true)
      else if (action === "prompt" && item.kind === "agent") {
        await alert({ title: `System prompt · ${item.name}`, message: item.system })
      }
    }

    /* ---------------- first-run cleanup wizard ---------------- */

    const cleanupEligible = (item: ExistingItem) => !(item.kind === "plugin" && item.isSelf)

    const undecidedFrom = (scan: ExistingScanResult, kept: string[]): ExistingItem[] => {
      const keptSet = new Set(kept)
      return scan.items.filter((item) => cleanupEligible(item) && !keptSet.has(item.key))
    }

    const wizardAll = createMemo(() => existing().items.filter(cleanupEligible))
    const wizardItems = createMemo<ExistingItem[]>(() => {
      const kept = new Set(progress().kept)
      return wizardAll().filter((item) => !kept.has(item.key))
    })
    const wizardItem = createMemo<ExistingItem | undefined>(() => {
      const list = wizardItems()
      if (list.length === 0) return undefined
      return list[Math.min(wizardIndex(), list.length - 1)]
    })

    const storeCleanup = (next: CleanupProgress): CleanupProgress => {
      const saved = saveCleanupProgress(next)
      setProgress(saved)
      return saved
    }

    /** Prepares and opens the cleanup wizard. Returns false when there is nothing to show. */
    const beginCleanup = (fresh: boolean): boolean => {
      const stored = loadCleanupProgress()
      let base: CleanupProgress
      if (fresh || stored.completed) {
        base = storeCleanup({ version: 1, completed: false, kept: [], deleted: [] })
      } else {
        setProgress(stored)
        base = stored
      }
      const s = loadState()
      setState(s)
      const scan = scanExisting(s)
      setExisting(scan)
      const undecided = undecidedFrom(scan, base.kept)
      if (undecided.length === 0) {
        storeCleanup({ ...base, completed: true, completedAt: nowIso() })
        if (fresh) notify("Nothing to clean up — no existing items found.", "info")
        return false
      }
      setWizardIndex(0)
      setCleanup(true)
      return true
    }

    const openCleanupWizard = () => {
      beginCleanup(true)
    }

    const finishCleanup = (
      message: string,
      tone: "success" | "info" | "warning" = "success",
      finalProgress?: CleanupProgress,
    ) => {
      const next: CleanupProgress = finalProgress ?? { ...progress(), completed: true, completedAt: nowIso() }
      storeCleanup(next)
      setCleanup(false)
      setWizardIndex(0)
      setTab("existing")
      setIndex(0)
      refreshExisting()
      notify(message, tone)
    }

    const wizardSave = () => {
      const remaining = wizardItems().length
      const current = progress()
      if (remaining === 0) {
        finishCleanup(
          `Cleanup complete — ${current.kept.length} kept, ${current.deleted.length} deleted.`,
          "success",
          { ...current, completed: true, completedAt: nowIso() },
        )
        return
      }
      storeCleanup({ ...current })
      setCleanup(false)
      setWizardIndex(0)
      setTab("existing")
      setIndex(0)
      refreshExisting()
      notify(
        `Cleanup progress saved. ${remaining} item${remaining === 1 ? "" : "s"} left — the wizard resumes on next start or via Existing → w.`,
        "info",
      )
    }

    const wizardKeep = () => {
      const item = wizardItem()
      if (!item) return
      const current = progress()
      const next: CleanupProgress = { ...current, kept: Array.from(new Set([...current.kept, item.key])) }
      const remaining = undecidedFrom(existing(), next.kept).length
      if (remaining === 0) {
        finishCleanup(
          `Cleanup complete — all items reviewed (${next.kept.length} kept, ${next.deleted.length} deleted).`,
          "success",
          { ...next, completed: true, completedAt: nowIso() },
        )
        return
      }
      storeCleanup(next)
      notify(
        `Kept ${existingKindLabel(item).toLowerCase()} "${existingDisplayName(item)}". ${remaining} undecided left.`,
        "info",
      )
    }

    const wizardKeepAll = () => {
      const items = wizardItems()
      if (items.length === 0) {
        wizardSave()
        return
      }
      const current = progress()
      const next: CleanupProgress = {
        ...current,
        kept: Array.from(new Set([...current.kept, ...items.map((item) => item.key)])),
        completed: true,
        completedAt: nowIso(),
      }
      finishCleanup(
        `Kept all ${items.length} remaining item${items.length === 1 ? "" : "s"}. Setup complete (${next.kept.length} kept, ${next.deleted.length} deleted).`,
        "success",
        next,
      )
    }

    const wizardDelete = async () => {
      const item = wizardItem()
      if (!item) return
      const ok = await confirm({
        title: `Delete ${existingKindLabel(item).toLowerCase()} "${existingDisplayName(item)}" from the system?`,
        message: describeRemoval(item, state()).join("\n"),
        label: { confirm: "Delete from system", cancel: "Cancel" },
      })
      if (!ok) return
      await withBusy(`Deleting ${existingDisplayName(item)}…`, async () => {
        const result = removeExisting(item, state())
        if (result.stateChanged) {
          saveState(result.nextState)
          setState(result.nextState)
        }
        const scan = scanExisting(result.nextState)
        setExisting(scan)
        const current = progress()
        const next: CleanupProgress = {
          version: 1,
          completed: false,
          kept: current.kept.filter((key) => key !== item.key),
          deleted: Array.from(new Set([...current.deleted, item.key])),
          createdAt: current.createdAt,
        }
        const remaining = undecidedFrom(scan, next.kept)
        try {
          await context.client.location.reload()
        } catch {
          // The config watcher reloads on its own.
        }
        if (remaining.length === 0) {
          finishCleanup(
            `Cleanup complete — deleted ${existingKindLabel(item).toLowerCase()} "${existingDisplayName(item)}". ${next.deleted.length} deleted, ${next.kept.length} kept.`,
            "success",
            { ...next, completed: true, completedAt: nowIso() },
          )
        } else {
          storeCleanup(next)
          notify(
            `Deleted ${existingKindLabel(item).toLowerCase()} "${existingDisplayName(item)}" from the system. ${remaining.length} undecided left.`,
            "success",
          )
        }
      })
    }

    const wizardDeleteAll = async () => {
      const targets = wizardAll()
      if (targets.length === 0) {
        wizardSave()
        return
      }
      const keptCount = progress().kept.length
      const ok = await confirm({
        title: `Delete all ${targets.length} existing item${targets.length === 1 ? "" : "s"} from the system?`,
        message: [
          "Deletes every discovered agent, skill, MCP server, plugin and tool setting, except the Orchestrator plugin itself.",
          keptCount > 0
            ? `${keptCount} item${keptCount === 1 ? "" : "s"} previously marked as kept will be deleted too.`
            : "",
          "Config files are rewritten as plain JSON with a .bak.<timestamp> backup; files and folders are removed permanently.",
          "OpenCode reloads afterwards.",
        ]
          .filter(Boolean)
          .join("\n"),
        label: { confirm: "Delete all", cancel: "Cancel" },
      })
      if (!ok) return
      await withBusy(`Deleting ${targets.length} item${targets.length === 1 ? "" : "s"}…`, async () => {
        const scan = scanExisting(state())
        const list = scan.items.filter(cleanupEligible)
        let working = state()
        let stateDirty = false
        const deletedKeys: string[] = []
        const failures: string[] = []
        for (const item of list) {
          try {
            const result = removeExisting(item, working)
            if (result.stateChanged) {
              working = result.nextState
              stateDirty = true
            }
            deletedKeys.push(item.key)
          } catch (error) {
            failures.push(`${existingDisplayName(item)}: ${errorMessage(error)}`)
          }
        }
        if (stateDirty) {
          saveState(working)
          setState(working)
        }
        const after = scanExisting(working)
        setExisting(after)
        const current = progress()
        storeCleanup({
          version: 1,
          completed: true,
          completedAt: nowIso(),
          kept: [],
          deleted: Array.from(new Set([...current.deleted, ...deletedKeys])),
          createdAt: current.createdAt,
        })
        try {
          await context.client.location.reload()
        } catch {
          // ignore reload errors
        }
        setCleanup(false)
        setWizardIndex(0)
        setTab("existing")
        setIndex(0)
        refreshExisting()
        notify(
          `Deleted ${deletedKeys.length} of ${list.length} item${list.length === 1 ? "" : "s"} from the system${
            failures.length ? ` · ${failures.length} failed: ${truncate(failures[0], 70)}` : ""
          }.`,
          failures.length ? "warning" : "success",
        )
      })
    }

    /* ---------------- help ---------------- */

    const showHelp = async () => {
      await alert({
        title: "Agent Orchestrator · Help",
        message: [
          "Tabs — 1…9 or ← →: Agents · Skills · Tools · MCP · Plugins · Libraries · Install · Import · Existing",
          "Global: ↑/↓ select · Enter action menu · h help · Esc back to home",
          "",
          "AGENTS (1): a new agent · p edit system prompt · e edit details (name, description, mode, model) · t attach block or library · x detach · s share (bundle + code) · d delete",
          "BUILDING BLOCKS (2-5): a install from URL · t attach to an agent · l add to a library · u update from source · e edit (tool description, MCP endpoint/headers, plugin tool names) · d remove",
          "LIBRARIES (6): a new · e edit · m manage blocks · t attach whole library to agent · x detach · d delete",
          "INSTALL (7): a or Enter → paste a URL. Auto-detected: SKILL.md, catalog index.json, tool manifest, MCP endpoint, plugin page, agent bundle, npx skills add command.",
          "IMPORT (8): a or Enter → paste a share code (ocorch:v1:…), bundle URL or file path.",
          "EXISTING (9): scans old/pre-existing OpenCode agents (config + markdown, with system prompts and attached tools/skills/MCP), skills, MCP servers, plugins and tool settings. Claude Code plugins/skills and other-agent compatibility folders are ignored. r rescan · w cleanup wizard · d or Enter → Delete from system (removes files, config entries and Orchestrator state; .bak backups are written).",
          "",
          "FIRST-RUN CLEANUP: opens automatically after install while OpenCode items are undecided. One item at a time: d delete (confirmed) · k/enter keep · pgup/pgdn scroll · s save & exit (resumes next start) · a keep all · x delete all. Reopen from Existing with w.",
          "",
          "Created agents are registered in OpenCode immediately; attach building blocks to control which skills, tools and MCP servers they may use.",
        ].join("\n"),
      })
    }

    /* ---------------- key dispatch ---------------- */

    const primaryAdd = () => {
      switch (tab()) {
        case "agents":
          void agentNew()
          break
        case "libraries":
          void libraryNew()
          break
        case "import":
          void importPrompt()
          break
        case "install":
          void installFromUrl()
          break
        case "existing":
          break
        default:
          void installFromUrl()
      }
    }

    /** Says so when the selected row is not managed by Orchestrator, where attach, edit and update have no meaning. */
    const isForeign = (): boolean => {
      const item = tab() === "existing" ? undefined : selectedExisting()
      if (item) notify(`"${existingDisplayName(item)}" was not installed through Orchestrator, so this does not work here.`, "info")
      return Boolean(item)
    }

    const primaryEdit = () => {
      if (isForeign()) return
      switch (tab()) {
        case "agents":
          void agentEditDetails()
          break
        case "libraries":
          void libraryEdit()
          break
        case "install":
        case "import":
        case "existing":
          break
        default:
          void resourceEdit()
      }
    }

    const primaryDelete = () => {
      if (selectedExisting()) return void existingDelete()
      switch (tab()) {
        case "agents":
          void agentDelete()
          break
        case "libraries":
          void libraryDelete()
          break
        case "existing":
          void existingDelete()
          break
        case "install":
        case "import":
          break
        default:
          void resourceRemove()
      }
    }

    const primaryAttach = () => {
      if (!attachable() && isForeign()) return
      switch (tab()) {
        case "agents":
          void agentAttach()
          break
        case "libraries":
          void libraryAttach()
          break
        case "install":
        case "import":
        case "existing":
          break
        default:
          void resourceAttachToAgent()
      }
    }

    const primaryDetach = () => {
      if (isForeign()) return
      if (tab() === "agents") void agentDetach()
      else if (tab() === "libraries") void libraryDetach()
    }

    const contextAction = () => {
      if (selectedExisting()) return void existingMenu()
      switch (tab()) {
        case "agents":
          void agentMenu()
          break
        case "libraries":
          void libraryMenu()
          break
        case "install":
          void installFromUrl()
          break
        case "import":
          void importPrompt()
          break
        case "existing":
          void existingMenu()
          break
        default:
          void resourceMenu()
      }
    }

    const shortcut = (fn: () => unknown) => () => {
      if (!keysEnabled()) return false
      void fn()
      return
    }

    context.keymap.layer(() => {
      const keys = keysEnabled() && !cleanup()
      const wizardKeys = keysEnabled() && cleanup()
      const commands: KeymapCommand[] = [
        {
          id: "orchestrator.open",
          title: "Open Agent Orchestrator",
          description: "Create agents, install skills/tools/MCP from URLs, organize libraries and share agents",
          group: "Orchestrator",
          palette: true,
          suggested: true,
          slash: { name: "orchestrator", aliases: ["orch"] },
          run: () => openPage(),
        },
        /* First-run cleanup wizard */
        { bind: "d", enabled: wizardKeys, run: shortcut(() => wizardDelete()) },
        { bind: "k", enabled: wizardKeys, run: shortcut(() => wizardKeep()) },
        { bind: "return", enabled: wizardKeys, run: shortcut(() => wizardKeep()) },
        { bind: "s", enabled: wizardKeys, run: shortcut(() => wizardSave()) },
        { bind: "a", enabled: wizardKeys, run: shortcut(() => wizardKeepAll()) },
        { bind: "x", enabled: wizardKeys, run: shortcut(() => wizardDeleteAll()) },
        { bind: "escape", enabled: wizardKeys, run: shortcut(() => wizardSave()) },
        /* Normal Orchestrator tabs */
        { bind: "up", enabled: keys, run: shortcut(() => move(-1)) },
        { bind: "down", enabled: keys, run: shortcut(() => move(1)) },
        { bind: "k", enabled: keys, run: shortcut(() => move(-1)) },
        { bind: "j", enabled: keys, run: shortcut(() => move(1)) },
        { bind: "left", enabled: keys, run: shortcut(() => cycleTab(-1)) },
        { bind: "right", enabled: keys, run: shortcut(() => cycleTab(1)) },
        { bind: "1", enabled: keys, run: shortcut(() => selectTab("agents")) },
        { bind: "2", enabled: keys, run: shortcut(() => selectTab("skills")) },
        { bind: "3", enabled: keys, run: shortcut(() => selectTab("tools")) },
        { bind: "4", enabled: keys, run: shortcut(() => selectTab("mcp")) },
        { bind: "5", enabled: keys, run: shortcut(() => selectTab("plugins")) },
        { bind: "6", enabled: keys, run: shortcut(() => selectTab("libraries")) },
        { bind: "7", enabled: keys, run: shortcut(() => selectTab("install")) },
        { bind: "8", enabled: keys, run: shortcut(() => selectTab("import")) },
        { bind: "9", enabled: keys, run: shortcut(() => selectTab("existing")) },
        { bind: "return", enabled: keys, run: shortcut(contextAction) },
        { bind: "escape", enabled: keys, run: shortcut(goHome) },
        { bind: "h", enabled: keys, run: shortcut(() => showHelp()) },
        { bind: "a", enabled: keys, run: shortcut(primaryAdd) },
        { bind: "i", enabled: keys, run: shortcut(() => installFromUrl()) },
        { bind: "e", enabled: keys, run: shortcut(primaryEdit) },
        { bind: "p", enabled: keys, run: shortcut(() => (tab() === "agents" && !isForeign() ? agentEditPrompt() : undefined)) },
        { bind: "t", enabled: keys, run: shortcut(primaryAttach) },
        { bind: "x", enabled: keys, run: shortcut(primaryDetach) },
        { bind: "d", enabled: keys, run: shortcut(primaryDelete) },
        { bind: "s", enabled: keys, run: shortcut(() => (tab() === "agents" && !isForeign() ? agentShare() : undefined)) },
        { bind: "l", enabled: keys, run: shortcut(() => (KIND_BY_TAB[tab()] && (attachable() || !isForeign()) ? resourceAddToLibrary() : undefined)) },
        { bind: "u", enabled: keys, run: shortcut(() => (KIND_BY_TAB[tab()] && !isForeign() ? resourceUpdate() : undefined)) },
        { bind: "m", enabled: keys, run: shortcut(() => (tab() === "libraries" ? libraryMenu() : undefined)) },
        { bind: "r", enabled: keys, run: shortcut(() => (tab() === "existing" ? refreshExisting(true) : undefined)) },
        { bind: "w", enabled: keys, run: shortcut(() => (tab() === "existing" ? openCleanupWizard() : undefined)) },
        { bind: "pageup", enabled: keysEnabled(), run: shortcut(() => scrollDetail(-1)) },
        { bind: "pagedown", enabled: keysEnabled(), run: shortcut(() => scrollDetail(1)) },
      ]
      return { mode: "global", commands }
    })

    const unregister = context.ui.router.register({
      name: "orchestrator",
      render: () => <OrchestratorPage />,
    })

    /* First-run cleanup screen: open automatically on a fresh install / pending run. */
    let autoCleanupTimer: ReturnType<typeof setTimeout> | undefined
    let autoCleanupSettled = false
    const scheduleAutoCleanup = (attempt = 0) => {
      if (autoCleanupSettled) return
      if (loadCleanupProgress().completed) {
        autoCleanupSettled = true
        return
      }
      let routeType = ""
      let routeName = ""
      try {
        const route = context.ui.router.current()
        routeType = route.type
        if (route.type === "plugin") routeName = route.name
      } catch {
        routeType = ""
      }
      if (routeType === "plugin" && routeName === "orchestrator") {
        autoCleanupSettled = true
        beginCleanup(false)
        return
      }
      if (routeType === "home") {
        autoCleanupSettled = true
        if (!beginCleanup(false)) return
        try {
          context.ui.router.navigate({ type: "plugin", name: "orchestrator" })
        } catch {
          // ignore navigation errors
        }
        // The host may still be settling its startup route; re-assert briefly.
        let tries = 0
        const reassert = () => {
          if (!cleanup() || tries >= 5) return
          tries += 1
          let current = ""
          try {
            current = context.ui.router.current().type
          } catch {
            current = ""
          }
          if (current === "plugin") return
          if (current === "home") {
            try {
              context.ui.router.navigate({ type: "plugin", name: "orchestrator" })
            } catch {
              // ignore
            }
          }
          autoCleanupTimer = setTimeout(reassert, 400)
        }
        autoCleanupTimer = setTimeout(reassert, 500)
        return
      }
      if (routeType === "" && attempt < 25) {
        autoCleanupTimer = setTimeout(() => scheduleAutoCleanup(attempt + 1), 200)
        return
      }
      // A session or another plugin page is open: never interrupt the user.
      autoCleanupSettled = true
    }
    autoCleanupTimer = setTimeout(() => scheduleAutoCleanup(), 600)

    /* ---------------- components ---------------- */

    const SectionTitle = (props: { children?: JSX.Element }) => {
      const ctx = usePlugin()
      return (
        <text marginTop={1} fg={ctx.theme.text.muted} attributes={1}>
          {props.children}
        </text>
      )
    }

    const EmptyDetail = (props: { text: string }) => {
      const ctx = usePlugin()
      return (
        <text fg={ctx.theme.text.faint} wrapMode="word">
          {props.text}
        </text>
      )
    }

    let listScroll: ScrollBoxRenderable | undefined
    let detailScroll: ScrollBoxRenderable | undefined
    let wizardScroll: ScrollBoxRenderable | undefined
    let rowRefs: Array<BoxRenderable | undefined> = []

    createEffect(() => {
      const idx = currentIndex()
      // Track list identity so newly rendered rows get scrolled into view as well.
      void tab()
      void rows().length
      const node = rowRefs[idx]
      if (node && listScroll && tab() !== "install" && tab() !== "import") {
        listScroll.scrollChildIntoView(node, { align: "nearest" })
      }
    })

    createEffect(() => {
      // Reset the detail pane to the top when a different item is selected.
      void tab()
      void selectedRow()?.id
      if (detailScroll) detailScroll.scrollTop = 0
    })

    createEffect(() => {
      // Reset the wizard detail scroll position when the current item changes.
      void cleanup()
      void wizardItem()?.key
      if (wizardScroll) wizardScroll.scrollTop = 0
    })

    const AgentDetail = (props: { agent: AgentDef }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const resources = createMemo(() => resolveAgentResources(props.agent, state()))
      return (
        <box flexDirection="column">
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={theme.text.base} attributes={1}>
              {props.agent.name}
            </text>
            <text fg={theme.text.action.primary.base}>{props.agent.mode}</text>
          </box>
          <text fg={theme.text.faint}>id: {props.agent.id}</text>
          <Show
            when={props.agent.description}
            fallback={
              <text marginTop={1} fg={theme.text.faint}>
                No description yet — press e to add one.
              </text>
            }
          >
            <text marginTop={1} fg={theme.text.muted} wrapMode="word">
              {props.agent.description}
            </text>
          </Show>
          <SectionTitle>MODEL</SectionTitle>
          <text fg={theme.text.muted} wrapMode="word">
            {props.agent.model ?? "inherits the session model"}
          </text>
          <SectionTitle>SYSTEM PROMPT</SectionTitle>
          <Show
            when={props.agent.system.trim()}
            fallback={
              <text fg={theme.text.faint}>
                Empty — press p to write the system prompt.
              </text>
            }
          >
            <text fg={theme.text.muted} wrapMode="word">
              {promptPreview(props.agent.system)}
            </text>
            <text fg={theme.text.faint}>
              {props.agent.system.split(/\r?\n/).length} line(s) · press p to edit
            </text>
          </Show>
          <SectionTitle>ATTACHED BUILDING BLOCKS & LIBRARIES</SectionTitle>
          <Show
            when={props.agent.attached.length > 0 || props.agent.libraries.length > 0}
            fallback={
              <text fg={theme.text.faint} wrapMode="word">
                Nothing attached yet — press t to attach a skill, tool, MCP server, plugin or whole library.
              </text>
            }
          >
            <For each={props.agent.attached.map((id) => state().resources[id]).filter((item): item is Resource => Boolean(item))}>
              {(resource) => (
                <text fg={theme.text.muted} wrapMode="word">
                  • {resource.name} · {KIND_LABEL[resource.kind]}
                </text>
              )}
            </For>
            <For each={props.agent.libraries.map((id) => state().libraries[id]).filter((item): item is Library => Boolean(item))}>
              {(library) => (
                <box flexDirection="column">
                  <text fg={theme.text.action.primary.base} wrapMode="word">
                    ▣ Library: {library.name} ({library.resourceIds.length})
                  </text>
                  <For each={library.resourceIds.map((id) => state().resources[id]).filter((item): item is Resource => Boolean(item))}>
                    {(resource) => (
                      <text fg={theme.text.faint} wrapMode="word">
                        {"   "}↳ {resource.name} · {KIND_LABEL[resource.kind]}
                      </text>
                    )}
                  </For>
                </box>
              )}
            </For>
          </Show>
          <text marginTop={1} fg={theme.text.faint} wrapMode="word">
            Effective access: base coding tools + {resources().length} attached building block(s). Saves apply live — OpenCode picks the agent up right away.
          </text>
        </box>
      )
    }

    const ResourceDetail = (props: { resource: Resource }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const resource = () => props.resource
      const users = createMemo(() => agentsUsingResource(state(), resource().id))
      const inputNames = createMemo(() => toolInputNames(resource()))
      return (
        <box flexDirection="column">
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={theme.text.base} attributes={1}>
              {resource().name}
            </text>
            <text fg={theme.text.action.primary.base}>
              {KIND_LABEL[resource().kind]}
              {resource().version ? ` · v${resource().version}` : ""}
            </text>
          </box>
          <text fg={theme.text.faint}>{resource().id}</text>
          <Show when={resource().description}>
            <text marginTop={1} fg={theme.text.muted} wrapMode="word">
              {resource().description}
            </text>
          </Show>

          <Switch>
            <Match when={isLinked(resource()) && resource().kind !== "plugin"}>
              <SectionTitle>LINKED</SectionTitle>
              <text fg={theme.text.muted} wrapMode="word">
                Was already on this system. Orchestrator only grants it to agents; its files and config stay untouched.
              </text>
            </Match>
            <Match when={resource().kind === "skill"}>
              <SectionTitle>SKILL FILES</SectionTitle>
              <text fg={theme.text.muted} wrapMode="word">
                ~/.config/opencode/skills/{resource().skillId}/
              </text>
              <text fg={theme.text.faint}>• SKILL.md</text>
              <For each={resource().source?.files ?? []}>{(file) => <text fg={theme.text.faint}>• {file}</text>}</For>
            </Match>
            <Match when={resource().kind === "tool" && resource().manifest}>
              <SectionTitle>REQUEST</SectionTitle>
              <text fg={theme.text.muted} wrapMode="word">
                {resource().manifest!.request.method ?? "GET"} {resource().manifest!.request.url}
              </text>
              <text fg={theme.text.faint} wrapMode="word">
                permission: {toolPermissionAction(resource().manifest!.name)}
              </text>
              <Show when={inputNames().length > 0}>
                <text fg={theme.text.faint} wrapMode="word">
                  inputs: {inputNames().join(", ")}
                </text>
              </Show>
            </Match>
            <Match when={resource().kind === "mcp"}>
              <SectionTitle>ENDPOINT</SectionTitle>
              <text fg={theme.text.muted} wrapMode="word">
                {resource().url}
              </text>
              <Show when={resource().headers && Object.keys(resource().headers ?? {}).length > 0}>
                <text fg={theme.text.faint} wrapMode="word">
                  headers: {Object.keys(resource().headers ?? {}).join(", ")}
                </text>
              </Show>
              <text fg={theme.text.faint} wrapMode="word">
                tool namespace: {normalizeMcpToolPart(resource().name)}_*
              </text>
            </Match>
            <Match when={resource().kind === "plugin"}>
              <SectionTitle>PLUGIN</SectionTitle>
              <text fg={theme.text.muted} wrapMode="word">
                {resource().spec}
              </text>
              <text fg={theme.text.faint} wrapMode="word">
                allowed tools:{" "}
                {resource().toolNames && resource().toolNames!.length > 0
                  ? resource().toolNames!.join(", ")
                  : "none yet — press e"}
              </text>
            </Match>
          </Switch>

          <SectionTitle>SOURCE</SectionTitle>
          <text fg={theme.text.muted} wrapMode="word">
            {resource().originUrl ?? (isLinked(resource()) ? "already on this system" : "installed locally (no update source)")}
          </text>
          <text fg={theme.text.faint}>installed {resource().installedAt.slice(0, 10)} · updated {resource().updatedAt.slice(0, 10)}</text>

          <SectionTitle>USED BY</SectionTitle>
          <Show
            when={users().length > 0}
            fallback={
              <text fg={theme.text.faint} wrapMode="word">
                Not attached to any agent yet — press t to attach it.
              </text>
            }
          >
            <For each={users()}>{(agent) => <text fg={theme.text.muted}>• {agent.name}</text>}</For>
          </Show>
          <text marginTop={1} fg={theme.text.faint} wrapMode="word">
            {isLinked(resource()) ? "t attach to agent · l add to library · d unlink (nothing is deleted)" : KIND_HINT[resource().kind]}
          </text>
        </box>
      )
    }

    const LibraryDetail = (props: { library: Library }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const blocks = createMemo(() =>
        props.library.resourceIds.map((id) => state().resources[id]).filter((item): item is Resource => Boolean(item)),
      )
      const users = createMemo(() => agentsUsingLibrary(state(), props.library.id))
      return (
        <box flexDirection="column">
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={theme.text.base} attributes={1}>
              {props.library.name}
            </text>
            <text fg={theme.text.action.primary.base}>Library</text>
          </box>
          <text fg={theme.text.faint}>id: {props.library.id}</text>
          <Show
            when={props.library.description}
            fallback={
              <text marginTop={1} fg={theme.text.faint}>
                No description yet — press e to add one.
              </text>
            }
          >
            <text marginTop={1} fg={theme.text.muted} wrapMode="word">
              {props.library.description}
            </text>
          </Show>
          <SectionTitle>BUILDING BLOCKS ({blocks().length})</SectionTitle>
          <Show
            when={blocks().length > 0}
            fallback={
              <text fg={theme.text.faint} wrapMode="word">
                Empty — press m to add installed skills, tools, MCP servers or plugins.
              </text>
            }
          >
            <For each={blocks()}>
              {(resource) => (
                <text fg={theme.text.muted} wrapMode="word">
                  • {resource.name} · {KIND_LABEL[resource.kind]}
                </text>
              )}
            </For>
          </Show>
          <SectionTitle>ATTACHED TO AGENTS</SectionTitle>
          <Show
            when={users().length > 0}
            fallback={
              <text fg={theme.text.faint} wrapMode="word">
                Not attached yet — press t to give the whole library to an agent.
              </text>
            }
          >
            <For each={users()}>{(agent) => <text fg={theme.text.muted}>• {agent.name}</text>}</For>
          </Show>
          <text marginTop={1} fg={theme.text.faint} wrapMode="word">
            Attaching this library grants every block listed above. Changes to the library apply live to attached agents.
          </text>
        </box>
      )
    }

    const ExistingDetail = (props: { item: ExistingItem; wizard?: boolean }) => {
      const agents = createMemo(() =>
        existing().items.filter((entry): entry is ExistingAgent => entry.kind === "agent"),
      )
      return (
        <Switch>
          <Match when={props.item.kind === "agent"}>
            <ExistingAgentDetail
              agent={props.item as ExistingAgent}
              wizard={props.wizard}
              onViewPrompt={(agent) =>
                void alert({ title: `System prompt · ${agent.name}`, message: agent.system || "(empty)" })
              }
            />
          </Match>
          <Match when={props.item.kind === "skill"}>
            <ExistingSkillDetail skill={props.item as ExistingSkill} agents={agents()} wizard={props.wizard} />
          </Match>
          <Match when={props.item.kind === "mcp"}>
            <ExistingMcpDetail server={props.item as ExistingMcp} agents={agents()} wizard={props.wizard} />
          </Match>
          <Match when={props.item.kind === "plugin"}>
            <ExistingPluginDetail plugin={props.item as ExistingPlugin} agents={agents()} wizard={props.wizard} />
          </Match>
          <Match when={props.item.kind === "tool"}>
            <ExistingToolDetail tool={props.item as ExistingTool} agents={agents()} wizard={props.wizard} />
          </Match>
        </Switch>
      )
    }

    const ExistingAccessBlock = (props: { title: string; items: string[]; tone?: "normal" | "warning" }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      return (
        <Show when={props.items.length > 0}>
          <text marginTop={1} fg={theme.text.action.primary.base} attributes={1}>
            {props.title} ({props.items.length})
          </text>
          <For each={props.items}>
            {(entry) => (
              <text fg={props.tone === "warning" ? theme.text.feedback.warning.base : theme.text.muted} wrapMode="word">
                {"  "}• {entry}
              </text>
            )}
          </For>
        </Show>
      )
    }

    const ExistingUsedBy = (props: { item: ExistingItem; agents: ExistingAgent[] }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const users = createMemo(() => existingAgentsUsing(props.item, props.agents))
      return (
        <>
          <SectionTitle>REFERENCED BY AGENTS</SectionTitle>
          <Show
            when={users().length > 0}
            fallback={
              <text fg={theme.text.faint} wrapMode="word">
                No discovered agent grants access to this resource explicitly.
              </text>
            }
          >
            <For each={users()}>{(name) => <text fg={theme.text.muted}>• {name}</text>}</For>
          </Show>
        </>
      )
    }

    const ExistingAgentDetail = (props: { agent: ExistingAgent; wizard?: boolean; onViewPrompt: (agent: ExistingAgent) => void }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const agent = () => props.agent
      const access = () => agent().access
      const hasAccess = () =>
        access().skills.length +
          access().mcp.length +
          access().customTools.length +
          access().pluginTools.length +
          access().builtin.length +
          access().other.length +
          access().legacyTools.length >
        0
      return (
        <box flexDirection="column">
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={theme.text.base} attributes={1}>
              {agent().name}
            </text>
            <text fg={theme.text.action.primary.base}>
              agent · {agent().mode} · {agent().format.toUpperCase()}
            </text>
          </box>
          <text fg={theme.text.faint} wrapMode="word">
            id: {agent().id} · {agent().scope}
            {agent().hidden ? " · hidden" : ""}
            {agent().disabled ? " · disabled" : ""}
            {agent().managed ? " · also in Orchestrator state" : ""}
          </text>
          <Show when={agent().description}>
            <text marginTop={1} fg={theme.text.muted} wrapMode="word">
              {agent().description}
            </text>
          </Show>
          <Show when={agent().model}>
            <text marginTop={1} fg={theme.text.faint}>
              model: {agent().model}
            </text>
          </Show>

          <SectionTitle>SOURCE{agent().sources.length === 1 ? "" : "S"} ({agent().sources.length})</SectionTitle>
          <For each={agent().sources}>
            {(source) => (
              <text fg={theme.text.muted} wrapMode="word">
                •{" "}
                {source.kind === "config"
                  ? `${prettyPath(source.path)} → ${source.section}.${source.key}`
                  : `${prettyPath(source.path)} (markdown)`}{" "}
                · {source.scope}
              </text>
            )}
          </For>

          <SectionTitle>
            SYSTEM PROMPT ({agent().system.trim() ? `${agent().system.split(/\r?\n/).length} line(s)` : "empty"})
          </SectionTitle>
          <Show
            when={agent().system.trim()}
            fallback={
              <text fg={theme.text.faint} wrapMode="word">
                No system prompt set — inherits OpenCode's default prompt.
              </text>
            }
          >
            <text fg={theme.text.muted} wrapMode="word">
              {agent().system}
            </text>
            <Show when={!props.wizard}>
              <text marginTop={1} fg={theme.text.faint}>
                Press Enter → View system prompt for a focused view.
              </text>
            </Show>
          </Show>

          <SectionTitle>ATTACHED TOOLS & RESOURCES</SectionTitle>
          <Show
            when={hasAccess()}
            fallback={
              <text fg={theme.text.faint} wrapMode="word">
                No explicit permission rules found — this agent uses OpenCode's defaults.
              </text>
            }
          >
            <ExistingAccessBlock title="SKILLS" items={access().skills} />
            <ExistingAccessBlock title="MCP SERVERS" items={access().mcp} />
            <ExistingAccessBlock title="CUSTOM & PLUGIN TOOLS" items={[...access().customTools, ...access().pluginTools]} />
            <ExistingAccessBlock title="LEGACY TOOLS (V1)" items={access().legacyTools} />
            <ExistingAccessBlock title="BUILT-IN TOOLS" items={access().builtin} />
            <ExistingAccessBlock title="OTHER TOOL ACTIONS" items={access().other} />
            <ExistingAccessBlock title="DENIED" items={access().denied} tone="warning" />
          </Show>

          <SectionTitle>PERMISSION RULES</SectionTitle>
          <Show
            when={agent().ownRules.length > 0}
            fallback={
              <text fg={theme.text.faint} wrapMode="word">
                No agent-specific permission rules.
              </text>
            }
          >
            <For each={agent().ownRules}>
              {(rule) => (
                <text fg={theme.text.muted} wrapMode="word">
                  {"  "}• {rule.effect} · {rule.action}
                  {rule.resource && rule.resource !== "*" ? ` · "${rule.resource}"` : ""}
                </text>
              )}
            </For>
          </Show>
          <Show when={agent().globalRules.length > 0}>
            <text marginTop={1} fg={theme.text.action.primary.base} attributes={1}>
              INHERITED FROM CONFIG ({agent().globalRules.length})
            </text>
            <For each={agent().globalRules}>
              {(rule) => (
                <text fg={theme.text.faint} wrapMode="word">
                  {"  "}• {rule.effect} · {rule.action}
                  {rule.resource && rule.resource !== "*" ? ` · "${rule.resource}"` : ""}
                </text>
              )}
            </For>
          </Show>

          <Show when={agent().warnings.length > 0}>
            <SectionTitle>NOTES</SectionTitle>
            <For each={agent().warnings}>
              {(warning) => (
                <text fg={theme.text.feedback.warning.base} wrapMode="word">
                  • {warning}
                </text>
              )}
            </For>
          </Show>

          <Show when={!props.wizard}>
            <text marginTop={1} fg={theme.text.faint} wrapMode="word">
              Ignored/unsupported V1 fields (like temperature) are not shown. Press d or Enter → Delete from system to remove this agent from its config file(s), markdown file and Orchestrator state.
            </text>
          </Show>
        </box>
      )
    }

    const ExistingSkillDetail = (props: { skill: ExistingSkill; agents: ExistingAgent[]; wizard?: boolean }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const skill = () => props.skill
      return (
        <box flexDirection="column">
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={theme.text.base} attributes={1}>
              {existingDisplayName(skill())}
            </text>
            <text fg={theme.text.action.primary.base}>
              skill · {skill().sourceKind} · {skill().scope}
            </text>
          </box>
          <text fg={theme.text.faint} wrapMode="word">
            id: {skill().id}
            {skill().managed ? " · managed by Orchestrator" : ""}
          </text>
          <Show when={skill().description}>
            <text marginTop={1} fg={theme.text.muted} wrapMode="word">
              {skill().description}
            </text>
          </Show>
          <SectionTitle>LOCATION</SectionTitle>
          <text fg={theme.text.muted} wrapMode="word">
            {skill().sourceKind === "catalog-url" ? skill().path : prettyPath(skill().dir ?? skill().path)}
          </text>
          <Show when={skill().rootLabel}>
            <text fg={theme.text.faint} wrapMode="word">
              source: {skill().rootLabel}
            </text>
          </Show>
          <Show when={skill().sourceKind !== "catalog-url"}>
            <text fg={theme.text.faint}>
              {skill().files} file{skill().files === 1 ? "" : "s"} ·{" "}
              {skill().autoinvoke ? "advertised to the model" : "hidden from model (autoinvoke false)"}
            </text>
          </Show>
          <Show when={skill().configRef}>
            <text fg={theme.text.faint} wrapMode="word">
              configured in {prettyPath(skill().configRef!.path)} at {skill().configRef!.pointer.join(".")}
            </text>
          </Show>
          <ExistingUsedBy item={skill()} agents={props.agents} />
          <Show when={skill().warnings.length > 0}>
            <SectionTitle>NOTES</SectionTitle>
            <For each={skill().warnings}>
              {(warning) => (
                <text fg={theme.text.feedback.warning.base} wrapMode="word">
                  • {warning}
                </text>
              )}
            </For>
          </Show>
          <Show when={!props.wizard}>
            <text marginTop={1} fg={theme.text.faint} wrapMode="word">
              Press d or Enter → Delete from system to remove this skill from disk (or its catalog entry from the config).
            </text>
          </Show>
        </box>
      )
    }

    const ExistingMcpDetail = (props: { server: ExistingMcp; agents: ExistingAgent[]; wizard?: boolean }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const server = () => props.server
      return (
        <box flexDirection="column">
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={theme.text.base} attributes={1}>
              {server().name}
            </text>
            <text fg={theme.text.action.primary.base}>
              MCP · {server().transport}
              {server().disabled ? " · disabled" : ""}
            </text>
          </box>
          <text fg={theme.text.faint} wrapMode="word">
            {server().scope}
            {server().managed ? " · also in Orchestrator state" : ""}
          </text>
          <SectionTitle>ENDPOINT</SectionTitle>
          <Show when={server().url}>
            <text fg={theme.text.muted} wrapMode="word">
              {server().url}
            </text>
          </Show>
          <Show when={server().command && server().command!.length > 0}>
            <text fg={theme.text.muted} wrapMode="word">
              {server().command!.join(" ")}
            </text>
          </Show>
          <Show when={server().headers.length > 0}>
            <text fg={theme.text.faint} wrapMode="word">
              headers: {server().headers.join(", ")}
            </text>
          </Show>
          <SectionTitle>CONFIGURED IN ({server().sources.length})</SectionTitle>
          <For each={server().sources}>
            {(source) => (
              <text fg={theme.text.muted} wrapMode="word">
                • {prettyPath(source.path)} → {source.section}.{source.key} · {source.scope}
                {source.shape === "v1" ? " · V1 format" : ""}
              </text>
            )}
          </For>
          <ExistingUsedBy item={server()} agents={props.agents} />
          <Show when={!props.wizard}>
            <text marginTop={1} fg={theme.text.faint} wrapMode="word">
              Press d or Enter → Delete from system to remove this server from the config (and Orchestrator state, if present). Restart of the MCP connection happens automatically on reload.
            </text>
          </Show>
        </box>
      )
    }

    const ExistingPluginDetail = (props: { plugin: ExistingPlugin; agents: ExistingAgent[]; wizard?: boolean }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const plugin = () => props.plugin
      return (
        <box flexDirection="column">
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={theme.text.base} attributes={1}>
              {plugin().name}
            </text>
            <text fg={theme.text.action.primary.base}>
              plugin · {plugin().local ? "local" : "package"} · {plugin().scope}
            </text>
          </box>
          <text marginTop={1} fg={theme.text.muted} wrapMode="word">
            spec: {plugin().spec}
          </text>
          <Show when={plugin().resolvedPath}>
            <text fg={theme.text.faint} wrapMode="word">
              path: {prettyPath(plugin().resolvedPath!)}
            </text>
          </Show>
          <Show when={plugin().isSelf}>
            <text marginTop={1} fg={theme.text.feedback.warning.base} wrapMode="word">
              This is the Orchestrator plugin itself. Deleting it here is blocked — use ./uninstall.sh.
            </text>
          </Show>
          <Show when={plugin().managed}>
            <text marginTop={1} fg={theme.text.faint} wrapMode="word">
              Also registered as an Orchestrator building block; deleting removes both.
            </text>
          </Show>
          <SectionTitle>REGISTERED IN ({plugin().sources.length})</SectionTitle>
          <For each={plugin().sources}>
            {(source) => (
              <text fg={theme.text.muted} wrapMode="word">
                •{" "}
                {source.type === "config"
                  ? `${prettyPath(source.path)} → ${source.arrayKey}[${source.index}] · ${source.scope}`
                  : `${prettyPath(source.path)} (auto-discovered file) · ${source.scope}`}
              </text>
            )}
          </For>
          <ExistingUsedBy item={plugin()} agents={props.agents} />
          <Show when={!props.wizard}>
            <text marginTop={1} fg={theme.text.faint} wrapMode="word">
              {plugin().isSelf
                ? "This is the Orchestrator plugin itself — deleting it here is blocked. Remove it with ./uninstall.sh instead."
                : "Press d or Enter → Delete from system to remove it from the config file or delete a local auto-discovered plugin file/package. Package caches stay until OpenCode prunes them."}
            </text>
          </Show>
        </box>
      )
    }

    const ExistingToolDetail = (props: { tool: ExistingTool; agents: ExistingAgent[]; wizard?: boolean }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const tool = () => props.tool
      return (
        <box flexDirection="column">
          <box flexDirection="row" justifyContent="space-between" gap={1}>
            <text fg={theme.text.base} attributes={1}>
              {tool().name}
            </text>
            <text fg={theme.text.action.primary.base}>
              tool · {tool().origin === "config" ? (tool().enabled ? "enabled" : "disabled") : "custom tool file"} · {tool().scope}
            </text>
          </box>
          <Show when={tool().path}>
            <text marginTop={1} fg={theme.text.muted} wrapMode="word">
              {prettyPath(tool().path!)}
            </text>
          </Show>
          <Show when={tool().managed}>
            <text marginTop={1} fg={theme.text.faint} wrapMode="word">
              Also registered as an Orchestrator tool block; deleting removes both.
            </text>
          </Show>
          <SectionTitle>DEFINED IN ({tool().sources.length})</SectionTitle>
          <For each={tool().sources}>
            {(source) => (
              <text fg={theme.text.muted} wrapMode="word">
                •{" "}
                {source.type === "config"
                  ? `${prettyPath(source.path)} → tools.${source.key} · ${source.scope}`
                  : `${prettyPath(source.path)} (custom tool file) · ${source.scope}`}
              </text>
            )}
          </For>
          <ExistingUsedBy item={tool()} agents={props.agents} />
          <Show when={!props.wizard}>
            <text marginTop={1} fg={theme.text.faint} wrapMode="word">
              Press d or Enter → Delete from system to remove the tool setting from the config or delete the custom tool file.
            </text>
          </Show>
        </box>
      )
    }

    const InstallPanel = () => {
      const ctx = usePlugin()
      const theme = ctx.theme
      return (
        <box flexDirection="column" flexGrow={1} paddingX={4} paddingY={1} gap={1}>
          <text fg={theme.text.action.primary.base} attributes={1}>
            Install building blocks from a URL
          </text>
          <text fg={theme.text.muted} wrapMode="word">
            Press a and paste any URL. Orchestrator detects what it is, downloads it and registers it as a reusable building block you can attach to agents or bundle into libraries.
          </text>
          <box flexDirection="column" marginTop={1} gap={1}>
            <For each={INSTALL_KINDS}>
              {(item) => (
                <box flexDirection="row" gap={1}>
                  <text width={9} fg={theme.text.action.primary.base} attributes={1}>
                    {item.tag}
                  </text>
                  <box flexDirection="column" flexGrow={1} flexShrink={1}>
                    <text fg={theme.text.base} wrapMode="word">
                      {item.example}
                    </text>
                    <text fg={theme.text.faint} wrapMode="word">
                      {item.note}
                    </text>
                  </box>
                </box>
              )}
            </For>
          </box>
          <text marginTop={1} fg={theme.text.faint} wrapMode="word">
            Install = download + register. Nothing is attached to an agent until you press t. Refresh from source any time with u.
          </text>
        </box>
      )
    }

    const ImportPanel = () => {
      const ctx = usePlugin()
      const theme = ctx.theme
      return (
        <box flexDirection="column" flexGrow={1} paddingX={4} paddingY={1} gap={1}>
          <text fg={theme.text.action.primary.base} attributes={1}>
            Import a complete agent
          </text>
          <text fg={theme.text.muted} wrapMode="word">
            Press a and paste a share code, bundle URL or file path. The bundle carries the agent definition, its attached building blocks (including complete skill files), tool manifests, MCP endpoints and libraries.
          </text>
          <box flexDirection="column" marginTop={1} gap={1}>
            <For each={INSTALL_TIPS}>
              {(item) => (
                <box flexDirection="row" gap={1}>
                  <text width={13} fg={theme.text.action.primary.base} attributes={1}>
                    {item.tag}
                  </text>
                  <text flexGrow={1} fg={theme.text.muted} wrapMode="word">
                    {item.text}
                  </text>
                </box>
              )}
            </For>
          </box>
          <text marginTop={1} fg={theme.text.faint} wrapMode="word">
            Existing ids are never overwritten silently: Orchestrator lists conflicts and asks first. Skills are extracted to ~/.config/opencode/skills/; plugins referenced by a bundle still need{" "}
            {"opencode plugin add <spec>"}.
          </text>
        </box>
      )
    }

    const ListPane = () => {
      const ctx = usePlugin()
      const theme = ctx.theme
      rowRefs = []
      return (
        <box flexDirection="column" width={36} flexShrink={0}>
          <box flexDirection="row" justifyContent="space-between">
            <text fg={theme.text.muted} attributes={1}>
              {listTitle()}
            </text>
            <text fg={theme.text.faint}>
              {rows().length} item{rows().length === 1 ? "" : "s"}
            </text>
          </box>
          <scrollbox
            ref={(el: BoxRenderable) => {
              listScroll = el as unknown as ScrollBoxRenderable
            }}
            flexGrow={1}
            marginTop={1}
            focused={false}
          >
            <Show
              when={rows().length > 0}
              fallback={
                <box paddingX={1} paddingY={1}>
                  <text fg={theme.text.faint} wrapMode="word">
                    {emptyHint()}
                  </text>
                </box>
              }
            >
              <For each={rows()}>
                {(row, i) => {
                  const selected = () => i() === currentIndex()
                  return (
                    <box
                      ref={(el: BoxRenderable) => {
                        rowRefs[i()] = el
                      }}
                      flexDirection="row"
                      gap={1}
                      paddingX={1}
                      backgroundColor={selected() ? theme.background.raised.high : undefined}
                      onMouseDown={() => setIndex(i())}
                    >
                      <text fg={selected() ? theme.text.action.primary.base : theme.text.faint}>{selected() ? "▸" : " "}</text>
                      <box flexDirection="column" flexGrow={1} flexShrink={1}>
                        <box flexDirection="row" justifyContent="space-between" gap={1}>
                          <text fg={selected() ? theme.text.base : theme.text.muted} attributes={selected() ? 1 : 0}>
                            {row.title}
                          </text>
                          <Show when={row.tag}>
                            <text fg={selected() ? theme.text.action.primary.base : theme.text.faint}>{row.tag}</text>
                          </Show>
                        </box>
                        <Show when={row.sub}>
                          <text fg={theme.text.faint}>{row.sub}</text>
                        </Show>
                      </box>
                    </box>
                  )
                }}
              </For>
            </Show>
          </scrollbox>
        </box>
      )
    }

    const DetailPane = () => {
      const ctx = usePlugin()
      const theme = ctx.theme
      return (
        <box
          flexDirection="column"
          flexGrow={1}
          flexShrink={1}
          border
          borderStyle="rounded"
          borderColor={theme.border.base}
          backgroundColor={theme.background.raised.base}
          title=" Details "
          titleColor={theme.text.faint}
        >
          <scrollbox
            ref={(el: BoxRenderable) => {
              detailScroll = el as unknown as ScrollBoxRenderable
            }}
            flexGrow={1}
            focused={false}
            paddingX={1}
          >
            <box flexDirection="column" paddingY={0}>
              <Switch>
                <Match when={tab() !== "existing" && selectedExisting()}>{(item) => <ExistingDetail item={item()} />}</Match>
                <Match when={tab() === "agents"}>
                  <Show
                    when={selectedAgent()}
                    fallback={<EmptyDetail text="No agent selected. Press 1 then a to create one." />}
                  >
                    {(agent) => <AgentDetail agent={agent()} />}
                  </Show>
                </Match>
                <Match when={Boolean(KIND_BY_TAB[tab()])}>
                  <Show
                    when={selectedResource()}
                    fallback={<EmptyDetail text="Nothing selected here yet. Press a to install one from a URL." />}
                  >
                    {(resource) => <ResourceDetail resource={resource()} />}
                  </Show>
                </Match>
                <Match when={tab() === "libraries"}>
                  <Show
                    when={selectedLibrary()}
                    fallback={<EmptyDetail text="No library selected. Press a to create one." />}
                  >
                    {(library) => <LibraryDetail library={library()} />}
                  </Show>
                </Match>
                <Match when={tab() === "existing"}>
                  <Show
                    when={selectedExisting()}
                    fallback={
                      <EmptyDetail text="No existing item selected. Press 9 to scan, r to rescan. Discovered agents, skills, MCP servers, plugins and tool settings appear here." />
                    }
                  >
                    {(item) => <ExistingDetail item={item()} />}
                  </Show>
                </Match>
              </Switch>
            </box>
          </scrollbox>
        </box>
      )
    }

    const CleanupButton = (props: {
      label: string
      hint: string
      tone?: "normal" | "primary" | "danger"
      onPress: () => unknown
    }) => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const fg = () =>
        props.tone === "danger"
          ? theme.text.feedback.warning.base
          : props.tone === "primary"
            ? theme.text.action.primary.base
            : theme.text.base
      return (
        <box
          flexDirection="row"
          gap={1}
          paddingX={1}
          backgroundColor={theme.background.raised.high}
          onMouseDown={() => {
            if (!busy() && !modalOpen()) void props.onPress()
          }}
        >
          <text fg={fg()} attributes={1}>
            {props.label}
          </text>
          <text fg={theme.text.faint}>{props.hint}</text>
        </box>
      )
    }

    const CleanupPage = () => {
      const ctx = usePlugin()
      const theme = ctx.theme
      const total = createMemo(() => wizardAll().length)
      const currentPos = createMemo(() => {
        const list = wizardItems()
        if (list.length === 0) return 0
        return Math.min(wizardIndex(), list.length - 1) + 1
      })
      return (
        <box flexDirection="column" flexGrow={1} backgroundColor={theme.background.base}>
          {/* Header */}
          <box
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
            paddingX={2}
            backgroundColor={theme.background.raised.base}
          >
            <box flexDirection="row" gap={1}>
              <text fg={theme.text.action.primary.base} attributes={1}>
                ◆ AGENT ORCHESTRATOR
              </text>
              <text fg={theme.text.muted}>first-run cleanup · OpenCode only · delete or keep existing items</text>
            </box>
            <Show
              when={!busy()}
              fallback={
                <text fg={theme.text.feedback.warning.base} attributes={1}>
                  ● {busy()}
                </text>
              }
            >
              <text fg={theme.text.faint}>
                {wizardItems().length} undecided · {progress().kept.length} kept · {progress().deleted.length} deleted
              </text>
            </Show>
          </box>
          <box paddingX={2} backgroundColor={theme.background.raised.base}>
            <text fg={theme.text.faint} wrapMode="word">
              Delete removes the item from the system · Keep leaves it · Save stores progress &amp; exits · Keep all / Delete all finish now.
            </text>
          </box>
          <box height={1} />

          <Show
            when={wizardItem()}
            fallback={
              <box flexGrow={1} alignItems="center" justifyContent="center" paddingX={4}>
                <text fg={theme.text.muted} wrapMode="word">
                  All discovered items have been handled.
                </text>
              </box>
            }
          >
            {(item) => (
              <box
                flexDirection="column"
                flexGrow={1}
                flexShrink={1}
                marginX={2}
                border
                borderStyle="rounded"
                borderColor={theme.border.base}
                backgroundColor={theme.background.raised.base}
                title={` Item ${currentPos()} of ${wizardItems().length} undecided · ${total()} discovered `}
                titleColor={theme.text.faint}
              >
                <scrollbox
                  ref={(el: BoxRenderable) => {
                    wizardScroll = el as unknown as ScrollBoxRenderable
                  }}
                  flexGrow={1}
                  focused={false}
                  paddingX={1}
                >
                  <box flexDirection="column" paddingY={0}>
                    <ExistingDetail item={item()} wizard />
                  </box>
                </scrollbox>
              </box>
            )}
          </Show>

          {/* Action buttons */}
          <box
            flexDirection="row"
            justifyContent="space-between"
            paddingX={2}
            gap={1}
            backgroundColor={theme.background.raised.base}
          >
            <box flexDirection="row" gap={1}>
              <CleanupButton label="Delete" hint="d" tone="danger" onPress={() => wizardDelete()} />
              <CleanupButton label="Keep" hint="k / enter" tone="primary" onPress={() => wizardKeep()} />
            </box>
            <box flexDirection="row" gap={1}>
              <CleanupButton label="Save" hint="s" onPress={() => wizardSave()} />
              <CleanupButton label="Keep all" hint="a" onPress={() => wizardKeepAll()} />
              <CleanupButton label="Delete all" hint="x" tone="danger" onPress={() => wizardDeleteAll()} />
            </box>
          </box>
          <box paddingX={2} backgroundColor={theme.background.raised.base}>
            <text fg={theme.text.faint}>
              d delete current · k/enter keep current · pgup/pgdn scroll · s save & exit · a keep all · x delete all · esc
              save & exit
            </text>
          </box>
        </box>
      )
    }

    function OrchestratorPage() {
      const ctx = usePlugin()
      const theme = ctx.theme
      onMount(() => {
        setMounted(true)
        refresh()
      })
      onCleanup(() => {
        setMounted(false)
        listScroll = undefined
        detailScroll = undefined
        rowRefs = []
      })
      const isListTab = () => tab() !== "install" && tab() !== "import"
      return (
        <Show when={!cleanup()} fallback={<CleanupPage />}>
          <box flexDirection="column" flexGrow={1} backgroundColor={theme.background.base}>
            {/* Header */}
          <box
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
            paddingX={2}
            backgroundColor={theme.background.raised.base}
          >
            <box flexDirection="row" gap={1}>
              <text fg={theme.text.action.primary.base} attributes={1}>
                ◆ AGENT ORCHESTRATOR
              </text>
              <text fg={theme.text.faint}>build · install · attach · share</text>
            </box>
            <Show
              when={!busy()}
              fallback={
                <text fg={theme.text.feedback.warning.base} attributes={1}>
                  ● {busy()}
                </text>
              }
            >
              <text fg={theme.text.faint}>
                {Object.keys(state().agents).length} agents · {Object.keys(state().resources).length} blocks ·{" "}
                {Object.keys(state().libraries).length} libraries
              </text>
            </Show>
          </box>

          {/* Tabs */}
          <box flexDirection="row" paddingX={2} gap={1} backgroundColor={theme.background.raised.base}>
            <For each={TABS}>
              {(item) => {
                const active = () => tab() === item.id
                return (
                  <box
                    flexDirection="row"
                    gap={1}
                    paddingX={1}
                    backgroundColor={active() ? theme.background.raised.high : theme.background.raised.base}
                    onMouseDown={() => selectTab(item.id)}
                  >
                    <text fg={active() ? theme.text.action.primary.base : theme.text.faint}>{item.key}</text>
                    <text fg={active() ? theme.text.base : theme.text.muted} attributes={active() ? 1 : 0}>
                      {item.label}
                    </text>
                    <Show when={tabCount(item.id) > 0}>
                      <text fg={active() ? theme.text.action.primary.base : theme.text.faint}>{tabCount(item.id)}</text>
                    </Show>
                  </box>
                )
              }}
            </For>
          </box>
          <box height={1} backgroundColor={theme.background.raised.base} />

          {/* Body */}
          <Switch>
            <Match when={isListTab()}>
              <box flexDirection="row" flexGrow={1} gap={1} paddingX={2} paddingY={1}>
                <ListPane />
                <DetailPane />
              </box>
            </Match>
            <Match when={tab() === "install"}>
              <InstallPanel />
            </Match>
            <Match when={tab() === "import"}>
              <ImportPanel />
            </Match>
          </Switch>

          {/* Footer */}
          <box
            flexDirection="row"
            justifyContent="space-between"
            paddingX={2}
            backgroundColor={theme.background.raised.base}
          >
            <text fg={theme.text.faint}>{footerHints()}</text>
            <text fg={theme.text.faint}>h help · esc home</text>
          </box>
          </box>
        </Show>
      )
    }

    return () => {
      if (autoCleanupTimer) clearTimeout(autoCleanupTimer)
      unregister()
    }
  },
})
