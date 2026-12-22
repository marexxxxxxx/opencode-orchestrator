import fs from "node:fs"
import path from "node:path"
import {
  nowIso,
  normalizeState,
  skillsDir,
  slugify,
  toolPermissionAction,
  type Resource,
  type SkillSource,
  type State,
  type ToolManifest,
} from "./state.ts"

export const BUNDLE_FORMAT = "opencode-orchestrator/bundle"
export const BUNDLE_VERSION = 1

export class InstallError extends Error {}

const MAX_DOWNLOAD_BYTES = 4 * 1024 * 1024
const MAX_SUPPORT_FILES = 40

export interface FetchResult {
  status: number
  ok: boolean
  text: string
  contentType: string
  finalUrl: string
  headers: Headers
}

export async function fetchURL(url: string, timeoutMs = 20_000): Promise<FetchResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "*/*", "user-agent": "opencode-orchestrator" },
      redirect: "follow",
    })
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new InstallError(`Response is larger than ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)} MB: ${url}`)
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer)
    return {
      status: response.status,
      ok: response.ok,
      text,
      contentType: response.headers.get("content-type") ?? "",
      finalUrl: response.url || url,
      headers: response.headers,
    }
  } catch (error) {
    if (error instanceof InstallError) throw error
    const message = error instanceof Error ? error.message : String(error)
    if (controller.signal.aborted) throw new InstallError(`Request timed out after ${timeoutMs / 1000}s: ${url}`)
    throw new InstallError(`Could not fetch ${url}: ${message}`)
  } finally {
    clearTimeout(timer)
  }
}

export function normalizeHttpUrl(input: string): string | undefined {
  const value = input.trim()
  if (!value) return undefined
  if (/^https?:\/\//i.test(value)) return value
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return undefined
  // Bare hosts such as mcp.context7.com/mcp.
  if (!/\s/.test(value) && value.includes(".") && !value.startsWith("/") && !value.startsWith(".") && !value.startsWith("~")) {
    return `https://${value}`
  }
  return undefined
}

/** Converts a github.com blob URL into its raw.githubusercontent.com equivalent. */
export function rawGithubUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.hostname === "github.com" || parsed.hostname === "www.github.com") {
      const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/)
      if (match) {
        return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}`
      }
    }
  } catch {
    // ignore
  }
  return url
}

export function pluginSpecFromUrl(input: string): { spec: string; canonicalUrl: string } | undefined {
  const value = input.trim()
  if (/^(github:|git\+ssh:|git\+https:|npm:)/i.test(value)) {
    return { spec: value, canonicalUrl: value }
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return undefined
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase()
  if (host === "npmjs.com") {
    const match = parsed.pathname.match(/^\/package\/(.+?)(?:\/v\/([^/]+))?\/?$/)
    if (!match) return undefined
    const pkg = decodeURIComponent(match[1])
    if (!pkg || pkg.includes("..")) return undefined
    const spec = match[2] ? `${pkg}@${decodeURIComponent(match[2])}` : pkg
    return { spec, canonicalUrl: value }
  }
  if (host === "github.com") {
    const segments = parsed.pathname.split("/").filter(Boolean)
    if (segments.length < 2) return undefined
    const owner = segments[0]
    const repo = segments[1].replace(/\.git$/, "")
    let spec = `github:${owner}/${repo}`
    if (segments[2] === "tree" && segments[3]) {
      spec += `#${decodeURIComponent(segments[3])}`
    }
    return { spec, canonicalUrl: value }
  }
  return undefined
}

export function suggestMcpName(url: string): string {
  try {
    const parsed = new URL(url)
    let host = parsed.hostname.toLowerCase()
    host = host.replace(/^(mcp|www)\./, "")
    const labels = host.split(".").filter(Boolean)
    let base = labels[0] ?? "mcp"
    if (labels.length > 2) base = labels.slice(0, -1).join("_")
    const name = base
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32)
    return name || "mcp"
  } catch {
    return "mcp"
  }
}

export function parseFrontmatter(content: string): { attrs: Record<string, string>; body: string } {
  const normalized = content.replace(/\r\n/g, "\n")
  if (!normalized.startsWith("---\n")) return { attrs: {}, body: normalized }
  const end = normalized.indexOf("\n---", 4)
  if (end < 0) return { attrs: {}, body: normalized }
  const header = normalized.slice(4, end)
  const rest = normalized.slice(end + 4).replace(/^\n+/, "")
  const attrs: Record<string, string> = {}
  for (const rawLine of header.split("\n")) {
    const line = rawLine.trimEnd()
    if (!line || line.startsWith("#") || line.startsWith(" ") || line.startsWith("\t")) continue
    const index = line.indexOf(":")
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    let value = line.slice(index + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1)
    }
    if (key === "name" || key === "description" || key === "version") attrs[key] = value
  }
  return { attrs, body: rest }
}

function isSafeRelative(file: string): boolean {
  if (!file || file.includes("\0") || file.includes("\\")) return false
  if (file.startsWith("/") || /^[a-z]:/i.test(file)) return false
  const parts = file.split("/")
  if (parts.some((part) => part === "" || part === "." || part === "..")) return false
  return true
}

function normalizeRelative(file: string): string | undefined {
  let value = file.trim().replace(/\\/g, "/")
  value = value.replace(/^\.\//, "")
  // strip query/hash fragments
  value = value.replace(/[?#].*$/, "")
  return isSafeRelative(value) ? value : undefined
}

export interface SkillInstall {
  skillId: string
  name: string
  description: string
  version?: string
  /** Relative path -> text content. Always contains SKILL.md. */
  files: Record<string, string>
  source: SkillSource
  originUrl: string
}

function skillIdFromFrontmatter(attrs: Record<string, string>): string {
  return slugify(attrs.name ?? "", "skill")
}

async function downloadSupportFiles(
  baseUrl: string,
  body: string,
  knownPaths?: string[],
): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  const candidates = new Set<string>()
  if (knownPaths) {
    for (const raw of knownPaths) {
      const normalized = normalizeRelative(raw)
      if (normalized) candidates.add(normalized)
    }
  }
  const pattern = /(?:^|[\s("'`])((?:\.\/)?(?:references|scripts|assets|templates|examples|resources)\/[A-Za-z0-9._\-/]+)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(body))) {
    let candidate = match[1].replace(/[.,;:)\]}`'"]+$/, "")
    const normalized = normalizeRelative(candidate)
    if (normalized) candidates.add(normalized)
    if (candidates.size >= MAX_SUPPORT_FILES) break
  }
  for (const candidate of candidates) {
    try {
      const target = new URL(candidate, baseUrl)
      if (target.origin !== new URL(baseUrl).origin) continue
      const fetched = await fetchURL(target.toString(), 15_000)
      if (!fetched.ok) continue
      if (fetched.contentType.toLowerCase().includes("text/html")) continue
      files[candidate] = fetched.text
    } catch {
      // optional support file missing: ignore
    }
  }
  return files
}

async function buildDirectSkill(url: string, fetched?: FetchResult): Promise<SkillInstall> {
  const result = fetched ?? (await fetchURL(url))
  if (!result.ok) throw new InstallError(`Could not download skill (${result.status}) from ${url}`)
  const text = result.text
  if (!text.trim()) throw new InstallError(`Skill file is empty: ${url}`)
  const { attrs, body } = parseFrontmatter(text)
  let pathname: string
  try {
    pathname = new URL(result.finalUrl).pathname
  } catch {
    pathname = url
  }
  const segments = pathname.split("/").filter(Boolean)
  const last = decodeURIComponent(segments[segments.length - 1] ?? "skill.md")
  let rawId: string
  if (last.toLowerCase() === "skill.md") {
    rawId = segments.length >= 2 ? decodeURIComponent(segments[segments.length - 2]) : ""
  } else {
    rawId = last.replace(/\.md$/i, "")
  }
  let skillId = slugify(rawId)
  if (!rawId || skillId === "skill") skillId = skillIdFromFrontmatter(attrs)
  if (!skillId) skillId = "skill"
  const support = await downloadSupportFiles(result.finalUrl, body)
  const files: Record<string, string> = { "SKILL.md": text }
  for (const [rel, content] of Object.entries(support)) {
    if (rel.toLowerCase() === "skill.md") continue
    files[rel] = content
  }
  const canonical = rawGithubUrl(url).replace(/[?#].*$/, "")
  return {
    skillId,
    name: attrs.name || skillId,
    description: attrs.description || "",
    version: attrs.version,
    files,
    source: { type: "skill-md", url: canonical, files: Object.keys(files).filter((file) => file !== "SKILL.md") },
    originUrl: url,
  }
}

export interface CatalogEntry {
  name: string
  version?: string | number
  files: string[]
  /** Folder below the base URL when it is not the name itself (skills in a GitHub repository). */
  dir?: string
}

export interface CatalogInstall {
  catalogUrl: string
  baseUrl: string
  entries: CatalogEntry[]
}

function catalogBaseFromUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.pathname.toLowerCase().endsWith("/index.json")) {
      parsed.pathname = parsed.pathname.slice(0, -"index.json".length)
      parsed.search = ""
      parsed.hash = ""
      return parsed.toString()
    }
    if (!parsed.pathname.endsWith("/")) parsed.pathname += "/"
    return parsed.toString()
  } catch {
    return url.endsWith("/") ? url : `${url}/`
  }
}

export function parseCatalog(json: unknown, catalogUrl: string): CatalogInstall {
  if (!json || typeof json !== "object" || !Array.isArray((json as { skills?: unknown }).skills)) {
    throw new InstallError("Skill catalog has no 'skills' array.")
  }
  const entries: CatalogEntry[] = []
  for (const raw of (json as { skills: unknown[] }).skills) {
    if (!raw || typeof raw !== "object") continue
    const record = raw as Record<string, unknown>
    const name = typeof record.name === "string" ? record.name.trim() : ""
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
      throw new InstallError(`Invalid skill name in catalog: ${JSON.stringify(record.name)}`)
    }
    const files = Array.isArray(record.files)
      ? record.files.filter((entry): entry is string => typeof entry === "string")
      : []
    if (!files.length) throw new InstallError(`Catalog skill "${name}" lists no files.`)
    for (const file of files) {
      if (!normalizeRelative(file)) throw new InstallError(`Unsafe file path in catalog for "${name}": ${file}`)
    }
    entries.push({
      name,
      files,
      version:
        typeof record.version === "string" || typeof record.version === "number"
          ? record.version
          : undefined,
    })
  }
  return { catalogUrl, baseUrl: catalogBaseFromUrl(catalogUrl), entries }
}

/* `npx skills add <repo> --skill <name>`: read, never executed. */

export interface SkillsCommand {
  source: string
  /** Empty means every skill in the source. */
  skills: string[]
}

/** Understands a pasted `npx skills add …` line (also bunx, pnpm dlx, yarn dlx). Undefined for anything else. */
export function parseSkillsCommand(input: string): SkillsCommand | undefined {
  const words = input.trim().replace(/^\$\s+/, "").split(/\s+/).map((word) => word.replace(/^(["'])(.*)\1$/, "$2"))
  const start = words.findIndex((word) => /^skills(@[\w.-]+)?$/.test(word))
  if (start < 1 || !/^(npx|bunx|pnpx|pnpm|yarn|bun|npm)$/.test(words[0]) || !/^(add|a|install|i)$/.test(words[start + 1] ?? "")) return undefined
  let source = ""
  const skills: string[] = []
  let flag = ""
  for (const word of words.slice(start + 2)) {
    if (word.startsWith("-")) {
      const [name, value] = word.split(/=(.*)/s)
      flag = name
      if (value && (flag === "--skill" || flag === "-s")) skills.push(value.replace(/^(["'])(.*)\1$/, "$2"))
    } else if (flag === "--skill" || flag === "-s") skills.push(word)
    else if (flag === "--agent" || flag === "-a") continue
    else if (!source) source = word
  }
  if (!source) throw new InstallError("The skills command names no repository, e.g. npx skills add owner/repo --skill name")
  const short = source.match(/^([\w.-]+\/[\w.-]+)@([\w.-]+)$/)
  if (short) {
    source = short[1]
    skills.push(short[2])
  }
  return { source, skills: skills.includes("*") ? [] : Array.from(new Set(skills)) }
}

interface SkillsRepo {
  repo: string
  ref: string
  /** Only skills in this folder; empty for the whole repository. */
  folder: string
}

function parseSkillsRepo(source: string): SkillsRepo | undefined {
  const match = source
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
    .replace(/^github:/i, "")
    .match(/^([\w-][\w.-]*)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^/#?]+)(?:\/([^#?]*?))?)?\/?(?:#([^#?]+))?$/)
  if (!match) return undefined
  return { repo: `${match[1]}/${match[2]}`, ref: match[3] ?? match[5] ?? "HEAD", folder: decodeURIComponent(match[4] ?? "") }
}

const MAX_REPO_SKILL_FILES = 100
/** Skill files are stored and shared as text. */
const BINARY_FILE = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp[34]|mov|wav|docx|xlsx|pptx|pyc|wasm)$/i

const encodePath = (value: string): string => value.split("/").map(encodeURIComponent).join("/")

async function fetchRepoCatalog(source: string): Promise<CatalogInstall> {
  const parsed = parseSkillsRepo(source)
  if (!parsed) throw new InstallError(`Only GitHub repositories are supported for skills: ${source}`)
  const { repo, ref, folder } = parsed
  const fetched = await fetchURL(`https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`)
  if (fetched.status === 403 || fetched.status === 429) {
    throw new InstallError("GitHub's limit for anonymous requests is reached. Try again within the hour.")
  }
  if (!fetched.ok) throw new InstallError(`Could not read github.com/${repo} (${fetched.status}). Is it public, and is "${ref}" right?`)
  const { tree } = JSON.parse(fetched.text) as { tree?: Array<{ path: string; type: string; mode: string }> }
  const paths = (tree ?? []).filter((item) => item.type === "blob" && item.mode !== "120000").map((item) => item.path)
  const dirs = paths
    .filter((file) => file === "SKILL.md" || file.endsWith("/SKILL.md"))
    .map((file) => file.slice(0, -"SKILL.md".length).replace(/\/$/, ""))
    .filter((dir) => !folder || dir === folder || dir.startsWith(`${folder}/`))
  const entries = new Map<string, CatalogEntry>()
  for (const dir of dirs.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))) {
    const name = dir.split("/").pop() || repo.split("/")[1]
    if (entries.has(name) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) continue
    const nested = dirs.filter((other) => other !== dir && (!dir || other.startsWith(`${dir}/`)))
    const files = paths
      .filter((file) => (!dir || file.startsWith(`${dir}/`)) && !nested.some((other) => file.startsWith(`${other}/`)))
      .map((file) => (dir ? file.slice(dir.length + 1) : file))
      .filter((file) => !BINARY_FILE.test(file) && !/(^|\/)\.git/.test(file) && normalizeRelative(file) === file)
    entries.set(name, { name, files, dir })
  }
  if (!entries.size) throw new InstallError(`No SKILL.md found in github.com/${repo}${folder ? `/${folder}` : ""}.`)
  return {
    catalogUrl: `https://github.com/${repo}${ref !== "HEAD" || folder ? `/tree/${ref}${folder ? `/${encodePath(folder)}` : ""}` : ""}`,
    baseUrl: `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/`,
    entries: Array.from(entries.values()),
  }
}

async function detectSkillsCommand(command: SkillsCommand): Promise<Detection> {
  const catalog = await fetchRepoCatalog(command.source)
  if (command.skills.length) {
    const missing = command.skills.filter((skill) => !catalog.entries.some((entry) => entry.name === skill))
    if (missing.length) {
      throw new InstallError(`Not in ${catalog.catalogUrl}: ${missing.join(", ")}. Available: ${catalog.entries.map((entry) => entry.name).join(", ")}`)
    }
    catalog.entries = catalog.entries.filter((entry) => command.skills.includes(entry.name))
  }
  if (catalog.entries.length > 1) return { kind: "skill-catalog", catalog }
  return { kind: "skill", skill: await buildCatalogSkill(catalog, catalog.entries[0]) }
}

export async function fetchCatalog(catalogUrl: string): Promise<{ install: CatalogInstall; raw: unknown }> {
  // Skills installed from a repository are updated from it.
  if (/^https:\/\/github\.com\//.test(catalogUrl)) return { install: await fetchRepoCatalog(catalogUrl), raw: undefined }
  const fetched = await fetchURL(catalogUrl)
  if (!fetched.ok) throw new InstallError(`Could not download skill catalog (${fetched.status}) from ${catalogUrl}`)
  let json: unknown
  try {
    json = JSON.parse(fetched.text)
  } catch {
    throw new InstallError(`Skill catalog at ${catalogUrl} is not valid JSON.`)
  }
  return { install: parseCatalog(json, fetched.finalUrl || catalogUrl), raw: json }
}

export async function buildCatalogSkill(catalog: CatalogInstall, entry: CatalogEntry): Promise<SkillInstall> {
  const mainFile = entry.files.find((file) => file === "SKILL.md" || file === `${entry.name}.md`)
  if (!mainFile) {
    throw new InstallError(`Catalog skill "${entry.name}" must contain SKILL.md or ${entry.name}.md.`)
  }
  if (entry.dir !== undefined && entry.files.length > MAX_REPO_SKILL_FILES) {
    throw new InstallError(`Skill "${entry.name}" has ${entry.files.length} files; at most ${MAX_REPO_SKILL_FILES} are supported.`)
  }
  const files: Record<string, string> = {}
  for (const file of entry.files) {
    const relative = normalizeRelative(file)
    if (!relative) throw new InstallError(`Unsafe file path in catalog: ${file}`)
    const location = entry.dir === undefined ? `${entry.name}/${relative}` : encodePath(entry.dir ? `${entry.dir}/${relative}` : relative)
    const fileUrl = new URL(location, catalog.baseUrl).toString()
    const fetched = await fetchURL(fileUrl)
    if (!fetched.ok) {
      throw new InstallError(`Could not download ${relative} for skill "${entry.name}" (${fetched.status}).`)
    }
    const storedPath = relative === mainFile ? "SKILL.md" : relative
    if (storedPath === "SKILL.md" && files["SKILL.md"] !== undefined) continue
    files[storedPath] = fetched.text
  }
  if (!files["SKILL.md"]) {
    throw new InstallError(`Catalog skill "${entry.name}" gave no ${mainFile} file.`)
  }
  const { attrs } = parseFrontmatter(files["SKILL.md"])
  const skillId = slugify(entry.name)
  return {
    skillId,
    name: attrs.name || entry.name,
    description: attrs.description || "",
    version: entry.version !== undefined ? String(entry.version) : attrs.version,
    files,
    source: {
      type: "skill-catalog",
      url: catalog.catalogUrl,
      files: Object.keys(files).filter((file) => file !== "SKILL.md"),
      entryName: entry.name,
    },
    originUrl: catalog.catalogUrl,
  }
}

export function validateToolManifest(raw: unknown): ToolManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new InstallError("Tool manifest must be a JSON object.")
  }
  const record = raw as Record<string, unknown>
  const name = typeof record.name === "string" ? record.name.trim() : ""
  if (!/^[a-z][a-z0-9_-]{1,48}$/.test(name)) {
    throw new InstallError(
      'Tool manifest needs a lowercase "name" (2-49 chars: a-z, 0-9, "_" or "-", starting with a letter).',
    )
  }
  if ((TOOL_NAME_BLOCKLIST as readonly string[]).includes(name) || name.startsWith("opencode_")) {
    throw new InstallError(`Tool name "${name}" conflicts with a built-in OpenCode tool.`)
  }
  const description = typeof record.description === "string" ? record.description.trim() : ""
  if (!description) throw new InstallError(`Tool manifest "${name}" needs a non-empty "description".`)
  const requestRaw = record.request
  if (!requestRaw || typeof requestRaw !== "object" || Array.isArray(requestRaw)) {
    throw new InstallError(`Tool manifest "${name}" needs a "request" object.`)
  }
  const request = requestRaw as Record<string, unknown>
  const url = typeof request.url === "string" ? request.url.trim() : ""
  if (!url) throw new InstallError(`Tool manifest "${name}" needs "request.url".`)
  const method = typeof request.method === "string" && request.method.trim() ? request.method.trim().toUpperCase() : "GET"
  if (!/^[A-Z]+$/.test(method)) throw new InstallError(`Tool manifest "${name}" has an invalid HTTP method.`)
  const stringMap = (value: unknown, label: string): Record<string, string> | undefined => {
    if (value === undefined || value === null) return undefined
    if (typeof value !== "object" || Array.isArray(value)) throw new InstallError(`"${label}" must be an object of strings.`)
    const result: Record<string, string> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (typeof entry !== "string") throw new InstallError(`"${label}.${key}" must be a string.`)
      result[key] = entry
    }
    return result
  }
  const input =
    record.input && typeof record.input === "object" && !Array.isArray(record.input)
      ? (record.input as Record<string, unknown>)
      : { type: "object", properties: {}, additionalProperties: false }
  const normalizedInput: Record<string, unknown> = {
    type: "object",
    properties:
      input.properties && typeof input.properties === "object" && !Array.isArray(input.properties)
        ? input.properties
        : {},
    ...(Array.isArray(input.required) ? { required: input.required.filter((v) => typeof v === "string") } : {}),
    additionalProperties: input.additionalProperties === true ? true : false,
  }
  const manifest: ToolManifest = {
    name,
    description,
    version: typeof record.version === "string" ? record.version : undefined,
    input: normalizedInput,
    request: {
      method,
      url,
      query: stringMap(request.query, "request.query"),
      headers: stringMap(request.headers, "request.headers"),
      body: request.body,
    },
  }
  return manifest
}

export const TOOL_NAME_BLOCKLIST = [
  "read",
  "write",
  "edit",
  "patch",
  "glob",
  "grep",
  "shell",
  "bash",
  "webfetch",
  "websearch",
  "task",
  "question",
  "skill",
  "subagent",
  "execute",
  "todowrite",
  "todoread",
  "generate_image",
  "browser",
  "list_mcp_resources",
  "read_mcp_resource",
] as const

export interface McpManifest {
  name: string
  url: string
  headers?: Record<string, string>
}

export function validateMcpManifest(raw: unknown): McpManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InstallError("MCP manifest must be a JSON object.")
  const record = raw as Record<string, unknown>
  const url = typeof record.url === "string" ? record.url.trim() : ""
  if (!/^https?:\/\//i.test(url)) throw new InstallError('MCP manifest needs an absolute http(s) "url".')
  const name = typeof record.name === "string" ? record.name.trim().toLowerCase() : suggestMcpName(url)
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) {
    throw new InstallError('MCP server "name" must be lowercase letters, digits, "_" or "-".')
  }
  const headers: Record<string, string> | undefined =
    record.headers && typeof record.headers === "object" && !Array.isArray(record.headers)
      ? Object.fromEntries(
          Object.entries(record.headers as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : undefined
  return { name, url, headers: headers && Object.keys(headers).length ? headers : undefined }
}

export type Detection =
  | { kind: "skill"; skill: SkillInstall }
  | { kind: "skill-catalog"; catalog: CatalogInstall }
  | { kind: "tool"; manifest: ToolManifest; url: string }
  | { kind: "mcp"; name: string; url: string; headers?: Record<string, string>; originUrl: string }
  | { kind: "plugin"; spec: string; url: string }
  | { kind: "bundle"; bundle: unknown; url: string }

function looksLikeJson(text: string): boolean {
  const trimmed = text.trimStart()
  return trimmed.startsWith("{") || trimmed.startsWith("[")
}

function detectJson(json: unknown, url: string, finalUrl: string): Detection {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new InstallError("JSON source is neither a skill catalog, tool manifest, MCP manifest nor agent bundle.")
  }
  const record = json as Record<string, unknown>
  if (record.format === BUNDLE_FORMAT) {
    return { kind: "bundle", bundle: json, url: finalUrl }
  }
  if (Array.isArray(record.skills)) {
    return { kind: "skill-catalog", catalog: parseCatalog(json, finalUrl || url) }
  }
  if (record.kind === "mcp") {
    const manifest = validateMcpManifest(json)
    return { kind: "mcp", name: manifest.name, url: manifest.url, headers: manifest.headers, originUrl: finalUrl }
  }
  if (record.kind === "tool" || (typeof record.name === "string" && record.request && typeof record.request === "object")) {
    const manifest = validateToolManifest(json)
    return { kind: "tool", manifest, url: finalUrl }
  }
  throw new InstallError(
    "JSON source is not recognized. Expected a skill catalog (skills[]), tool manifest (name + request), MCP manifest (kind: mcp) or agent bundle.",
  )
}

async function tryCatalogCandidate(urls: string[]): Promise<CatalogInstall | undefined> {
  for (const candidate of urls) {
    try {
      const fetched = await fetchURL(candidate)
      if (!fetched.ok) continue
      let json: unknown
      try {
        json = JSON.parse(fetched.text)
      } catch {
        continue
      }
      if (json && typeof json === "object" && Array.isArray((json as { skills?: unknown }).skills)) {
        return parseCatalog(json, fetched.finalUrl || candidate)
      }
    } catch {
      // try next candidate
    }
  }
  return undefined
}

/**
 * Detects what a user-supplied URL points to and prepares installable data.
 * Supports: `npx skills add` commands, SKILL.md / markdown skills, skill catalogs (index.json), custom HTTP
 * tool manifests, MCP endpoints/manifests, OpenCode plugin npm/GitHub URLs and
 * agent share bundles.
 */
export async function detectSource(rawInput: string): Promise<Detection> {
  const input = rawInput.trim()
  if (!input) throw new InstallError("Please enter a URL.")

  const command = parseSkillsCommand(input)
  if (command) return detectSkillsCommand(command)

  if (/^(github:|git\+ssh:|git\+https:|npm:)/i.test(input)) {
    return { kind: "plugin", spec: input, url: input }
  }

  const normalized = normalizeHttpUrl(input)
  if (!normalized) {
    throw new InstallError("Enter an http(s) URL, e.g. https://example.com/skills/index.json")
  }
  const url = rawGithubUrl(normalized)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new InstallError(`Not a valid URL: ${input}`)
  }
  const pathname = parsed.pathname.toLowerCase()

  // Plugin pages (npm / GitHub repository) need no HTTP fetch to classify.
  const pluginSpec = pluginSpecFromUrl(url)
  if (pluginSpec) return { kind: "plugin", spec: pluginSpec.spec, url }

  if (pathname.endsWith(".md")) {
    return { kind: "skill", skill: await buildDirectSkill(url) }
  }

  if (/\/mcp\/?$/.test(parsed.pathname) || pathname.endsWith("/sse")) {
    return { kind: "mcp", name: suggestMcpName(url), url, originUrl: url }
  }

  let fetched: FetchResult | undefined
  try {
    fetched = await fetchURL(url)
  } catch (error) {
    // Fall back to catalog probing below (some catalog hosts do not serve the base path)
    const catalog = await tryCatalogCandidate([`${url.replace(/\/+$/, "")}/index.json`])
    if (catalog) return { kind: "skill-catalog", catalog }
    throw error
  }

  const contentType = fetched.contentType.toLowerCase()
  if (contentType.includes("text/event-stream")) {
    return { kind: "mcp", name: suggestMcpName(url), url, originUrl: url }
  }

  if (fetched.ok) {
    const text = fetched.text.trim()
    if (looksLikeJson(text)) {
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch {
        throw new InstallError("URL returned invalid JSON.")
      }
      return detectJson(json, url, fetched.finalUrl)
    }
    if (text.startsWith("---") && /(^|\n)description\s*:/.test(text)) {
      return { kind: "skill", skill: await buildDirectSkill(url, fetched) }
    }
    // Some catalog hosts answer the base URL with HTML; probe index.json.
    const catalog = await tryCatalogCandidate([`${fetched.finalUrl.replace(/\/+$/, "")}/index.json`])
    if (catalog) return { kind: "skill-catalog", catalog }
    throw new InstallError("URL is not a recognized skill, tool manifest, MCP endpoint, plugin page or agent bundle.")
  }

  if (fetched.status === 401 || fetched.status === 403 || fetched.status === 405 || fetched.status === 406) {
    return { kind: "mcp", name: suggestMcpName(url), url, originUrl: url }
  }

  const catalog = await tryCatalogCandidate([`${url.replace(/\/+$/, "")}/index.json`])
  if (catalog) return { kind: "skill-catalog", catalog }

  throw new InstallError(`URL returned HTTP ${fetched.status}. Could not recognize a skill, tool, MCP server or bundle.`)
}

export function skillDirectory(skillId: string): string {
  return path.join(skillsDir(), skillId)
}

export function skillDirectoryExists(skillId: string): boolean {
  try {
    return fs.statSync(skillDirectory(skillId)).isDirectory()
  } catch {
    return false
  }
}

export function writeSkillFiles(skillId: string, files: Record<string, string>): void {
  const dir = skillDirectory(skillId)
  const resolvedDir = path.resolve(dir)
  fs.mkdirSync(resolvedDir, { recursive: true })
  for (const [rawRel, content] of Object.entries(files)) {
    const rel = normalizeRelative(rawRel)
    if (!rel) throw new InstallError(`Refusing to write unsafe skill path: ${rawRel}`)
    const target = path.resolve(resolvedDir, rel)
    if (!target.startsWith(resolvedDir + path.sep)) throw new InstallError(`Refusing to write outside skill directory: ${rawRel}`)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, { mode: 0o644 })
  }
}

export function overwriteSkillFiles(skillId: string, files: Record<string, string>): void {
  const dir = skillDirectory(skillId)
  const resolvedDir = path.resolve(dir)
  if (!resolvedDir.startsWith(path.resolve(skillsDir()) + path.sep)) {
    throw new InstallError(`Refusing to overwrite skill outside the skills directory: ${skillId}`)
  }
  fs.rmSync(resolvedDir, { recursive: true, force: true })
  writeSkillFiles(skillId, files)
}

export function removeSkillDirectory(skillId: string): void {
  const dir = path.resolve(skillDirectory(skillId))
  if (!dir.startsWith(path.resolve(skillsDir()) + path.sep)) return
  fs.rmSync(dir, { recursive: true, force: true })
}

export function readSkillDirectory(skillId: string): Record<string, string> {
  const dir = skillDirectory(skillId)
  const files: Record<string, string> = {}
  const walk = (current: string, prefix: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === ".DS_Store" || entry.name === "node_modules") continue
      const full = path.join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(full, rel)
      else if (entry.isFile()) {
        try {
          files[rel] = fs.readFileSync(full, "utf8")
        } catch {
          // ignore unreadable file
        }
      }
    }
  }
  walk(dir, "")
  return files
}

export function resourceIdForSkill(skillId: string): string {
  return `skill:${skillId}`
}

export function upsertSkillResource(
  state: State,
  skill: SkillInstall,
  options: { overwrite?: boolean; existingSkillId?: string } = {},
): Resource {
  const skillId = options.existingSkillId ?? skill.skillId
  const existingResourceId = resourceIdForSkill(skillId)
  const existing = state.resources[existingResourceId]
  if (skillDirectoryExists(skillId) && !existing && !options.overwrite) {
    throw new InstallError(
      `A skill with id "${skillId}" already exists in ${skillsDir()} and is not managed by Orchestrator. ` +
        `Choose another source or remove it manually.`,
    )
  }
  overwriteSkillFiles(skillId, skill.files)
  const now = nowIso()
  const resource: Resource = {
    id: existingResourceId,
    kind: "skill",
    name: skill.name,
    description: skill.description,
    version: skill.version,
    originUrl: skill.originUrl ?? existing?.originUrl,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    skillId,
    source: { ...skill.source, files: skill.source.files.filter((file) => file !== "SKILL.md") },
  }
  state.resources[resource.id] = resource
  return resource
}

export function upsertToolResource(state: State, manifest: ToolManifest, originUrl?: string): Resource {
  const id = `tool:${manifest.name}`
  const existing = state.resources[id]
  const now = nowIso()
  const resource: Resource = {
    id,
    kind: "tool",
    name: manifest.name,
    description: manifest.description,
    version: manifest.version,
    originUrl: originUrl ?? existing?.originUrl,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    manifest,
  }
  state.resources[id] = resource
  return resource
}

export function upsertMcpResource(
  state: State,
  input: { name: string; url: string; headers?: Record<string, string>; originUrl?: string },
): Resource {
  const id = `mcp:${input.name}`
  const existing = state.resources[id]
  const now = nowIso()
  const resource: Resource = {
    id,
    kind: "mcp",
    name: input.name,
    description: existing?.description ?? `Remote MCP server at ${input.url}`,
    originUrl: input.originUrl ?? existing?.originUrl ?? input.url,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    url: input.url,
    headers: input.headers && Object.keys(input.headers).length ? input.headers : undefined,
  }
  state.resources[id] = resource
  return resource
}

export function upsertPluginResource(
  state: State,
  input: { spec: string; url?: string; toolNames?: string[] },
): Resource {
  const id = `plugin:${input.spec}`
  const existing = state.resources[id]
  const now = nowIso()
  const resource: Resource = {
    id,
    kind: "plugin",
    name: input.spec,
    description: existing?.description ?? `OpenCode plugin ${input.spec}`,
    originUrl: input.url ?? existing?.originUrl,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    spec: input.spec,
    toolNames: input.toolNames ?? existing?.toolNames ?? [],
  }
  state.resources[id] = resource
  return resource
}

/** Re-downloads a managed resource from its stored source. Returns a fresh copy of the updated state. */
export async function updateResourceInState(state: State, resourceId: string): Promise<{ state: State; changed: boolean; message: string }> {
  const resource = state.resources[resourceId]
  if (!resource) throw new InstallError(`Unknown resource: ${resourceId}`)
  const next = normalizeState(JSON.parse(JSON.stringify(state)))

  if (resource.kind === "skill") {
    if (!resource.skillId || !resource.source) throw new InstallError("Skill resource has no source to update from.")
    if (resource.source.type === "skill-catalog") {
      const { install } = await fetchCatalog(resource.source.url)
      const entryName = resource.source.entryName
      const entry = install.entries.find((candidate) => candidate.name === entryName)
      if (!entry) throw new InstallError(`Skill "${entryName}" is no longer listed in ${resource.source.url}.`)
      if (resource.version !== undefined && entry.version !== undefined && String(entry.version) === resource.version) {
        next.resources[resourceId].updatedAt = nowIso()
        return { state: next, changed: false, message: `Already up to date (version ${resource.version}).` }
      }
      const skill = await buildCatalogSkill(install, entry)
      upsertSkillResource(next, skill, { existingSkillId: resource.skillId, overwrite: true })
      return {
        state: next,
        changed: true,
        message: `Updated to version ${skill.version ?? "latest"}.`,
      }
    }
    const skill = await buildDirectSkill(resource.source.url)
    const merged: SkillInstall = { ...skill, skillId: resource.skillId, originUrl: resource.originUrl ?? skill.originUrl, source: { ...skill.source, url: resource.source.url } }
    upsertSkillResource(next, merged, { existingSkillId: resource.skillId, overwrite: true })
    return {
      state: next,
      changed: true,
      message: `Updated${skill.version ? ` to version ${skill.version}` : ""}.`,
    }
  }

  if (resource.kind === "tool") {
    if (!resource.originUrl) throw new InstallError("Tool resource has no manifest URL to update from.")
    const fetched = await fetchURL(resource.originUrl)
    if (!fetched.ok) throw new InstallError(`Could not fetch tool manifest (${fetched.status}).`)
    let json: unknown
    try {
      json = JSON.parse(fetched.text)
    } catch {
      throw new InstallError("Tool manifest URL did not return valid JSON.")
    }
    const manifest = validateToolManifest(json)
    if (manifest.name !== resource.name) {
      throw new InstallError(`Manifest now uses name "${manifest.name}" instead of "${resource.name}". Remove and reinstall it.`)
    }
    upsertToolResource(next, manifest, fetched.finalUrl || resource.originUrl)
    return { state: next, changed: true, message: `Updated tool "${manifest.name}"${manifest.version ? ` to version ${manifest.version}` : ""}.` }
  }

  if (resource.kind === "mcp") {
    next.resources[resourceId].updatedAt = nowIso()
    return { state: next, changed: true, message: `MCP server "${resource.name}" re-applied.` }
  }

  // plugin updates are performed by the TUI through the OpenCode CLI
  throw new InstallError("Plugin updates are handled by the OpenCode plugin CLI.")
}

export function permissionAction(resource: Resource): string | undefined {
  if (resource.kind === "tool" && resource.manifest) return toolPermissionAction(resource.manifest.name)
  return undefined
}
