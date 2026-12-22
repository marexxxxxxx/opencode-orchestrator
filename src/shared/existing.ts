/**
 * Discovery and removal of agents, skills, MCP servers, plugins and tool
 * settings that already exist on the machine (in OpenCode config files,
 * agent/skill folders, etc.) independently of the Orchestrator state.
 *
 * Everything here is synchronous because it runs in the TUI process against
 * the local filesystem (same config directory as the server plugin).
 */
import { linkId, linkTargetOf, withoutLinks } from "./links.ts"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { removeResource } from "./ops.ts"
import { cloneState, normalizeMcpToolPart, opencodeConfigDir, type State } from "./state.ts"

export type ExistingKind = "agent" | "skill" | "tool" | "mcp" | "plugin"
export type ExistingScope = "system" | "global" | "project" | "config" | "tui"
export type PermissionEffect = "allow" | "deny" | "ask"

export interface ExistingPermissionRule {
  action: string
  resource: string
  effect: PermissionEffect
}

/* ------------------------------------------------------------------ */
/* Item types                                                         */
/* ------------------------------------------------------------------ */

export interface AgentFileSource {
  kind: "file"
  path: string
  scope: ExistingScope
}

export interface AgentConfigSource {
  kind: "config"
  path: string
  section: "agents" | "agent" | "mode" | "modes"
  key: string
  scope: ExistingScope
}

export type AgentSource = AgentFileSource | AgentConfigSource

export interface AgentAccess {
  skills: string[]
  mcp: string[]
  customTools: string[]
  pluginTools: string[]
  builtin: string[]
  other: string[]
  legacyTools: string[]
  denied: string[]
}

export interface ExistingAgent {
  key: string
  kind: "agent"
  id: string
  name: string
  description?: string
  mode: string
  model?: string
  system: string
  hidden: boolean
  disabled: boolean
  color?: string
  steps?: number
  scope: ExistingScope
  format: "v2" | "v1"
  sources: AgentSource[]
  ownRules: ExistingPermissionRule[]
  globalRules: ExistingPermissionRule[]
  legacyTools?: Record<string, boolean>
  access: AgentAccess
  managed: boolean
  warnings: string[]
}

export interface SkillConfigRef {
  path: string
  pointer: Array<string | number>
}

export interface ExistingSkill {
  key: string
  kind: "skill"
  id: string
  name: string
  description?: string
  /** SKILL.md, flat markdown file or catalog URL. */
  path: string
  /** Skill directory for directory-form skills. */
  dir?: string
  sourceKind: "dir" | "file" | "catalog-url"
  scope: ExistingScope
  rootLabel?: string
  files: number
  autoinvoke: boolean
  managed: boolean
  configRef?: SkillConfigRef
  warnings: string[]
}

export interface McpSource {
  path: string
  section: "mcp.servers" | "mcp"
  key: string
  scope: ExistingScope
  shape: "v2" | "v1"
}

export interface ExistingMcp {
  key: string
  kind: "mcp"
  name: string
  transport: "remote" | "local" | "unknown"
  url?: string
  command?: string[]
  headers: string[]
  disabled: boolean
  scope: ExistingScope
  sources: McpSource[]
  managed: boolean
}

export interface PluginConfigSource {
  type: "config"
  path: string
  arrayKey: "plugins" | "plugin"
  index: number
  scope: ExistingScope
}

export interface PluginAutoSource {
  type: "auto"
  path: string
  scope: ExistingScope
}

export type PluginSource = PluginConfigSource | PluginAutoSource

export interface ExistingPlugin {
  key: string
  kind: "plugin"
  spec: string
  name: string
  resolvedPath?: string
  local: boolean
  isSelf: boolean
  scope: ExistingScope
  sources: PluginSource[]
  managed: boolean
}

export interface ToolConfigSource {
  type: "config"
  path: string
  key: string
  scope: ExistingScope
}

export interface ToolFileSource {
  type: "file"
  path: string
  scope: ExistingScope
}

export type ToolSource = ToolConfigSource | ToolFileSource

export interface ExistingTool {
  key: string
  kind: "tool"
  name: string
  /** false when the config disables the tool (`"name": false`). */
  enabled: boolean
  origin: "config" | "file"
  path?: string
  scope: ExistingScope
  sources: ToolSource[]
  managed: boolean
}

export type ExistingItem = ExistingAgent | ExistingSkill | ExistingMcp | ExistingPlugin | ExistingTool

export interface ExistingScanResult {
  items: ExistingItem[]
  warnings: string[]
  scannedAt: string
  cwd: string
  configDir: string
}

export interface ExistingRemovalResult {
  nextState: State
  stateChanged: boolean
  removedPaths: string[]
  editedConfigs: string[]
  backups: string[]
  warnings: string[]
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                      */
/* ------------------------------------------------------------------ */

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isDir(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile()
  } catch {
    return false
  }
}

function listDir(target: string): fs.Dirent[] {
  try {
    return fs.readdirSync(target, { withFileTypes: true })
  } catch {
    return []
  }
}

function expandHome(value: string): string {
  const trimmed = value.trim()
  if (trimmed === "~") return os.homedir()
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2))
  return trimmed
}

export function resolveFrom(base: string, value: string): string {
  const expanded = expandHome(value)
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(base, expanded)
}

export function prettyPath(target: string): string {
  const home = os.homedir()
  const normalized = path.normalize(target)
  if (normalized === home) return "~"
  if (normalized.startsWith(home + path.sep)) return `~${normalized.slice(home.length)}`
  return normalized
}

function samePath(a: string, b: string): boolean {
  return path.resolve(a) === path.resolve(b)
}

function nearestScope(paths: ExistingScope[]): ExistingScope {
  if (paths.includes("project")) return "project"
  if (paths.includes("global")) return "global"
  if (paths.includes("tui")) return "tui"
  if (paths.includes("config")) return "config"
  return paths[0] ?? "global"
}

/**
 * Claude Code / other-agent compatibility folders (`.claude/`, `.agents/`)
 * are intentionally out of scope: this tool only manages OpenCode sources.
 */
function isOtherAgentPath(target: string): boolean {
  const parts = path.resolve(target).split(path.sep)
  return parts.some((part) => part === ".claude" || part === ".agents")
}

/* ------------------------------------------------------------------ */
/* JSONC parsing                                                      */
/* ------------------------------------------------------------------ */

/** Parses JSON with comments and trailing commas (OpenCode accepts JSONC). */
export function parseJsonc(raw: string): unknown {
  let out = ""
  let inString = false
  let quote = ""
  let i = 0
  const text = raw.replace(/^\uFEFF/, "")
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (inString) {
      out += ch
      if (ch === "\\") {
        if (i + 1 < text.length) {
          out += text[i + 1]
          i += 2
          continue
        }
      } else if (ch === quote) {
        inString = false
      }
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = true
      quote = ch
      out += ch
      i += 1
      continue
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1
      continue
    }
    if (ch === "/" && next === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  // Remove trailing commas outside strings.
  let cleaned = ""
  inString = false
  let j = 0
  while (j < out.length) {
    const ch = out[j]
    if (inString) {
      cleaned += ch
      if (ch === "\\") {
        if (j + 1 < out.length) {
          cleaned += out[j + 1]
          j += 2
          continue
        }
      } else if (ch === '"') {
        inString = false
      }
      j += 1
      continue
    }
    if (ch === '"') {
      inString = true
      cleaned += ch
      j += 1
      continue
    }
    if (ch === ",") {
      let k = j + 1
      while (k < out.length && /\s/.test(out[k])) k += 1
      if (out[k] === "}" || out[k] === "]") {
        j += 1
        continue
      }
    }
    cleaned += ch
    j += 1
  }
  return JSON.parse(cleaned)
}

/* ------------------------------------------------------------------ */
/* YAML frontmatter (subset used by OpenCode agent & skill files)     */
/* ------------------------------------------------------------------ */

interface YamlLine {
  indent: number
  text: string
  raw: string
}

function stripYamlInlineComment(text: string): string {
  let quote: string | null = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i)
    }
  }
  return text
}

function tokenizeYaml(source: string): YamlLine[] {
  const out: YamlLine[] = []
  for (const rawLine of source.replace(/\r\n?/g, "\n").split("\n")) {
    const expanded = rawLine.replace(/\t/g, "  ")
    const trimmed = expanded.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const indent = expanded.length - expanded.trimStart().length
    const text = stripYamlInlineComment(trimmed).trimEnd()
    if (!text.trim()) continue
    out.push({ indent, text: text.trim(), raw: expanded })
  }
  return out
}

function isSeqItem(text: string): boolean {
  return text === "-" || text.startsWith("- ")
}

function findKeyColon(text: string): number {
  let quote: string | null = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === ":" && (i === text.length - 1 || /\s/.test(text[i + 1]))) return i
  }
  return -1
}

function unquoteYaml(text: string): string {
  const s = text.trim()
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1)
  }
  return s
}

function splitFlow(text: string): string[] {
  const parts: string[] = []
  let current = ""
  let quote: string | null = null
  let depth = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      current += ch
      if (quote === '"' && ch === "\\") {
        if (i + 1 < text.length) {
          current += text[i + 1]
          i += 1
        }
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === "[" || ch === "{") depth += 1
    if (ch === "]" || ch === "}") depth -= 1
    if (ch === "," && depth === 0) {
      parts.push(current.trim())
      current = ""
      continue
    }
    current += ch
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

function parseYamlScalar(raw: string): unknown {
  const s = raw.trim()
  if (!s) return null
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s)
    } catch {
      return s.slice(1, -1)
    }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'")
  }
  const lower = s.toLowerCase()
  if (lower === "true") return true
  if (lower === "false") return false
  if (lower === "null" || s === "~") return null
  if (/^-?(0|[1-9]\d*)$/.test(s)) return Number(s)
  if (/^-?(0|[1-9]\d*)\.\d+$/.test(s)) return Number(s)
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim()
    if (!inner) return []
    return splitFlow(inner).map((part) => parseYamlScalar(part))
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim()
    const result: Record<string, unknown> = {}
    if (!inner) return result
    for (const part of splitFlow(inner)) {
      const idx = findKeyColon(part)
      if (idx < 0) continue
      result[unquoteYaml(part.slice(0, idx))] = parseYamlScalar(part.slice(idx + 1))
    }
    return result
  }
  return s
}

function parseYamlDocument(source: string): unknown {
  const lines = tokenizeYaml(source)
  let pos = 0
  const eof = () => pos >= lines.length
  const peek = () => lines[pos]

  function parseBlockScalar(indicator: string, keyIndent: number): string {
    const folded = indicator.startsWith(">")
    const raw: string[] = []
    let base: number | undefined
    while (!eof() && peek().indent > keyIndent) {
      const line = lines[pos]
      pos += 1
      if (base === undefined) base = line.indent
      raw.push(" ".repeat(Math.max(0, line.indent - base)) + line.raw.trim())
    }
    const joined = folded ? raw.join(" ") : raw.join("\n")
    return indicator.includes("-") ? joined.replace(/\n+$/, "") : joined
  }

  function valueAfter(rest: string, keyIndent: number): unknown {
    if (rest.startsWith("|") || rest.startsWith(">")) {
      return parseBlockScalar(rest, keyIndent)
    }
    if (rest !== "") return parseYamlScalar(rest)
    if (eof()) return null
    const next = peek()
    if (next.indent > keyIndent) return parseNode(next.indent)
    if (next.indent === keyIndent && isSeqItem(next.text)) return parseSeq(next.indent)
    return null
  }

  function parseEntryInto(target: Record<string, unknown>, text: string, keyIndent: number): void {
    const idx = findKeyColon(text)
    if (idx < 0) return
    const key = unquoteYaml(text.slice(0, idx))
    if (!key) return
    const rest = text.slice(idx + 1).trim()
    target[key] = valueAfter(rest, keyIndent)
  }

  function parseSeq(indent: number): unknown[] {
    const out: unknown[] = []
    while (!eof()) {
      const line = peek()
      if (line.indent !== indent || !isSeqItem(line.text)) break
      const rest = line.text === "-" ? "" : line.text.slice(2).trimStart()
      const restCol = indent + (line.text.length - rest.length)
      pos += 1
      if (!rest) {
        if (!eof() && peek().indent > indent) out.push(parseNode(peek().indent))
        else out.push(null)
        continue
      }
      if (findKeyColon(rest) >= 0) {
        const item: Record<string, unknown> = {}
        parseEntryInto(item, rest, restCol)
        while (!eof() && peek().indent > indent) {
          const cont = peek()
          if (isSeqItem(cont.text) || findKeyColon(cont.text) < 0) break
          pos += 1
          parseEntryInto(item, cont.text, cont.indent)
        }
        out.push(item)
      } else {
        out.push(parseYamlScalar(rest))
      }
    }
    return out
  }

  function parseMap(indent: number): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    while (!eof()) {
      const line = peek()
      if (line.indent !== indent || isSeqItem(line.text)) break
      if (findKeyColon(line.text) < 0) {
        pos += 1
        continue
      }
      pos += 1
      parseEntryInto(out, line.text, indent)
    }
    return out
  }

  function parseNode(indent: number): unknown {
    if (eof()) return null
    const line = peek()
    if (line.indent < indent) return null
    if (isSeqItem(line.text)) return parseSeq(line.indent)
    return parseMap(line.indent)
  }

  if (eof()) return {}
  // Root is virtually always a mapping; allow stray lines at column 0.
  if (isSeqItem(lines[0].text)) return parseSeq(lines[0].indent)
  return parseMap(lines[0].indent)
}

export interface FrontmatterResult {
  data: Record<string, unknown>
  body: string
  hasFrontmatter: boolean
}

export function parseFrontmatter(text: string): FrontmatterResult {
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  const lines = clean.split("\n")
  if (!lines.length || lines[0].trim() !== "---") return { data: {}, body: clean, hasFrontmatter: false }
  let end = -1
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (trimmed === "---" || trimmed === "...") {
      end = i
      break
    }
  }
  if (end < 0) return { data: {}, body: clean, hasFrontmatter: false }
  let data: Record<string, unknown> = {}
  try {
    const parsed = parseYamlDocument(lines.slice(1, end).join("\n"))
    if (isObj(parsed)) data = parsed
  } catch {
    data = {}
  }
  return { data, body: lines.slice(end + 1).join("\n").replace(/^\n+/, ""), hasFrontmatter: true }
}

/* ------------------------------------------------------------------ */
/* Config file locations                                              */
/* ------------------------------------------------------------------ */

interface ConfigLocation {
  path: string
  scope: ExistingScope
}

interface LoadedConfig extends ConfigLocation {
  data: Record<string, unknown>
  raw: string
}

function systemConfigDirs(): string[] {
  if (process.platform === "darwin") return ["/Library/Application Support/opencode"]
  if (process.platform === "win32") {
    const programData = process.env.ProgramData ?? "C:\\ProgramData"
    return [path.join(programData, "opencode")]
  }
  return ["/etc/opencode"]
}

function ancestorDirs(from: string): string[] {
  const dirs: string[] = []
  let current = path.resolve(from)
  while (true) {
    dirs.push(current)
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return dirs
}

function configFileCandidates(dir: string): string[] {
  return [path.join(dir, "opencode.json"), path.join(dir, "opencode.jsonc")]
}

function collectConfigLocations(): ConfigLocation[] {
  const configDir = opencodeConfigDir()
  const out: ConfigLocation[] = []
  const seen = new Set<string>()
  const push = (file: string, scope: ExistingScope) => {
    const resolved = path.resolve(file)
    if (seen.has(resolved)) return
    seen.add(resolved)
    if (isFile(resolved)) out.push({ path: resolved, scope })
  }
  for (const dir of systemConfigDirs()) {
    for (const file of configFileCandidates(dir)) push(file, "system")
  }
  for (const file of configFileCandidates(configDir)) push(file, "global")
  const ancestors = ancestorDirs(process.cwd()).reverse()
  for (const dir of ancestors) {
    push(path.join(dir, ".opencode", "opencode.json"), "project")
    push(path.join(dir, ".opencode", "opencode.jsonc"), "project")
    push(path.join(dir, "opencode.json"), "project")
    push(path.join(dir, "opencode.jsonc"), "project")
  }
  return out
}

function loadConfigs(warnings: string[]): LoadedConfig[] {
  const out: LoadedConfig[] = []
  for (const location of collectConfigLocations()) {
    let raw = ""
    try {
      raw = fs.readFileSync(location.path, "utf8")
    } catch (error) {
      warnings.push(`${prettyPath(location.path)}: could not be read (${error instanceof Error ? error.message : String(error)})`)
      continue
    }
    if (!raw.trim()) continue
    try {
      const parsed = parseJsonc(raw)
      if (!isObj(parsed)) {
        warnings.push(`${prettyPath(location.path)}: config root is not a JSON object`)
        continue
      }
      out.push({ ...location, data: parsed, raw })
    } catch (error) {
      warnings.push(`${prettyPath(location.path)}: invalid JSON (${error instanceof Error ? error.message : String(error)})`)
    }
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Permissions                                                        */
/* ------------------------------------------------------------------ */

const LEGACY_ACTION_MAP: Record<string, string> = {
  bash: "shell",
  task: "subagent",
  write: "edit",
  patch: "edit",
}

const BUILTIN_ACTIONS = new Set([
  "read",
  "write",
  "edit",
  "patch",
  "glob",
  "grep",
  "list",
  "shell",
  "bash",
  "task",
  "webfetch",
  "websearch",
  "question",
  "skill",
  "todowrite",
  "todoread",
  "external_directory",
  "subagent",
  "execute",
  "classify",
  "generate_image",
  "generate_video",
  "browser",
  "opencode_list_mcp_resources",
  "opencode_read_mcp_resource",
])

function normalizeEffect(value: unknown): PermissionEffect | undefined {
  return value === "allow" || value === "ask" || value === "deny" ? value : undefined
}

/**
 * Accepts V2 permission arrays (`{action, resource, effect}[]`) and V1
 * permission maps (`{ bash: "ask" | { "git push *": "ask" } }`).
 */
function asPermissionRules(value: unknown): ExistingPermissionRule[] {
  const rules: ExistingPermissionRule[] = []
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!isObj(entry)) continue
      const action = typeof entry.action === "string" ? entry.action.trim() : ""
      const resource = typeof entry.resource === "string" ? entry.resource : "*"
      const effect = normalizeEffect(entry.effect)
      if (action && effect) rules.push({ action, resource: resource || "*", effect })
    }
    return rules
  }
  if (isObj(value)) {
    for (const [rawAction, spec] of Object.entries(value)) {
      const action = LEGACY_ACTION_MAP[rawAction] ?? rawAction
      if (typeof spec === "string") {
        const effect = normalizeEffect(spec)
        if (effect) rules.push({ action, resource: "*", effect })
      } else if (isObj(spec)) {
        for (const [resource, rawEffect] of Object.entries(spec)) {
          const effect = normalizeEffect(rawEffect)
          if (effect) rules.push({ action, resource, effect })
        }
      }
    }
  }
  return rules
}

function asLegacyTools(value: unknown): Record<string, boolean> | undefined {
  if (!isObj(value)) return undefined
  const out: Record<string, boolean> = {}
  let any = false
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === "boolean") {
      out[key] = raw
      any = true
    }
  }
  return any ? out : undefined
}

function legacyToolsToRules(tools: Record<string, boolean> | undefined): ExistingPermissionRule[] {
  if (!tools) return []
  const rules: ExistingPermissionRule[] = []
  for (const [rawName, enabled] of Object.entries(tools)) {
    const action = LEGACY_ACTION_MAP[rawName] ?? rawName
    rules.push({ action, resource: "*", effect: enabled ? "allow" : "deny" })
  }
  return rules
}

function modelToString(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined
  if (isObj(value)) {
    const provider = typeof value.providerID === "string" ? value.providerID : typeof value.provider === "string" ? value.provider : ""
    const model = typeof value.model === "string" ? value.model : typeof value.modelID === "string" ? value.modelID : typeof value.id === "string" ? value.id : ""
    if (!provider || !model) return undefined
    const variant = typeof value.variant === "string" && value.variant ? `#${value.variant}` : ""
    return `${provider}/${model}${variant}`
  }
  return undefined
}

function agentModel(obj: Record<string, unknown>): string | undefined {
  const base = modelToString(obj.model)
  if (base && !base.includes("#") && typeof obj.variant === "string" && obj.variant.trim()) {
    return `${base}#${obj.variant.trim()}`
  }
  return base
}

function patternMatches(pattern: string, value: string): boolean {
  if (pattern === "*" || pattern === "") return true
  if (!pattern.includes("*")) return pattern === value
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*")
  try {
    return new RegExp(`^${escaped}$`).test(value)
  } catch {
    return pattern === value
  }
}

/* ------------------------------------------------------------------ */
/* Agents                                                             */
/* ------------------------------------------------------------------ */

interface AgentDefinition {
  id: string
  name?: string
  description?: string
  mode?: string
  model?: string
  system?: string
  hidden?: boolean
  disabled?: boolean
  color?: string
  steps?: number
  format: "v2" | "v1"
  source: AgentSource
  rules: ExistingPermissionRule[]
  legacyTools?: Record<string, boolean>
  warnings: string[]
}

const AGENT_CONFIG_SECTIONS: Array<{ section: AgentConfigSource["section"]; legacy: boolean }> = [
  { section: "agents", legacy: false },
  { section: "agent", legacy: true },
  { section: "mode", legacy: true },
  { section: "modes", legacy: true },
]

function normalizeMode(value: unknown): string | undefined {
  return value === "primary" || value === "subagent" || value === "all" ? value : undefined
}

function detectLegacyFormat(obj: Record<string, unknown>): "v2" | "v1" {
  if (["permissions", "request", "system", "disabled"].some((key) => key in obj)) return "v2"
  if (["permission", "tools", "temperature", "top_p", "prompt", "maxSteps", "disable", "variant"].some((key) => key in obj)) {
    return "v1"
  }
  return "v2"
}

function configAgentDefinition(
  id: string,
  raw: Record<string, unknown>,
  source: AgentConfigSource,
  sectionLegacy: boolean,
): AgentDefinition {
  const format = detectLegacyFormat(raw)
  const legacyTools = asLegacyTools(raw.tools)
  const rules = [
    ...asPermissionRules(raw.permissions),
    ...asPermissionRules(raw.permission),
    ...legacyToolsToRules(legacyTools),
  ]
  const system =
    typeof raw.system === "string" ? raw.system : typeof raw.prompt === "string" ? raw.prompt : ""
  const stepsRaw = typeof raw.steps === "number" ? raw.steps : typeof raw.maxSteps === "number" ? raw.maxSteps : undefined
  const definition: AgentDefinition = {
    id,
    name: typeof raw.name === "string" && raw.name.trim() && !sectionLegacy ? raw.name.trim() : id,
    description: typeof raw.description === "string" ? raw.description : undefined,
    mode: normalizeMode(raw.mode) ?? "primary",
    model: agentModel(raw),
    system,
    hidden: raw.hidden === true ? true : undefined,
    disabled: raw.disabled === true || raw.disable === true ? true : undefined,
    color: typeof raw.color === "string" ? raw.color : undefined,
    steps: stepsRaw && stepsRaw > 0 ? Math.floor(stepsRaw) : undefined,
    format,
    source,
    rules,
    legacyTools,
    warnings: [],
  }
  return definition
}

function markdownAgentDefinition(
  file: string,
  idFromPath: string,
  sourceScope: ExistingScope,
  forcedPrimary: boolean,
): AgentDefinition {
  const warnings: string[] = []
  let rawText = ""
  try {
    rawText = fs.readFileSync(file, "utf8")
  } catch (error) {
    warnings.push(`Could not read agent file (${error instanceof Error ? error.message : String(error)})`)
  }
  const fm = parseFrontmatter(rawText)
  const data = fm.data
  const explicitId = typeof data.name === "string" && data.name.trim() ? data.name.trim() : undefined
  const id = explicitId ?? idFromPath
  const legacyTools = asLegacyTools(data.tools)
  const rules = [
    ...asPermissionRules(data.permissions),
    ...asPermissionRules(data.permission),
    ...legacyToolsToRules(legacyTools),
  ]
  const body = fm.body.trim()
  const fmSystem = typeof data.system === "string" ? data.system.trim() : ""
  const system = body || fmSystem
  const format = detectLegacyFormat(data)
  return {
    id,
    name: id,
    description: typeof data.description === "string" ? data.description : undefined,
    mode: normalizeMode(data.mode) ?? (forcedPrimary ? "primary" : "primary"),
    model: agentModel(data),
    system,
    hidden: data.hidden === true ? true : undefined,
    disabled: data.disabled === true || data.disable === true ? true : undefined,
    color: typeof data.color === "string" ? data.color : undefined,
    steps: typeof data.steps === "number" && data.steps > 0 ? Math.floor(data.steps) : undefined,
    format,
    source: { kind: "file", path: file, scope: sourceScope },
    rules,
    legacyTools,
    warnings,
  }
}

function collectMarkdownFiles(root: string): string[] {
  const files: string[] = []
  const visit = (dir: string, depth: number) => {
    if (depth > 8) return
    for (const entry of listDir(dir).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full, depth + 1)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) files.push(full)
    }
  }
  visit(root, 0)
  return files
}

function scanAgentDefinitions(configs: LoadedConfig[]): { definitions: AgentDefinition[]; warnings: string[] } {
  const definitions: AgentDefinition[] = []
  const warnings: string[] = []

  for (const config of configs) {
    for (const { section, legacy } of AGENT_CONFIG_SECTIONS) {
      const map = config.data[section]
      if (!isObj(map)) continue
      for (const [id, raw] of Object.entries(map)) {
        if (!isObj(raw)) continue
        definitions.push(
          configAgentDefinition(id, raw, { kind: "config", path: config.path, section, key: id, scope: config.scope }, legacy),
        )
      }
    }
  }

  const configDir = opencodeConfigDir()
  const roots: Array<{ dir: string; scope: ExistingScope; kind: "agents" | "mode" }> = []
  for (const base of systemConfigDirs()) {
    for (const kind of ["agents", "agent", "modes", "mode"] as const) {
      roots.push({ dir: path.join(base, kind), scope: "system", kind: kind === "mode" || kind === "modes" ? "mode" : "agents" })
    }
  }
  for (const kind of ["agents", "agent", "modes", "mode"] as const) {
    roots.push({
      dir: path.join(configDir, kind),
      scope: "global",
      kind: kind === "mode" || kind === "modes" ? "mode" : "agents",
    })
  }
  for (const dir of ancestorDirs(process.cwd()).reverse()) {
    for (const kind of ["agents", "agent", "modes", "mode"] as const) {
      roots.push({
        dir: path.join(dir, ".opencode", kind),
        scope: "project",
        kind: kind === "mode" || kind === "modes" ? "mode" : "agents",
      })
    }
  }
  const seenFiles = new Set<string>()
  for (const root of roots) {
    if (!isDir(root.dir)) continue
    for (const file of collectMarkdownFiles(root.dir)) {
      const resolved = path.resolve(file)
      if (seenFiles.has(resolved)) continue
      seenFiles.add(resolved)
      const rel = path.relative(root.dir, file).split(path.sep).join("/").replace(/\.md$/i, "")
      if (!rel) continue
      const def = markdownAgentDefinition(file, rel, root.scope, root.kind === "mode")
      definitions.push(def)
      warnings.push(...def.warnings)
    }
  }
  return { definitions, warnings }
}

interface AccessContext {
  mcpNames: string[]
  toolActionToName: Map<string, string>
  pluginToolPatterns: Array<{ pattern: string; plugin: string }>
}

function findMcpForAction(action: string, mcpNames: string[]): { name: string; matched: boolean } | undefined {
  for (const name of mcpNames) {
    const normalized = normalizeMcpToolPart(name)
    const prefixes = Array.from(new Set([name, normalized]))
    for (const prefix of prefixes) {
      if (action === prefix) return { name, matched: true }
      if (action.startsWith(`${prefix}_`)) return { name, matched: true }
      if (action.startsWith(`${prefix}*`)) return { name, matched: true }
      if (patternMatches(action, `${prefix}_probe`)) return { name, matched: true }
    }
  }
  return undefined
}

function buildAccess(
  rules: ExistingPermissionRule[],
  legacyTools: Record<string, boolean> | undefined,
  context: AccessContext,
): AgentAccess {
  const access: AgentAccess = {
    skills: [],
    mcp: [],
    customTools: [],
    pluginTools: [],
    builtin: [],
    other: [],
    legacyTools: [],
    denied: [],
  }
  for (const rule of rules) {
    const action = rule.action
    const resource = rule.resource || "*"
    const suffix = resource === "*" ? "" : ` · resource "${resource}"`
    const line = (prefix: string) => `${prefix}${suffix} · ${rule.effect}`
    if (rule.effect === "deny") access.denied.push(`${action}${resource === "*" ? "" : ` "${resource}"`}`)

    if (action === "*") {
      access.other.push(line("all tool actions (*)"))
      continue
    }
    if (action === "skill") {
      access.skills.push(`${resource === "*" ? "all skills" : resource} · ${rule.effect}`)
      continue
    }
    const mcp = findMcpForAction(action, context.mcpNames)
    if (mcp) {
      const extra = action === mcp.name || action === normalizeMcpToolPart(mcp.name) ? "" : ` (${action})`
      access.mcp.push(line(`${mcp.name}${extra}`))
      continue
    }
    if (action.startsWith("orch_tool_")) {
      const toolName = context.toolActionToName.get(action) ?? action.slice("orch_tool_".length)
      access.customTools.push(line(toolName === action ? action : `${toolName} (${action})`))
      continue
    }
    const pluginPattern = context.pluginToolPatterns.find(
      (entry) => entry.pattern === action || (entry.pattern.includes("*") && patternMatches(entry.pattern, action)),
    )
    if (pluginPattern) {
      access.pluginTools.push(line(`${action} · plugin ${pluginPattern.plugin}`))
      continue
    }
    if (BUILTIN_ACTIONS.has(action) || action.startsWith("opencode_") || action.startsWith("automation_") || action.startsWith("experimental_")) {
      access.builtin.push(line(action))
      continue
    }
    access.customTools.push(line(action))
  }
  if (legacyTools) {
    for (const [name, enabled] of Object.entries(legacyTools)) {
      const mapped = LEGACY_ACTION_MAP[name]
      access.legacyTools.push(`${name}${mapped ? ` (${mapped})` : ""} · ${enabled ? "on" : "off"}`)
    }
  }
  return access
}

/* ------------------------------------------------------------------ */
/* Skills                                                             */
/* ------------------------------------------------------------------ */

function countFiles(dir: string, limit = 500): number {
  let count = 0
  const visit = (current: string) => {
    if (count >= limit) return
    for (const entry of listDir(current)) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue
      count += 1
      if (entry.isDirectory()) visit(path.join(current, entry.name))
      if (count >= limit) return
    }
  }
  visit(dir)
  return count
}

interface SkillScanOptions {
  scope: ExistingScope
  rootLabel?: string
  flat: boolean
  configRef?: SkillConfigRef
}

function buildSkill(file: string, dir: string | undefined, opts: SkillScanOptions, managedDirs: Set<string>): ExistingSkill {
  let text = ""
  const warnings: string[] = []
  try {
    text = fs.readFileSync(file, "utf8")
  } catch (error) {
    warnings.push(`Could not read skill file (${error instanceof Error ? error.message : String(error)})`)
  }
  const fm = parseFrontmatter(text)
  const data = fm.data
  const id = dir ? path.basename(dir) : path.basename(file).replace(/\.md$/i, "")
  const name = typeof data.name === "string" && data.name.trim() ? data.name.trim() : id
  const description = typeof data.description === "string" ? data.description.trim() : undefined
  if (!description) warnings.push("No description — the model will not discover this skill.")
  let autoinvoke = true
  if (data["disable-model-invocation"] === true) autoinvoke = false
  if (isObj(data.metadata) && "opencode/autoinvoke" in data.metadata) {
    autoinvoke = data.metadata["opencode/autoinvoke"] !== false
  }
  const managed = dir ? managedDirs.has(path.resolve(dir)) : false
  return {
    key: `skill:${path.resolve(file)}`,
    kind: "skill",
    id,
    name,
    description,
    path: path.resolve(file),
    dir: dir ? path.resolve(dir) : undefined,
    sourceKind: dir ? "dir" : "file",
    scope: opts.scope,
    rootLabel: opts.rootLabel,
    files: dir ? countFiles(dir) : 1,
    autoinvoke,
    managed,
    configRef: opts.configRef,
    warnings,
  }
}

function scanSkillRoot(root: string, opts: SkillScanOptions, managedDirs: Set<string>, out: ExistingSkill[]): void {
  const resolvedRoot = path.resolve(root)
  if (!isDir(resolvedRoot)) return
  const rootSkill = path.join(resolvedRoot, "SKILL.md")
  if (isFile(rootSkill)) {
    out.push(buildSkill(rootSkill, resolvedRoot, { ...opts, flat: false }, managedDirs))
    return
  }
  if (opts.flat) {
    for (const entry of listDir(resolvedRoot).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(resolvedRoot, entry.name)
      const fileLike = entry.isFile() || (entry.isSymbolicLink() && isFile(full))
      if (!fileLike || entry.name.startsWith(".") || !entry.name.toLowerCase().endsWith(".md")) continue
      out.push(buildSkill(full, undefined, { ...opts, flat: true }, managedDirs))
    }
  }
  const visit = (current: string, depth: number) => {
    if (depth > 6) return
    for (const entry of listDir(current).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue
      const full = path.join(current, entry.name)
      const directory = entry.isDirectory() || (entry.isSymbolicLink() && isDir(full))
      if (!directory) continue
      const skillFile = path.join(full, "SKILL.md")
      if (isFile(skillFile)) {
        out.push(buildSkill(skillFile, full, { ...opts, flat: false }, managedDirs))
        continue
      }
      visit(full, depth + 1)
    }
  }
  visit(resolvedRoot, 0)
}

function configSkillEntries(config: LoadedConfig): Array<{ value: string; pointer: Array<string | number> }> {
  const raw = config.data.skills
  const entries: Array<{ value: string; pointer: Array<string | number> }> = []
  if (Array.isArray(raw)) {
    raw.forEach((value, index) => {
      if (typeof value === "string" && value.trim()) entries.push({ value: value.trim(), pointer: ["skills", index] })
    })
  } else if (isObj(raw)) {
    // V1 shape: { paths: [...], urls: [...] }
    if (Array.isArray(raw.paths)) {
      raw.paths.forEach((value, index) => {
        if (typeof value === "string" && value.trim()) entries.push({ value: value.trim(), pointer: ["skills", "paths", index] })
      })
    }
    if (Array.isArray(raw.urls)) {
      raw.urls.forEach((value, index) => {
        if (typeof value === "string" && value.trim()) entries.push({ value: value.trim(), pointer: ["skills", "urls", index] })
      })
    }
  }
  return entries
}

function scanSkills(configs: LoadedConfig[], state: State, managedDirs: Set<string>, warnings: string[]): ExistingSkill[] {
  const configDir = opencodeConfigDir()
  const out: ExistingSkill[] = []
  const seenRoots = new Set<string>()
  const scanRoot = (root: string, opts: SkillScanOptions) => {
    const resolved = path.resolve(root)
    if (!isDir(resolved)) return
    if (seenRoots.has(resolved)) return
    seenRoots.add(resolved)
    scanSkillRoot(resolved, { ...opts, rootLabel: opts.rootLabel ?? prettyPath(resolved) }, managedDirs, out)
  }

  // OpenCode's own global skill folders.
  for (const dir of [path.join(configDir, "skills"), path.join(configDir, "skill")]) {
    scanRoot(dir, { scope: "global", flat: true })
  }
  for (const dir of ancestorDirs(process.cwd()).reverse()) {
    for (const rel of [
      [".opencode", "skills"],
      [".opencode", "skill"],
    ]) {
      scanRoot(path.join(dir, ...rel), { scope: "project", flat: true })
    }
  }
  for (const config of configs) {
    for (const entry of configSkillEntries(config)) {
      if (/^https?:\/\//i.test(entry.value)) {
        let label = entry.value
        try {
          const url = new URL(entry.value)
          label = url.host + (url.pathname === "/" ? "" : url.pathname)
        } catch {
          // keep raw value
        }
        out.push({
          key: `skill:url:${path.resolve(config.path)}:${entry.pointer.join(".")}:${entry.value}`,
          kind: "skill",
          id: `catalog:${label}`,
          name: `Skill catalog · ${label}`,
          description: "Remote HTTP skill catalog configured in OpenCode (index.json). Skills from it are cached by OpenCode.",
          path: entry.value,
          sourceKind: "catalog-url",
          scope: "config",
          rootLabel: prettyPath(config.path),
          files: 0,
          autoinvoke: true,
          managed: false,
          configRef: { path: config.path, pointer: entry.pointer },
          warnings: [],
        })
        continue
      }
      const resolved = resolveFrom(process.cwd(), entry.value)
      if (isOtherAgentPath(resolved)) continue
      if (!isDir(resolved)) {
        warnings.push(`${prettyPath(config.path)}: skills entry "${entry.value}" is not a readable directory`)
        continue
      }
      scanRoot(resolved, { scope: "config", flat: true, rootLabel: prettyPath(config.path) })
    }
  }
  out.sort((a, b) => a.id.localeCompare(b.id) || a.path.localeCompare(b.path))
  return out
}

/* ------------------------------------------------------------------ */
/* MCP servers                                                        */
/* ------------------------------------------------------------------ */

interface McpDefinition {
  name: string
  transport: "remote" | "local" | "unknown"
  url?: string
  command?: string[]
  headers: string[]
  disabled: boolean
  source: McpSource
}

function mcpDefinition(name: string, raw: Record<string, unknown>, source: McpSource): McpDefinition {
  const type = raw.type
  let transport: "remote" | "local" | "unknown" = "unknown"
  if (type === "remote" || type === "http" || type === "sse") transport = "remote"
  else if (type === "local" || type === "stdio") transport = "local"
  else if (typeof raw.url === "string") transport = "remote"
  else if (raw.command !== undefined) transport = "local"
  const url = typeof raw.url === "string" ? raw.url : undefined
  let command: string[] | undefined
  if (Array.isArray(raw.command)) command = raw.command.filter((part): part is string => typeof part === "string")
  else if (typeof raw.command === "string") command = [raw.command]
  const headers = isObj(raw.headers) ? Object.keys(raw.headers) : []
  const disabled = raw.disabled === true || raw.enabled === false || raw.enable === false
  return { name, transport, url, command, headers, disabled, source }
}

function scanMcp(configs: LoadedConfig[]): ExistingMcp[] {
  const byName = new Map<string, ExistingMcp>()
  const add = (def: McpDefinition) => {
    const existing = byName.get(def.name)
    if (!existing) {
      byName.set(def.name, {
        key: `mcp:${def.name}`,
        kind: "mcp",
        name: def.name,
        transport: def.transport,
        url: def.url,
        command: def.command,
        headers: def.headers,
        disabled: def.disabled,
        scope: def.source.scope,
        sources: [def.source],
        managed: false,
      })
      return
    }
    existing.sources.push(def.source)
    existing.transport = def.transport
    existing.url = def.url
    existing.command = def.command
    existing.headers = def.headers
    existing.disabled = def.disabled
    existing.scope = nearestScope([existing.scope, def.source.scope])
  }
  for (const config of configs) {
    const mcp = config.data.mcp
    if (!isObj(mcp)) continue
    if (isObj(mcp.servers)) {
      for (const [name, raw] of Object.entries(mcp.servers)) {
        if (!isObj(raw)) continue
        add(
          mcpDefinition(name, raw, {
            path: config.path,
            section: "mcp.servers",
            key: name,
            scope: config.scope,
            shape: "v2",
          }),
        )
      }
    }
    for (const [name, raw] of Object.entries(mcp)) {
      if (name === "servers" || name === "timeout") continue
      if (!isObj(raw)) continue
      const looksLikeServer =
        raw.type === "remote" || raw.type === "local" || typeof raw.url === "string" || raw.command !== undefined || raw.enabled !== undefined
      if (!looksLikeServer) continue
      add(
        mcpDefinition(name, raw, {
          path: config.path,
          section: "mcp",
          key: name,
          scope: config.scope,
          shape: "v1",
        }),
      )
    }
  }
  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name))
}

/* ------------------------------------------------------------------ */
/* Plugins                                                            */
/* ------------------------------------------------------------------ */

interface PluginDefinition {
  spec: string
  resolvedPath?: string
  local: boolean
  source: PluginSource
}

function isLocalSpec(spec: string): boolean {
  return spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(spec)
}

function pluginSpecFromEntry(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry.trim() || undefined
  if (Array.isArray(entry)) {
    return typeof entry[0] === "string" && entry[0].trim() ? entry[0].trim() : undefined
  }
  if (isObj(entry)) {
    if (typeof entry.package === "string" && entry.package.trim()) return entry.package.trim()
    if (typeof entry.spec === "string" && entry.spec.trim()) return entry.spec.trim()
  }
  return undefined
}

function pluginDisplayName(spec: string, resolvedPath?: string): string {
  if (resolvedPath) {
    try {
      const pkgFile = path.join(resolvedPath, "package.json")
      if (isFile(pkgFile)) {
        const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8")) as { name?: unknown }
        if (typeof pkg.name === "string" && pkg.name.trim()) return pkg.name.trim()
      }
    } catch {
      // fall through to basename
    }
    return path.basename(resolvedPath).replace(/\.(js|ts|mjs|cjs)$/i, "")
  }
  return spec
}

const SELF_PACKAGE_NAMES = new Set(["opencode-orchestrator", "opencode-orchestrator-tui"])

function isSelfPlugin(spec: string, resolvedPath?: string): boolean {
  const normalized = spec.trim().replace(/^npm:/, "")
  const bare = normalized.startsWith("@") ? normalized : normalized.split("@")[0]
  if (SELF_PACKAGE_NAMES.has(bare)) return true
  if (resolvedPath && SELF_PACKAGE_NAMES.has(path.basename(resolvedPath))) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(resolvedPath, "package.json"), "utf8")) as { name?: unknown }
      if (typeof pkg.name === "string" && SELF_PACKAGE_NAMES.has(pkg.name)) return true
    } catch {
      // ignore
    }
  }
  return false
}

function collectAutoPlugins(): PluginDefinition[] {
  const configDir = opencodeConfigDir()
  const dirs: Array<{ dir: string; scope: ExistingScope }> = [
    { dir: path.join(configDir, "plugins"), scope: "global" },
    { dir: path.join(configDir, "plugin"), scope: "global" },
  ]
  for (const dir of ancestorDirs(process.cwd()).reverse()) {
    dirs.push({ dir: path.join(dir, ".opencode", "plugins"), scope: "project" })
    dirs.push({ dir: path.join(dir, ".opencode", "plugin"), scope: "project" })
  }
  const out: PluginDefinition[] = []
  const seen = new Set<string>()
  for (const { dir, scope } of dirs) {
    if (!isDir(dir)) continue
    for (const entry of listDir(dir).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue
      const full = path.join(dir, entry.name)
      if (entry.isFile()) {
        if (!/\.(js|ts|mjs|cjs)$/i.test(entry.name) || /\.d\.ts$/i.test(entry.name)) continue
      } else if (entry.isDirectory()) {
        const looksLikePackage = ["package.json", "index.ts", "index.js", "index.mjs", "index.cjs"].some((name) =>
          isFile(path.join(full, name)),
        )
        if (!looksLikePackage && !isFile(path.join(full, "src", "index.ts"))) continue
      } else {
        continue
      }
      const resolved = path.resolve(full)
      if (seen.has(resolved)) continue
      seen.add(resolved)
      out.push({ spec: prettyPath(resolved), resolvedPath: resolved, local: true, source: { type: "auto", path: resolved, scope } })
    }
  }
  return out
}

function scanPlugins(configs: LoadedConfig[], warnings: string[]): ExistingPlugin[] {
  const definitions: PluginDefinition[] = []
  const configDir = opencodeConfigDir()

  for (const config of configs) {
    const base = path.dirname(config.path)
    for (const arrayKey of ["plugins", "plugin"] as const) {
      const list = config.data[arrayKey]
      if (!Array.isArray(list)) continue
      list.forEach((entry, index) => {
        const spec = pluginSpecFromEntry(entry)
        if (!spec) return
        const local = isLocalSpec(spec)
        const resolvedPath = local ? resolveFrom(base, spec) : undefined
        definitions.push({
          spec,
          resolvedPath,
          local,
          source: { type: "config", path: config.path, arrayKey, index, scope: config.scope },
        })
      })
    }
  }

  // TUI plugin lists live in cli.json (`plugins`) and legacy tui.json(c) (`plugin`).
  const tuiFiles: Array<{ file: string; key: "plugins" | "plugin" }> = [
    { file: path.join(configDir, "cli.json"), key: "plugins" },
    { file: path.join(configDir, "tui.json"), key: "plugin" },
    { file: path.join(configDir, "tui.jsonc"), key: "plugin" },
  ]
  for (const { file, key } of tuiFiles) {
    if (!isFile(file)) continue
    try {
      const parsed = parseJsonc(fs.readFileSync(file, "utf8"))
      if (!isObj(parsed) || !Array.isArray(parsed[key])) continue
      parsed[key].forEach((entry: unknown, index: number) => {
        const spec = pluginSpecFromEntry(entry)
        if (!spec) return
        const local = isLocalSpec(spec)
        const resolvedPath = local ? resolveFrom(configDir, spec) : undefined
        definitions.push({
          spec,
          resolvedPath,
          local,
          source: { type: "config", path: file, arrayKey: key, index, scope: "tui" },
        })
      })
    } catch (error) {
      warnings.push(`${prettyPath(file)}: invalid JSON (${error instanceof Error ? error.message : String(error)})`)
    }
  }

  definitions.push(...collectAutoPlugins())

  const byIdentity = new Map<string, ExistingPlugin>()
  for (const def of definitions) {
    const identity = def.local && def.resolvedPath ? `local:${path.resolve(def.resolvedPath)}` : `spec:${def.spec}`
    const existing = byIdentity.get(identity)
    if (existing) {
      existing.sources.push(def.source)
      existing.scope = nearestScope([existing.scope, def.source.scope])
      if (!existing.resolvedPath && def.resolvedPath) existing.resolvedPath = def.resolvedPath
      continue
    }
    const name = pluginDisplayName(def.spec, def.resolvedPath)
    byIdentity.set(identity, {
      key: `plugin:${identity}`,
      kind: "plugin",
      spec: def.spec,
      name,
      resolvedPath: def.resolvedPath,
      local: def.local,
      isSelf: isSelfPlugin(def.spec, def.resolvedPath),
      scope: def.source.scope,
      sources: [def.source],
      managed: false,
    })
  }
  return Array.from(byIdentity.values()).sort((a, b) => a.name.localeCompare(b.name))
}

/* ------------------------------------------------------------------ */
/* Tools                                                              */
/* ------------------------------------------------------------------ */

function scanTools(configs: LoadedConfig[]): ExistingTool[] {
  const byName = new Map<string, ExistingTool>()
  for (const config of configs) {
    const tools = config.data.tools
    if (!isObj(tools)) continue
    for (const [name, raw] of Object.entries(tools)) {
      if (typeof raw !== "boolean") continue
      const source: ToolConfigSource = { type: "config", path: config.path, key: name, scope: config.scope }
      const existing = byName.get(name)
      if (existing) {
        existing.sources.push(source)
        existing.enabled = raw
        existing.scope = nearestScope([existing.scope, source.scope])
      } else {
        byName.set(name, {
          key: `tool:config:${name}`,
          kind: "tool",
          name,
          enabled: raw,
          origin: "config",
          scope: config.scope,
          sources: [source],
          managed: false,
        })
      }
    }
  }

  const configDir = opencodeConfigDir()
  const roots: Array<{ dir: string; scope: ExistingScope }> = [
    { dir: path.join(configDir, "tool"), scope: "global" },
    { dir: path.join(configDir, "tools"), scope: "global" },
  ]
  for (const dir of ancestorDirs(process.cwd()).reverse()) {
    roots.push({ dir: path.join(dir, ".opencode", "tool"), scope: "project" })
    roots.push({ dir: path.join(dir, ".opencode", "tools"), scope: "project" })
  }
  const seen = new Set<string>()
  const visit = (root: string, scope: ExistingScope, current: string, depth: number) => {
    if (depth > 4) return
    for (const entry of listDir(current).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        visit(root, scope, full, depth + 1)
        continue
      }
      if (!entry.isFile() || !/\.(ts|js|mjs|cjs)$/i.test(entry.name) || /\.d\.ts$/i.test(entry.name)) continue
      const resolved = path.resolve(full)
      if (seen.has(resolved)) continue
      seen.add(resolved)
      const rel = path.relative(root, full).split(path.sep).join("/").replace(/\.(ts|js|mjs|cjs)$/i, "")
      const name = rel.replace(/\//g, "_")
      const key = `tool:file:${resolved}`
      byName.set(key, {
        key,
        kind: "tool",
        name,
        enabled: true,
        origin: "file",
        path: resolved,
        scope,
        sources: [{ type: "file", path: resolved, scope }],
        managed: false,
      })
    }
  }
  for (const { dir, scope } of roots) {
    if (!isDir(dir)) continue
    visit(dir, scope, dir, 0)
  }
  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
}

/* ------------------------------------------------------------------ */
/* Scan                                                               */
/* ------------------------------------------------------------------ */

export function emptyExistingScan(): ExistingScanResult {
  return { items: [], warnings: [], scannedAt: new Date(0).toISOString(), cwd: process.cwd(), configDir: opencodeConfigDir() }
}

export function scanExisting(fullState?: State): ExistingScanResult {
  // A linked item is still not managed by Orchestrator.
  const state = fullState && withoutLinks(fullState)
  const warnings: string[] = []
  const configs = loadConfigs(warnings)
  const { definitions, warnings: agentWarnings } = scanAgentDefinitions(configs)
  warnings.push(...agentWarnings)

  // Skills managed by Orchestrator in the native skills folder.
  const configDir = opencodeConfigDir()
  const managedDirs = new Set<string>()
  if (state) {
    for (const resource of Object.values(state.resources)) {
      if (resource.kind === "skill" && resource.skillId) {
        managedDirs.add(path.resolve(configDir, "skills", resource.skillId))
      }
    }
  }

  const skills = scanSkills(configs, state ?? { version: 1, agents: {}, resources: {}, libraries: {} }, managedDirs, warnings)
  const mcp = scanMcp(configs)
  const plugins = scanPlugins(configs, warnings)
  const tools = scanTools(configs)

  // Group agent definitions by id (config + markdown files merge into one agent).
  const agentMap = new Map<string, ExistingAgent & { globalRules: ExistingPermissionRule[] }>()
  for (const def of definitions) {
    let agent = agentMap.get(def.id)
    if (!agent) {
      agent = {
        key: `agent:${def.id}`,
        kind: "agent",
        id: def.id,
        name: def.name ?? def.id,
        description: def.description,
        mode: def.mode ?? "primary",
        model: def.model,
        system: def.system ?? "",
        hidden: def.hidden === true,
        disabled: def.disabled === true,
        color: def.color,
        steps: def.steps,
        scope: def.source.scope,
        format: def.format,
        sources: [],
        ownRules: [],
        globalRules: [],
        legacyTools: undefined,
        access: {
          skills: [],
          mcp: [],
          customTools: [],
          pluginTools: [],
          builtin: [],
          other: [],
          legacyTools: [],
          denied: [],
        },
        managed: Boolean(state?.agents[def.id]),
        warnings: [],
      }
      agentMap.set(def.id, agent)
    }
    agent.sources.push(def.source)
    agent.ownRules.push(...def.rules)
    if (def.legacyTools) agent.legacyTools = { ...(agent.legacyTools ?? {}), ...def.legacyTools }
    if (def.name) agent.name = def.name
    if (def.description !== undefined) agent.description = def.description
    if (def.mode) agent.mode = def.mode
    if (def.model) agent.model = def.model
    if (def.system) agent.system = def.system
    if (def.hidden !== undefined) agent.hidden = def.hidden
    if (def.disabled !== undefined) agent.disabled = def.disabled
    if (def.color !== undefined) agent.color = def.color
    if (def.steps !== undefined) agent.steps = def.steps
    agent.format = def.format
    agent.scope = nearestScope([agent.scope, def.source.scope])
    agent.warnings.push(...def.warnings)
  }

  // Top-level / global permission rules from all config files (apply before agent rules).
  for (const config of configs) {
    const rules = [
      ...asPermissionRules(config.data.permissions),
      ...asPermissionRules(config.data.permission),
      ...legacyToolsToRules(asLegacyTools(config.data.tools)),
    ]
    for (const agent of agentMap.values()) agent.globalRules.push(...rules)
  }

  // Access context from discovered MCP servers, Orchestrator state and plugins.
  const mcpNames = new Set<string>(mcp.map((server) => server.name))
  const toolActionToName = new Map<string, string>()
  const pluginToolPatterns: Array<{ pattern: string; plugin: string }> = []
  if (state) {
    for (const resource of Object.values(state.resources)) {
      if (resource.kind === "mcp") mcpNames.add(resource.name)
      if (resource.kind === "tool" && resource.manifest) {
        toolActionToName.set(`orch_tool_${normalizeMcpToolPart(resource.manifest.name)}`, resource.manifest.name)
      }
      if (resource.kind === "plugin") {
        for (const toolName of resource.toolNames ?? []) {
          if (toolName.trim()) pluginToolPatterns.push({ pattern: toolName.trim(), plugin: resource.name })
        }
      }
    }
  }
  const accessContext: AccessContext = { mcpNames: Array.from(mcpNames), toolActionToName, pluginToolPatterns }

  // Mark managed resources and resolve attached tools for each agent.
  for (const skill of skills) {
    if (state && skill.dir) {
      skill.managed = Object.values(state.resources).some(
        (resource) => resource.kind === "skill" && resource.skillId === skill.id && path.resolve(skill.dir!) === path.resolve(configDir, "skills", resource.skillId),
      )
    }
  }
  for (const server of mcp) {
    server.managed = Boolean(state && Object.values(state.resources).some((r) => r.kind === "mcp" && r.name === server.name))
  }
  for (const plugin of plugins) {
    plugin.managed = Boolean(
      state &&
        Object.values(state.resources).some(
          (r) =>
            r.kind === "plugin" &&
            (r.spec === plugin.spec ||
              (plugin.resolvedPath && r.spec && isLocalSpec(r.spec) && resolveFrom(configDir, r.spec) === plugin.resolvedPath)),
        ),
    )
  }
  for (const tool of tools) {
    tool.managed = Boolean(
      state &&
        Object.values(state.resources).some(
          (r) => r.kind === "tool" && r.manifest && r.manifest.name === tool.name,
        ),
    )
  }

  const agents: ExistingAgent[] = Array.from(agentMap.values()).map((agent) => {
    const effective = [...agent.globalRules, ...agent.ownRules]
    return {
      ...agent,
      access: buildAccess(effective, agent.legacyTools, accessContext),
    }
  })
  agents.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

  return {
    items: [...agents, ...skills, ...mcp, ...plugins, ...tools],
    warnings,
    scannedAt: new Date().toISOString(),
    cwd: process.cwd(),
    configDir,
  }
}

/* ------------------------------------------------------------------ */
/* Display helpers                                                    */
/* ------------------------------------------------------------------ */

export function existingKindLabel(item: ExistingItem): string {
  switch (item.kind) {
    case "agent":
      return "Agent"
    case "skill":
      return "Skill"
    case "mcp":
      return "MCP server"
    case "plugin":
      return "Plugin"
    case "tool":
      return "Tool"
  }
}

export function existingDisplayName(item: ExistingItem): string {
  switch (item.kind) {
    case "agent":
      return item.name
    case "skill":
      return item.sourceKind === "catalog-url" ? item.name : item.id
    case "mcp":
      return item.name
    case "plugin":
      return item.name
    case "tool":
      return item.name
  }
}

export function existingAttachedCount(agent: ExistingAgent): number {
  return (
    agent.access.skills.length +
    agent.access.mcp.length +
    agent.access.customTools.length +
    agent.access.pluginTools.length
  )
}

export function existingSummary(item: ExistingItem): string {
  switch (item.kind) {
    case "agent": {
      const attached = existingAttachedCount(item)
      return `${item.mode} · ${attached} attached · ${item.sources.length} source${item.sources.length === 1 ? "" : "s"} · ${item.scope}`
    }
    case "skill":
      return item.sourceKind === "catalog-url"
        ? `catalog URL · ${item.scope}`
        : `${item.sourceKind === "dir" ? `${item.files} file${item.files === 1 ? "" : "s"}` : "single file"} · ${item.scope}${item.managed ? " · managed" : ""}`
    case "mcp":
      return `${item.transport}${item.disabled ? " · disabled" : ""} · ${item.sources.length} source${item.sources.length === 1 ? "" : "s"} · ${item.scope}`
    case "plugin":
      return `${item.local ? "local" : "package"}${item.isSelf ? " · orchestrator" : ""}${item.managed ? " · managed" : ""} · ${item.scope}`
    case "tool":
      return item.origin === "config"
        ? `config · ${item.enabled ? "enabled" : "disabled"} · ${item.scope}`
        : `custom tool file · ${item.scope}`
  }
}

export function existingAgentsUsing(item: ExistingItem, agents: ExistingAgent[]): string[] {
  const matches = (agent: ExistingAgent): boolean => {
    const rules = [...agent.globalRules, ...agent.ownRules].filter((rule) => rule.effect !== "deny")
    if (item.kind === "agent") return false
    if (item.kind === "skill") {
      return (rules.some((rule) => rule.action === "skill" && patternMatches(rule.resource, item.id)) ||
        Object.entries(agent.legacyTools ?? {}).some(([key, on]) => on && patternMatches(key, `skill:${item.id}`)))
    }
    if (item.kind === "mcp") {
      const normalized = normalizeMcpToolPart(item.name)
      return rules.some((rule) => {
        if (rule.action === "skill") return false
        return (
          rule.action === item.name ||
          rule.action === normalized ||
          rule.action.startsWith(`${item.name}_`) ||
          rule.action.startsWith(`${normalized}_`) ||
          rule.action.startsWith(`${item.name}*`) ||
          patternMatches(rule.action, `${normalized}_probe`)
        )
      })
    }
    if (item.kind === "tool") {
      const action = `orch_tool_${normalizeMcpToolPart(item.name)}`
      return rules.some(
        (rule) =>
          rule.action === action ||
          rule.action === item.name ||
          patternMatches(rule.action, item.name) ||
          (item.origin === "config" && rule.action === LEGACY_ACTION_MAP[item.name]),
      )
    }
    if (item.kind === "plugin") {
      return rules.some((rule) => rule.action.includes(item.name) || (item.spec !== "" && rule.action.includes(item.spec)))
    }
    return false
  }
  return agents.filter(matches).map((agent) => agent.name)
}

/* ------------------------------------------------------------------ */
/* Removal                                                            */
/* ------------------------------------------------------------------ */

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-")
}

interface EditResult {
  changed: boolean
  backup?: string
}

/** Rewrites a config file after `mutate` returns true. Keeps a `.bak` backup. */
function editConfigFile(filePath: string, mutate: (data: Record<string, unknown>) => boolean): EditResult {
  let raw: string
  try {
    raw = fs.readFileSync(filePath, "utf8")
  } catch (error) {
    throw new Error(`Could not read ${prettyPath(filePath)}: ${error instanceof Error ? error.message : String(error)}`)
  }
  let data: unknown
  try {
    data = parseJsonc(raw)
  } catch (error) {
    throw new Error(`${prettyPath(filePath)} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isObj(data)) throw new Error(`${prettyPath(filePath)} must contain a JSON object`)
  if (!mutate(data)) return { changed: false }

  let backup = `${filePath}.bak.${timestamp()}`
  let counter = 2
  while (fs.existsSync(backup)) {
    backup = `${filePath}.bak.${timestamp()}-${counter}`
    counter += 1
  }
  fs.copyFileSync(filePath, backup)

  const crlf = raw.includes("\r\n")
  const indentMatch = raw.match(/\r?\n([ \t]+)"/)
  const indent = indentMatch ? indentMatch[1].replace(/\t/g, "  ") : "  "
  let output = JSON.stringify(data, null, indent)
  if (crlf) output = output.replace(/\n/g, "\r\n")
  if (/\r?\n$/.test(raw) || !raw.endsWith("\n")) output += crlf ? "\r\n" : "\n"
  const mode = fs.statSync(filePath).mode
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, output, { mode })
  try {
    fs.renameSync(tmp, filePath)
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
  }
  return { changed: true, backup }
}

function isEmptyContainer(value: unknown): boolean {
  return (Array.isArray(value) && value.length === 0) || (isObj(value) && Object.keys(value).length === 0)
}

/** Removes the value at a JSON pointer-like path and prunes containers it emptied. */
function removeAtPointer(root: Record<string, unknown>, pointer: Array<string | number>): boolean {
  if (pointer.length === 0) return false
  let parent: unknown = root
  for (let i = 0; i < pointer.length - 1; i += 1) {
    if (!isObj(parent) && !Array.isArray(parent)) return false
    parent = (parent as Record<string | number, unknown>)[pointer[i]]
  }
  if (!isObj(parent) && !Array.isArray(parent)) return false
  const last = pointer[pointer.length - 1]
  if (Array.isArray(parent) && typeof last === "number") {
    if (last < 0 || last >= parent.length) return false
    parent.splice(last, 1)
  } else if (isObj(parent) && typeof last === "string") {
    if (!(last in parent)) return false
    delete parent[last]
  } else {
    return false
  }
  // Prune emptied containers from deepest to shallowest.
  let container: Record<string, unknown> = root
  for (let i = 0; i < pointer.length - 1; i += 1) {
    const next = container[pointer[i]]
    if (isEmptyContainer(next)) {
      delete container[pointer[i]]
      break
    }
    if (!isObj(next)) break
    container = next
  }
  if (pointer.length === 1 && isEmptyContainer(root[pointer[0]])) delete root[pointer[0]]
  return true
}

function removeArrayIndexes(data: Record<string, unknown>, arrayKey: string, indexes: number[]): boolean {
  const list = data[arrayKey]
  if (!Array.isArray(list)) return false
  let changed = false
  for (const index of [...indexes].sort((a, b) => b - a)) {
    if (index >= 0 && index < list.length) {
      list.splice(index, 1)
      changed = true
    }
  }
  if (changed && list.length === 0) delete data[arrayKey]
  return changed
}

function matchManagedSkillResources(state: State, skill: ExistingSkill): string[] {
  return Object.values(state.resources)
    .filter((resource) => resource.kind === "skill" && (resource.skillId === skill.id || resource.id === `skill:${skill.id}`))
    .map((resource) => resource.id)
}

function matchManagedMcpResources(state: State, server: ExistingMcp): string[] {
  return Object.values(state.resources)
    .filter((resource) => resource.kind === "mcp" && resource.name === server.name)
    .map((resource) => resource.id)
}

function matchManagedPluginResources(state: State, plugin: ExistingPlugin): string[] {
  return Object.values(state.resources)
    .filter((resource) => {
      if (resource.kind !== "plugin") return false
      if (resource.spec === plugin.spec) return true
      if (!resource.spec || !plugin.resolvedPath) return false
      return isLocalSpec(resource.spec) && resolveFrom(opencodeConfigDir(), resource.spec) === plugin.resolvedPath
    })
    .map((resource) => resource.id)
}

function matchManagedToolResources(state: State, tool: ExistingTool): string[] {
  return Object.values(state.resources)
    .filter((resource) => resource.kind === "tool" && resource.manifest?.name === tool.name)
    .map((resource) => resource.id)
}

/** Human readable list of what deleting an item changes. */
export function describeRemoval(item: ExistingItem, state?: State): string[] {
  const lines: string[] = []
  let editsConfig = false
  const owner = state

  switch (item.kind) {
    case "agent": {
      for (const source of item.sources) {
        if (source.kind === "file") lines.push(`Delete agent file ${prettyPath(source.path)}`)
        else {
          editsConfig = true
          lines.push(`Remove "${source.key}" from "${source.section}" in ${prettyPath(source.path)}`)
        }
      }
      if (owner?.agents[item.id]) lines.push(`Also remove the Orchestrator-managed agent "${item.id}" (state.json).`)
      break
    }
    case "skill": {
      if (item.sourceKind === "dir" && item.dir) {
        lines.push(`Delete skill folder ${prettyPath(item.dir)}/`)
      } else if (item.sourceKind === "file") {
        lines.push(`Delete skill file ${prettyPath(item.path)}`)
      } else if (item.configRef) {
        editsConfig = true
        lines.push(`Remove catalog URL ${item.path} from ${prettyPath(item.configRef.path)}`)
        lines.push("Skills already cached by OpenCode from this catalog are not removed automatically.")
      }
      if (item.managed && owner) {
        const ids = matchManagedSkillResources(owner, item)
        if (ids.length) lines.push(`Also remove the Orchestrator block(s): ${ids.join(", ")}.`)
      }
      break
    }
    case "mcp": {
      for (const source of item.sources) {
        editsConfig = true
        lines.push(`Remove MCP server "${source.key}" from ${source.section} in ${prettyPath(source.path)}`)
      }
      if (item.managed && owner) {
        const ids = matchManagedMcpResources(owner, item)
        if (ids.length) lines.push(`Also remove the Orchestrator block(s): ${ids.join(", ")}.`)
      }
      break
    }
    case "plugin": {
      if (item.isSelf) lines.push("This is the Orchestrator plugin itself. Use ./uninstall.sh to remove it.")
      for (const source of item.sources) {
        if (source.type === "config") {
          editsConfig = true
          lines.push(`Remove plugin "${item.spec}" from "${source.arrayKey}" in ${prettyPath(source.path)}`)
        } else {
          lines.push(`Delete local plugin ${prettyPath(source.path)}`)
        }
      }
      if (item.managed && owner) {
        const ids = matchManagedPluginResources(owner, item)
        if (ids.length) lines.push(`Also remove the Orchestrator block(s): ${ids.join(", ")}.`)
      }
      break
    }
    case "tool": {
      for (const source of item.sources) {
        if (source.type === "config") {
          editsConfig = true
          lines.push(`Remove tool setting "${source.key}" from "tools" in ${prettyPath(source.path)}`)
        } else {
          lines.push(`Delete custom tool file ${prettyPath(source.path)}`)
        }
      }
      if (item.managed && owner) {
        const ids = matchManagedToolResources(owner, item)
        if (ids.length) lines.push(`Also remove the Orchestrator block(s): ${ids.join(", ")}.`)
      }
      break
    }
  }
  if (editsConfig) {
    lines.push("", "Edited config files are rewritten as plain JSON (comments are dropped); a .bak backup is written next to each.")
  }
  lines.push("OpenCode reloads agents, skills, MCP servers and plugins after the change.")
  return lines
}

/** Deletes an existing item from the system (files, config entries and Orchestrator state). */
export function removeExisting(item: ExistingItem, state: State): ExistingRemovalResult {
  const draft = cloneState(state)
  let stateChanged = false
  const removedPaths: string[] = []
  const editedConfigs: string[] = []
  const backups: string[] = []
  const warnings: string[] = []

  const applyEdit = (filePath: string, mutate: (data: Record<string, unknown>) => boolean) => {
    const result = editConfigFile(filePath, mutate)
    if (result.changed) {
      editedConfigs.push(filePath)
      if (result.backup) backups.push(result.backup)
    }
  }
  const removeFile = (filePath: string) => {
    try {
      fs.unlinkSync(filePath)
      removedPaths.push(filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error
      warnings.push(`${prettyPath(filePath)} was already missing`)
    }
  }
  const removeTree = (target: string) => {
    if (!fs.existsSync(target)) {
      warnings.push(`${prettyPath(target)} was already missing`)
      return
    }
    fs.rmSync(target, { recursive: true, force: true })
    removedPaths.push(target)
  }
  const dropStateResources = (ids: string[]) => {
    for (const id of ids) {
      if (draft.resources[id]) {
        removeResource(draft, id)
        stateChanged = true
      }
    }
  }

  switch (item.kind) {
    case "agent": {
      for (const source of item.sources) {
        if (source.kind === "file") {
          removeFile(source.path)
        } else {
          applyEdit(source.path, (data) => {
            const container = data[source.section]
            if (!isObj(container) || !(source.key in container)) return false
            delete container[source.key]
            if (Object.keys(container).length === 0) delete data[source.section]
            return true
          })
        }
      }
      if (draft.agents[item.id]) {
        delete draft.agents[item.id]
        stateChanged = true
      }
      break
    }
    case "skill": {
      if (item.sourceKind === "dir" && item.dir) removeTree(item.dir)
      else if (item.sourceKind === "file") removeFile(item.path)
      else if (item.sourceKind === "catalog-url" && item.configRef) {
        const ref = item.configRef
        applyEdit(ref.path, (data) => removeAtPointer(data, ref.pointer))
      }
      if (item.managed) dropStateResources(matchManagedSkillResources(draft, item))
      break
    }
    case "mcp": {
      for (const source of item.sources) {
        applyEdit(source.path, (data) => {
          const mcp = data.mcp
          if (!isObj(mcp)) return false
          if (source.section === "mcp.servers") {
            const servers = mcp.servers
            if (!isObj(servers) || !(source.key in servers)) return false
            delete servers[source.key]
            if (Object.keys(servers).length === 0) delete mcp.servers
            if (Object.keys(mcp).length === 0) delete data.mcp
            return true
          }
          if (!(source.key in mcp)) return false
          delete mcp[source.key]
          if (Object.keys(mcp).length === 0) delete data.mcp
          return true
        })
      }
      if (item.managed) dropStateResources(matchManagedMcpResources(draft, item))
      break
    }
    case "plugin": {
      if (item.isSelf) throw new Error("Refusing to delete the Orchestrator plugin itself.")
      const configSources = item.sources.filter((source): source is PluginConfigSource => source.type === "config")
      const byFile = new Map<string, { arrayKey: "plugins" | "plugin"; indexes: number[] }>()
      for (const source of configSources) {
        const entry = byFile.get(source.path) ?? { arrayKey: source.arrayKey, indexes: [] }
        entry.indexes.push(source.index)
        byFile.set(source.path, entry)
      }
      for (const [filePath, entry] of byFile) {
        applyEdit(filePath, (data) => removeArrayIndexes(data, entry.arrayKey, entry.indexes))
      }
      for (const source of item.sources) {
        if (source.type === "auto") removeTree(source.path)
      }
      if (item.managed) dropStateResources(matchManagedPluginResources(draft, item))
      break
    }
    case "tool": {
      const configSources = item.sources.filter((source): source is ToolConfigSource => source.type === "config")
      const byFile = new Map<string, string[]>()
      for (const source of configSources) {
        const keys = byFile.get(source.path) ?? []
        keys.push(source.key)
        byFile.set(source.path, keys)
      }
      for (const [filePath, keys] of byFile) {
        applyEdit(filePath, (data) => {
          const tools = data.tools
          if (!isObj(tools)) return false
          let changed = false
          for (const key of keys) {
            if (key in tools) {
              delete tools[key]
              changed = true
            }
          }
          if (changed && Object.keys(tools).length === 0) delete data.tools
          return changed
        })
      }
      for (const source of item.sources) {
        if (source.type === "file") removeFile(source.path)
      }
      if (item.managed) dropStateResources(matchManagedToolResources(draft, item))
      break
    }
  }

  const target = linkTargetOf(item)
  if (target) dropStateResources([linkId(target.kind, target.name)])

  return { nextState: draft, stateChanged, removedPaths, editedConfigs, backups, warnings }
}
