// src/claude/cli.ts
import { text as text2 } from "node:stream/consumers";

// src/claude/commands.ts
import fs8 from "node:fs";
import os4 from "node:os";
import path9 from "node:path";

// src/shared/bundle.ts
import { spawnSync } from "node:child_process";
import fs3 from "node:fs";
import path3 from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

// src/shared/state.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var STATE_VERSION = 1;
var RESERVED_AGENT_IDS = /* @__PURE__ */ new Set([
  "build",
  "plan",
  "general",
  "explore",
  "compaction",
  "summary",
  "title"
]);
function nowIso() {
  return (/* @__PURE__ */ new Date()).toISOString();
}
function opencodeConfigDir() {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg ? xdg : path.join(os.homedir(), ".config");
  return path.join(base, "opencode");
}
var hostPaths;
function setHostPaths(paths) {
  hostPaths = paths;
}
function orchestratorDir() {
  return hostPaths?.orchestratorDir ?? path.join(opencodeConfigDir(), "orchestrator");
}
function statePath() {
  return path.join(orchestratorDir(), "state.json");
}
function skillsDir() {
  return hostPaths?.skillsDir ?? path.join(opencodeConfigDir(), "skills");
}
function sharesDir() {
  return path.join(orchestratorDir(), "shares");
}
function emptyState() {
  return { version: STATE_VERSION, agents: {}, resources: {}, libraries: {} };
}
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizeState(raw) {
  const state = emptyState();
  if (!isObject(raw)) return state;
  if (isObject(raw.agents)) {
    for (const [id, value] of Object.entries(raw.agents)) {
      if (!isObject(value)) continue;
      const mode = value.mode === "subagent" || value.mode === "all" || value.mode === "primary" ? value.mode : "primary";
      state.agents[id] = {
        id,
        name: typeof value.name === "string" && value.name.trim() ? value.name : id,
        description: typeof value.description === "string" ? value.description : "",
        mode,
        system: typeof value.system === "string" ? value.system : "",
        model: typeof value.model === "string" && value.model.trim() ? value.model.trim() : void 0,
        color: typeof value.color === "string" && value.color.trim() ? value.color.trim() : void 0,
        steps: typeof value.steps === "number" && value.steps > 0 ? Math.floor(value.steps) : void 0,
        hidden: value.hidden === true ? true : void 0,
        attached: Array.isArray(value.attached) ? value.attached.filter((v) => typeof v === "string") : [],
        libraries: Array.isArray(value.libraries) ? value.libraries.filter((v) => typeof v === "string") : [],
        createdAt: typeof value.createdAt === "string" ? value.createdAt : nowIso(),
        updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : nowIso()
      };
    }
  }
  if (isObject(raw.resources)) {
    for (const [id, value] of Object.entries(raw.resources)) {
      if (!isObject(value)) continue;
      const kind = value.kind;
      if (kind !== "skill" && kind !== "tool" && kind !== "mcp" && kind !== "plugin") continue;
      const resource = {
        id,
        kind,
        name: typeof value.name === "string" && value.name ? value.name : id,
        description: typeof value.description === "string" ? value.description : void 0,
        version: typeof value.version === "string" || typeof value.version === "number" ? String(value.version) : void 0,
        originUrl: typeof value.originUrl === "string" ? value.originUrl : void 0,
        installedAt: typeof value.installedAt === "string" ? value.installedAt : nowIso(),
        updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : nowIso(),
        skillId: typeof value.skillId === "string" ? value.skillId : void 0,
        source: isObject(value.source) ? {
          type: value.source.type === "skill-catalog" ? "skill-catalog" : "skill-md",
          url: typeof value.source.url === "string" ? value.source.url : "",
          files: Array.isArray(value.source.files) ? value.source.files.filter((v) => typeof v === "string") : [],
          entryName: typeof value.source.entryName === "string" ? value.source.entryName : void 0
        } : void 0,
        manifest: isObject(value.manifest) ? value.manifest : void 0,
        url: typeof value.url === "string" ? value.url : void 0,
        headers: isObject(value.headers) ? Object.fromEntries(
          Object.entries(value.headers).filter((entry) => typeof entry[1] === "string")
        ) : void 0,
        spec: typeof value.spec === "string" ? value.spec : void 0,
        toolNames: Array.isArray(value.toolNames) ? value.toolNames.filter((v) => typeof v === "string") : void 0
      };
      state.resources[id] = resource;
    }
  }
  if (isObject(raw.libraries)) {
    for (const [id, value] of Object.entries(raw.libraries)) {
      if (!isObject(value)) continue;
      state.libraries[id] = {
        id,
        name: typeof value.name === "string" && value.name ? value.name : id,
        description: typeof value.description === "string" ? value.description : "",
        resourceIds: Array.isArray(value.resourceIds) ? value.resourceIds.filter((v) => typeof v === "string") : [],
        createdAt: typeof value.createdAt === "string" ? value.createdAt : nowIso(),
        updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : nowIso()
      };
    }
  }
  return state;
}
function loadState() {
  try {
    const raw = fs.readFileSync(statePath(), "utf8");
    return normalizeState(JSON.parse(raw));
  } catch {
    return emptyState();
  }
}
function saveState(state) {
  const dir = orchestratorDir();
  fs.mkdirSync(dir, { recursive: true });
  const target = statePath();
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 384 });
  fs.renameSync(tmp, target);
}
function slugify(input2, fallback = "item") {
  const slug = input2.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return slug || fallback;
}
function normalizeMcpToolPart(input2) {
  return input2.replace(/[^A-Za-z0-9_-]/g, "_");
}

// src/shared/links.ts
var MARK = "linked//";
function linkId(kind, name) {
  return `${kind}:${MARK}${name}`;
}
function isLinked(resource) {
  return resource.id.startsWith(`${resource.kind}:${MARK}`);
}
function linkResource(target) {
  const now = nowIso();
  return {
    id: linkId(target.kind, target.name),
    kind: target.kind,
    name: target.name,
    description: target.description,
    installedAt: now,
    updatedAt: now,
    ...target.kind === "plugin" ? { spec: target.name } : {},
    ...target.toolNames ? { toolNames: target.toolNames } : {}
  };
}
function ensureLink(state, link) {
  return state.resources[link.id] ??= link;
}
function skillName(resource) {
  if (resource.kind !== "skill") return void 0;
  return isLinked(resource) ? resource.name : resource.skillId;
}
function withoutLinks(state) {
  return { ...state, resources: Object.fromEntries(Object.entries(state.resources).filter(([, resource]) => !isLinked(resource))) };
}

// src/shared/permissions.ts
function resolveAgentResources(agent, state) {
  const ids = new Set(agent.attached);
  for (const libraryId of agent.libraries) {
    const library = state.libraries[libraryId];
    if (!library) continue;
    for (const resourceId of library.resourceIds) ids.add(resourceId);
  }
  const resources = [];
  for (const id of ids) {
    const resource = state.resources[id];
    if (resource) resources.push(resource);
  }
  return resources;
}

// src/shared/install.ts
import fs2 from "node:fs";
import path2 from "node:path";
var BUNDLE_FORMAT = "opencode-orchestrator/bundle";
var BUNDLE_VERSION = 1;
var InstallError = class extends Error {
};
var MAX_DOWNLOAD_BYTES = 4 * 1024 * 1024;
var MAX_SUPPORT_FILES = 40;
async function fetchURL(url, timeoutMs = 2e4) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "*/*", "user-agent": "opencode-orchestrator" },
      redirect: "follow"
    });
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new InstallError(`Response is larger than ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)} MB: ${url}`);
    }
    const text3 = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
    return {
      status: response.status,
      ok: response.ok,
      text: text3,
      contentType: response.headers.get("content-type") ?? "",
      finalUrl: response.url || url,
      headers: response.headers
    };
  } catch (error) {
    if (error instanceof InstallError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (controller.signal.aborted) throw new InstallError(`Request timed out after ${timeoutMs / 1e3}s: ${url}`);
    throw new InstallError(`Could not fetch ${url}: ${message}`);
  } finally {
    clearTimeout(timer);
  }
}
function normalizeHttpUrl(input2) {
  const value = input2.trim();
  if (!value) return void 0;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return void 0;
  if (!/\s/.test(value) && value.includes(".") && !value.startsWith("/") && !value.startsWith(".") && !value.startsWith("~")) {
    return `https://${value}`;
  }
  return void 0;
}
function rawGithubUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "github.com" || parsed.hostname === "www.github.com") {
      const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/);
      if (match) {
        return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}`;
      }
    }
  } catch {
  }
  return url;
}
function pluginSpecFromUrl(input2) {
  const value = input2.trim();
  if (/^(github:|git\+ssh:|git\+https:|npm:)/i.test(value)) {
    return { spec: value, canonicalUrl: value };
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return void 0;
  }
  const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
  if (host === "npmjs.com") {
    const match = parsed.pathname.match(/^\/package\/(.+?)(?:\/v\/([^/]+))?\/?$/);
    if (!match) return void 0;
    const pkg = decodeURIComponent(match[1]);
    if (!pkg || pkg.includes("..")) return void 0;
    const spec = match[2] ? `${pkg}@${decodeURIComponent(match[2])}` : pkg;
    return { spec, canonicalUrl: value };
  }
  if (host === "github.com") {
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 2) return void 0;
    const owner = segments[0];
    const repo = segments[1].replace(/\.git$/, "");
    let spec = `github:${owner}/${repo}`;
    if (segments[2] === "tree" && segments[3]) {
      spec += `#${decodeURIComponent(segments[3])}`;
    }
    return { spec, canonicalUrl: value };
  }
  return void 0;
}
function suggestMcpName(url) {
  try {
    const parsed = new URL(url);
    let host = parsed.hostname.toLowerCase();
    host = host.replace(/^(mcp|www)\./, "");
    const labels = host.split(".").filter(Boolean);
    let base = labels[0] ?? "mcp";
    if (labels.length > 2) base = labels.slice(0, -1).join("_");
    const name = base.replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
    return name || "mcp";
  } catch {
    return "mcp";
  }
}
function parseFrontmatter(content) {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { attrs: {}, body: normalized };
  const end = normalized.indexOf("\n---", 4);
  if (end < 0) return { attrs: {}, body: normalized };
  const header = normalized.slice(4, end);
  const rest = normalized.slice(end + 4).replace(/^\n+/, "");
  const attrs = {};
  for (const rawLine of header.split("\n")) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith("#") || line.startsWith(" ") || line.startsWith("	")) continue;
    const index = line.indexOf(":");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2 || value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1);
    }
    if (key === "name" || key === "description" || key === "version") attrs[key] = value;
  }
  return { attrs, body: rest };
}
function isSafeRelative(file) {
  if (!file || file.includes("\0") || file.includes("\\")) return false;
  if (file.startsWith("/") || /^[a-z]:/i.test(file)) return false;
  const parts = file.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return false;
  return true;
}
function normalizeRelative(file) {
  let value = file.trim().replace(/\\/g, "/");
  value = value.replace(/^\.\//, "");
  value = value.replace(/[?#].*$/, "");
  return isSafeRelative(value) ? value : void 0;
}
function skillIdFromFrontmatter(attrs) {
  return slugify(attrs.name ?? "", "skill");
}
async function downloadSupportFiles(baseUrl, body, knownPaths) {
  const files = {};
  const candidates = /* @__PURE__ */ new Set();
  if (knownPaths) {
    for (const raw of knownPaths) {
      const normalized = normalizeRelative(raw);
      if (normalized) candidates.add(normalized);
    }
  }
  const pattern = /(?:^|[\s("'`])((?:\.\/)?(?:references|scripts|assets|templates|examples|resources)\/[A-Za-z0-9._\-/]+)/g;
  let match;
  while (match = pattern.exec(body)) {
    let candidate = match[1].replace(/[.,;:)\]}`'"]+$/, "");
    const normalized = normalizeRelative(candidate);
    if (normalized) candidates.add(normalized);
    if (candidates.size >= MAX_SUPPORT_FILES) break;
  }
  for (const candidate of candidates) {
    try {
      const target = new URL(candidate, baseUrl);
      if (target.origin !== new URL(baseUrl).origin) continue;
      const fetched = await fetchURL(target.toString(), 15e3);
      if (!fetched.ok) continue;
      if (fetched.contentType.toLowerCase().includes("text/html")) continue;
      files[candidate] = fetched.text;
    } catch {
    }
  }
  return files;
}
async function buildDirectSkill(url, fetched) {
  const result = fetched ?? await fetchURL(url);
  if (!result.ok) throw new InstallError(`Could not download skill (${result.status}) from ${url}`);
  const text3 = result.text;
  if (!text3.trim()) throw new InstallError(`Skill file is empty: ${url}`);
  const { attrs, body } = parseFrontmatter(text3);
  let pathname;
  try {
    pathname = new URL(result.finalUrl).pathname;
  } catch {
    pathname = url;
  }
  const segments = pathname.split("/").filter(Boolean);
  const last = decodeURIComponent(segments[segments.length - 1] ?? "skill.md");
  let rawId;
  if (last.toLowerCase() === "skill.md") {
    rawId = segments.length >= 2 ? decodeURIComponent(segments[segments.length - 2]) : "";
  } else {
    rawId = last.replace(/\.md$/i, "");
  }
  let skillId = slugify(rawId);
  if (!rawId || skillId === "skill") skillId = skillIdFromFrontmatter(attrs);
  if (!skillId) skillId = "skill";
  const support = await downloadSupportFiles(result.finalUrl, body);
  const files = { "SKILL.md": text3 };
  for (const [rel, content] of Object.entries(support)) {
    if (rel.toLowerCase() === "skill.md") continue;
    files[rel] = content;
  }
  const canonical = rawGithubUrl(url).replace(/[?#].*$/, "");
  return {
    skillId,
    name: attrs.name || skillId,
    description: attrs.description || "",
    version: attrs.version,
    files,
    source: { type: "skill-md", url: canonical, files: Object.keys(files).filter((file) => file !== "SKILL.md") },
    originUrl: url
  };
}
function catalogBaseFromUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.pathname.toLowerCase().endsWith("/index.json")) {
      parsed.pathname = parsed.pathname.slice(0, -"index.json".length);
      parsed.search = "";
      parsed.hash = "";
      return parsed.toString();
    }
    if (!parsed.pathname.endsWith("/")) parsed.pathname += "/";
    return parsed.toString();
  } catch {
    return url.endsWith("/") ? url : `${url}/`;
  }
}
function parseCatalog(json, catalogUrl) {
  if (!json || typeof json !== "object" || !Array.isArray(json.skills)) {
    throw new InstallError("Skill catalog has no 'skills' array.");
  }
  const entries = [];
  for (const raw of json.skills) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
      throw new InstallError(`Invalid skill name in catalog: ${JSON.stringify(record.name)}`);
    }
    const files = Array.isArray(record.files) ? record.files.filter((entry) => typeof entry === "string") : [];
    if (!files.length) throw new InstallError(`Catalog skill "${name}" lists no files.`);
    for (const file of files) {
      if (!normalizeRelative(file)) throw new InstallError(`Unsafe file path in catalog for "${name}": ${file}`);
    }
    entries.push({
      name,
      files,
      version: typeof record.version === "string" || typeof record.version === "number" ? record.version : void 0
    });
  }
  return { catalogUrl, baseUrl: catalogBaseFromUrl(catalogUrl), entries };
}
function parseSkillsCommand(input2) {
  const words = input2.trim().replace(/^\$\s+/, "").split(/\s+/).map((word) => word.replace(/^(["'])(.*)\1$/, "$2"));
  const start = words.findIndex((word) => /^skills(@[\w.-]+)?$/.test(word));
  if (start < 1 || !/^(npx|bunx|pnpx|pnpm|yarn|bun|npm)$/.test(words[0]) || !/^(add|a|install|i)$/.test(words[start + 1] ?? "")) return void 0;
  let source = "";
  const skills = [];
  let flag = "";
  for (const word of words.slice(start + 2)) {
    if (word.startsWith("-")) {
      const [name, value] = word.split(/=(.*)/s);
      flag = name;
      if (value && (flag === "--skill" || flag === "-s")) skills.push(value.replace(/^(["'])(.*)\1$/, "$2"));
    } else if (flag === "--skill" || flag === "-s") skills.push(word);
    else if (flag === "--agent" || flag === "-a") continue;
    else if (!source) source = word;
  }
  if (!source) throw new InstallError("The skills command names no repository, e.g. npx skills add owner/repo --skill name");
  const short = source.match(/^([\w.-]+\/[\w.-]+)@([\w.-]+)$/);
  if (short) {
    source = short[1];
    skills.push(short[2]);
  }
  return { source, skills: skills.includes("*") ? [] : Array.from(new Set(skills)) };
}
function parseSkillsRepo(source) {
  const match = source.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "").replace(/^github:/i, "").match(/^([\w-][\w.-]*)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^/#?]+)(?:\/([^#?]*?))?)?\/?(?:#([^#?]+))?$/);
  if (!match) return void 0;
  return { repo: `${match[1]}/${match[2]}`, ref: match[3] ?? match[5] ?? "HEAD", folder: decodeURIComponent(match[4] ?? "") };
}
var MAX_REPO_SKILL_FILES = 100;
var BINARY_FILE = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp[34]|mov|wav|docx|xlsx|pptx|pyc|wasm)$/i;
var encodePath = (value) => value.split("/").map(encodeURIComponent).join("/");
async function fetchRepoCatalog(source) {
  const parsed = parseSkillsRepo(source);
  if (!parsed) throw new InstallError(`Only GitHub repositories are supported for skills: ${source}`);
  const { repo, ref, folder } = parsed;
  const fetched = await fetchURL(`https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  if (fetched.status === 403 || fetched.status === 429) {
    throw new InstallError("GitHub's limit for anonymous requests is reached. Try again within the hour.");
  }
  if (!fetched.ok) throw new InstallError(`Could not read github.com/${repo} (${fetched.status}). Is it public, and is "${ref}" right?`);
  const { tree } = JSON.parse(fetched.text);
  const paths = (tree ?? []).filter((item) => item.type === "blob" && item.mode !== "120000").map((item) => item.path);
  const dirs = paths.filter((file) => file === "SKILL.md" || file.endsWith("/SKILL.md")).map((file) => file.slice(0, -"SKILL.md".length).replace(/\/$/, "")).filter((dir) => !folder || dir === folder || dir.startsWith(`${folder}/`));
  const entries = /* @__PURE__ */ new Map();
  for (const dir of dirs.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))) {
    const name = dir.split("/").pop() || repo.split("/")[1];
    if (entries.has(name) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) continue;
    const nested = dirs.filter((other) => other !== dir && (!dir || other.startsWith(`${dir}/`)));
    const files = paths.filter((file) => (!dir || file.startsWith(`${dir}/`)) && !nested.some((other) => file.startsWith(`${other}/`))).map((file) => dir ? file.slice(dir.length + 1) : file).filter((file) => !BINARY_FILE.test(file) && !/(^|\/)\.git/.test(file) && normalizeRelative(file) === file);
    entries.set(name, { name, files, dir });
  }
  if (!entries.size) throw new InstallError(`No SKILL.md found in github.com/${repo}${folder ? `/${folder}` : ""}.`);
  return {
    catalogUrl: `https://github.com/${repo}${ref !== "HEAD" || folder ? `/tree/${ref}${folder ? `/${encodePath(folder)}` : ""}` : ""}`,
    baseUrl: `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/`,
    entries: Array.from(entries.values())
  };
}
async function detectSkillsCommand(command) {
  const catalog = await fetchRepoCatalog(command.source);
  if (command.skills.length) {
    const missing = command.skills.filter((skill) => !catalog.entries.some((entry) => entry.name === skill));
    if (missing.length) {
      throw new InstallError(`Not in ${catalog.catalogUrl}: ${missing.join(", ")}. Available: ${catalog.entries.map((entry) => entry.name).join(", ")}`);
    }
    catalog.entries = catalog.entries.filter((entry) => command.skills.includes(entry.name));
  }
  if (catalog.entries.length > 1) return { kind: "skill-catalog", catalog };
  return { kind: "skill", skill: await buildCatalogSkill(catalog, catalog.entries[0]) };
}
async function fetchCatalog(catalogUrl) {
  if (/^https:\/\/github\.com\//.test(catalogUrl)) return { install: await fetchRepoCatalog(catalogUrl), raw: void 0 };
  const fetched = await fetchURL(catalogUrl);
  if (!fetched.ok) throw new InstallError(`Could not download skill catalog (${fetched.status}) from ${catalogUrl}`);
  let json;
  try {
    json = JSON.parse(fetched.text);
  } catch {
    throw new InstallError(`Skill catalog at ${catalogUrl} is not valid JSON.`);
  }
  return { install: parseCatalog(json, fetched.finalUrl || catalogUrl), raw: json };
}
async function buildCatalogSkill(catalog, entry) {
  const mainFile = entry.files.find((file) => file === "SKILL.md" || file === `${entry.name}.md`);
  if (!mainFile) {
    throw new InstallError(`Catalog skill "${entry.name}" must contain SKILL.md or ${entry.name}.md.`);
  }
  if (entry.dir !== void 0 && entry.files.length > MAX_REPO_SKILL_FILES) {
    throw new InstallError(`Skill "${entry.name}" has ${entry.files.length} files; at most ${MAX_REPO_SKILL_FILES} are supported.`);
  }
  const files = {};
  for (const file of entry.files) {
    const relative = normalizeRelative(file);
    if (!relative) throw new InstallError(`Unsafe file path in catalog: ${file}`);
    const location = entry.dir === void 0 ? `${entry.name}/${relative}` : encodePath(entry.dir ? `${entry.dir}/${relative}` : relative);
    const fileUrl = new URL(location, catalog.baseUrl).toString();
    const fetched = await fetchURL(fileUrl);
    if (!fetched.ok) {
      throw new InstallError(`Could not download ${relative} for skill "${entry.name}" (${fetched.status}).`);
    }
    const storedPath = relative === mainFile ? "SKILL.md" : relative;
    if (storedPath === "SKILL.md" && files["SKILL.md"] !== void 0) continue;
    files[storedPath] = fetched.text;
  }
  if (!files["SKILL.md"]) {
    throw new InstallError(`Catalog skill "${entry.name}" gave no ${mainFile} file.`);
  }
  const { attrs } = parseFrontmatter(files["SKILL.md"]);
  const skillId = slugify(entry.name);
  return {
    skillId,
    name: attrs.name || entry.name,
    description: attrs.description || "",
    version: entry.version !== void 0 ? String(entry.version) : attrs.version,
    files,
    source: {
      type: "skill-catalog",
      url: catalog.catalogUrl,
      files: Object.keys(files).filter((file) => file !== "SKILL.md"),
      entryName: entry.name
    },
    originUrl: catalog.catalogUrl
  };
}
function validateToolManifest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new InstallError("Tool manifest must be a JSON object.");
  }
  const record = raw;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!/^[a-z][a-z0-9_-]{1,48}$/.test(name)) {
    throw new InstallError(
      'Tool manifest needs a lowercase "name" (2-49 chars: a-z, 0-9, "_" or "-", starting with a letter).'
    );
  }
  if (TOOL_NAME_BLOCKLIST.includes(name) || name.startsWith("opencode_")) {
    throw new InstallError(`Tool name "${name}" conflicts with a built-in OpenCode tool.`);
  }
  const description = typeof record.description === "string" ? record.description.trim() : "";
  if (!description) throw new InstallError(`Tool manifest "${name}" needs a non-empty "description".`);
  const requestRaw = record.request;
  if (!requestRaw || typeof requestRaw !== "object" || Array.isArray(requestRaw)) {
    throw new InstallError(`Tool manifest "${name}" needs a "request" object.`);
  }
  const request = requestRaw;
  const url = typeof request.url === "string" ? request.url.trim() : "";
  if (!url) throw new InstallError(`Tool manifest "${name}" needs "request.url".`);
  const method = typeof request.method === "string" && request.method.trim() ? request.method.trim().toUpperCase() : "GET";
  if (!/^[A-Z]+$/.test(method)) throw new InstallError(`Tool manifest "${name}" has an invalid HTTP method.`);
  const stringMap = (value, label) => {
    if (value === void 0 || value === null) return void 0;
    if (typeof value !== "object" || Array.isArray(value)) throw new InstallError(`"${label}" must be an object of strings.`);
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry !== "string") throw new InstallError(`"${label}.${key}" must be a string.`);
      result[key] = entry;
    }
    return result;
  };
  const input2 = record.input && typeof record.input === "object" && !Array.isArray(record.input) ? record.input : { type: "object", properties: {}, additionalProperties: false };
  const normalizedInput = {
    type: "object",
    properties: input2.properties && typeof input2.properties === "object" && !Array.isArray(input2.properties) ? input2.properties : {},
    ...Array.isArray(input2.required) ? { required: input2.required.filter((v) => typeof v === "string") } : {},
    additionalProperties: input2.additionalProperties === true ? true : false
  };
  const manifest = {
    name,
    description,
    version: typeof record.version === "string" ? record.version : void 0,
    input: normalizedInput,
    request: {
      method,
      url,
      query: stringMap(request.query, "request.query"),
      headers: stringMap(request.headers, "request.headers"),
      body: request.body
    }
  };
  return manifest;
}
var TOOL_NAME_BLOCKLIST = [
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
  "read_mcp_resource"
];
function validateMcpManifest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InstallError("MCP manifest must be a JSON object.");
  const record = raw;
  const url = typeof record.url === "string" ? record.url.trim() : "";
  if (!/^https?:\/\//i.test(url)) throw new InstallError('MCP manifest needs an absolute http(s) "url".');
  const name = typeof record.name === "string" ? record.name.trim().toLowerCase() : suggestMcpName(url);
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) {
    throw new InstallError('MCP server "name" must be lowercase letters, digits, "_" or "-".');
  }
  const headers = record.headers && typeof record.headers === "object" && !Array.isArray(record.headers) ? Object.fromEntries(
    Object.entries(record.headers).filter(
      (entry) => typeof entry[1] === "string"
    )
  ) : void 0;
  return { name, url, headers: headers && Object.keys(headers).length ? headers : void 0 };
}
function looksLikeJson(text3) {
  const trimmed = text3.trimStart();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}
function detectJson(json, url, finalUrl) {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new InstallError("JSON source is neither a skill catalog, tool manifest, MCP manifest nor agent bundle.");
  }
  const record = json;
  if (record.format === BUNDLE_FORMAT) {
    return { kind: "bundle", bundle: json, url: finalUrl };
  }
  if (Array.isArray(record.skills)) {
    return { kind: "skill-catalog", catalog: parseCatalog(json, finalUrl || url) };
  }
  if (record.kind === "mcp") {
    const manifest = validateMcpManifest(json);
    return { kind: "mcp", name: manifest.name, url: manifest.url, headers: manifest.headers, originUrl: finalUrl };
  }
  if (record.kind === "tool" || typeof record.name === "string" && record.request && typeof record.request === "object") {
    const manifest = validateToolManifest(json);
    return { kind: "tool", manifest, url: finalUrl };
  }
  throw new InstallError(
    "JSON source is not recognized. Expected a skill catalog (skills[]), tool manifest (name + request), MCP manifest (kind: mcp) or agent bundle."
  );
}
async function tryCatalogCandidate(urls) {
  for (const candidate of urls) {
    try {
      const fetched = await fetchURL(candidate);
      if (!fetched.ok) continue;
      let json;
      try {
        json = JSON.parse(fetched.text);
      } catch {
        continue;
      }
      if (json && typeof json === "object" && Array.isArray(json.skills)) {
        return parseCatalog(json, fetched.finalUrl || candidate);
      }
    } catch {
    }
  }
  return void 0;
}
async function detectSource(rawInput) {
  const input2 = rawInput.trim();
  if (!input2) throw new InstallError("Please enter a URL.");
  const command = parseSkillsCommand(input2);
  if (command) return detectSkillsCommand(command);
  if (/^(github:|git\+ssh:|git\+https:|npm:)/i.test(input2)) {
    return { kind: "plugin", spec: input2, url: input2 };
  }
  const normalized = normalizeHttpUrl(input2);
  if (!normalized) {
    throw new InstallError("Enter an http(s) URL, e.g. https://example.com/skills/index.json");
  }
  const url = rawGithubUrl(normalized);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new InstallError(`Not a valid URL: ${input2}`);
  }
  const pathname = parsed.pathname.toLowerCase();
  const pluginSpec = pluginSpecFromUrl(url);
  if (pluginSpec) return { kind: "plugin", spec: pluginSpec.spec, url };
  if (pathname.endsWith(".md")) {
    return { kind: "skill", skill: await buildDirectSkill(url) };
  }
  if (/\/mcp\/?$/.test(parsed.pathname) || pathname.endsWith("/sse")) {
    return { kind: "mcp", name: suggestMcpName(url), url, originUrl: url };
  }
  let fetched;
  try {
    fetched = await fetchURL(url);
  } catch (error) {
    const catalog2 = await tryCatalogCandidate([`${url.replace(/\/+$/, "")}/index.json`]);
    if (catalog2) return { kind: "skill-catalog", catalog: catalog2 };
    throw error;
  }
  const contentType = fetched.contentType.toLowerCase();
  if (contentType.includes("text/event-stream")) {
    return { kind: "mcp", name: suggestMcpName(url), url, originUrl: url };
  }
  if (fetched.ok) {
    const text3 = fetched.text.trim();
    if (looksLikeJson(text3)) {
      let json;
      try {
        json = JSON.parse(text3);
      } catch {
        throw new InstallError("URL returned invalid JSON.");
      }
      return detectJson(json, url, fetched.finalUrl);
    }
    if (text3.startsWith("---") && /(^|\n)description\s*:/.test(text3)) {
      return { kind: "skill", skill: await buildDirectSkill(url, fetched) };
    }
    const catalog2 = await tryCatalogCandidate([`${fetched.finalUrl.replace(/\/+$/, "")}/index.json`]);
    if (catalog2) return { kind: "skill-catalog", catalog: catalog2 };
    throw new InstallError("URL is not a recognized skill, tool manifest, MCP endpoint, plugin page or agent bundle.");
  }
  if (fetched.status === 401 || fetched.status === 403 || fetched.status === 405 || fetched.status === 406) {
    return { kind: "mcp", name: suggestMcpName(url), url, originUrl: url };
  }
  const catalog = await tryCatalogCandidate([`${url.replace(/\/+$/, "")}/index.json`]);
  if (catalog) return { kind: "skill-catalog", catalog };
  throw new InstallError(`URL returned HTTP ${fetched.status}. Could not recognize a skill, tool, MCP server or bundle.`);
}
function skillDirectory(skillId) {
  return path2.join(skillsDir(), skillId);
}
function skillDirectoryExists(skillId) {
  try {
    return fs2.statSync(skillDirectory(skillId)).isDirectory();
  } catch {
    return false;
  }
}
function writeSkillFiles(skillId, files) {
  const dir = skillDirectory(skillId);
  const resolvedDir = path2.resolve(dir);
  fs2.mkdirSync(resolvedDir, { recursive: true });
  for (const [rawRel, content] of Object.entries(files)) {
    const rel = normalizeRelative(rawRel);
    if (!rel) throw new InstallError(`Refusing to write unsafe skill path: ${rawRel}`);
    const target = path2.resolve(resolvedDir, rel);
    if (!target.startsWith(resolvedDir + path2.sep)) throw new InstallError(`Refusing to write outside skill directory: ${rawRel}`);
    fs2.mkdirSync(path2.dirname(target), { recursive: true });
    fs2.writeFileSync(target, content, { mode: 420 });
  }
}
function overwriteSkillFiles(skillId, files) {
  const dir = skillDirectory(skillId);
  const resolvedDir = path2.resolve(dir);
  if (!resolvedDir.startsWith(path2.resolve(skillsDir()) + path2.sep)) {
    throw new InstallError(`Refusing to overwrite skill outside the skills directory: ${skillId}`);
  }
  fs2.rmSync(resolvedDir, { recursive: true, force: true });
  writeSkillFiles(skillId, files);
}
function removeSkillDirectory(skillId) {
  const dir = path2.resolve(skillDirectory(skillId));
  if (!dir.startsWith(path2.resolve(skillsDir()) + path2.sep)) return;
  fs2.rmSync(dir, { recursive: true, force: true });
}
function readSkillDirectory(skillId) {
  const dir = skillDirectory(skillId);
  const files = {};
  const walk = (current, prefix) => {
    let entries;
    try {
      entries = fs2.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".DS_Store" || entry.name === "node_modules") continue;
      const full = path2.join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) {
        try {
          files[rel] = fs2.readFileSync(full, "utf8");
        } catch {
        }
      }
    }
  };
  walk(dir, "");
  return files;
}
function resourceIdForSkill(skillId) {
  return `skill:${skillId}`;
}
function upsertSkillResource(state, skill, options = {}) {
  const skillId = options.existingSkillId ?? skill.skillId;
  const existingResourceId = resourceIdForSkill(skillId);
  const existing = state.resources[existingResourceId];
  if (skillDirectoryExists(skillId) && !existing && !options.overwrite) {
    throw new InstallError(
      `A skill with id "${skillId}" already exists in ${skillsDir()} and is not managed by Orchestrator. Choose another source or remove it manually.`
    );
  }
  overwriteSkillFiles(skillId, skill.files);
  const now = nowIso();
  const resource = {
    id: existingResourceId,
    kind: "skill",
    name: skill.name,
    description: skill.description,
    version: skill.version,
    originUrl: skill.originUrl ?? existing?.originUrl,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    skillId,
    source: { ...skill.source, files: skill.source.files.filter((file) => file !== "SKILL.md") }
  };
  state.resources[resource.id] = resource;
  return resource;
}
function upsertToolResource(state, manifest, originUrl) {
  const id = `tool:${manifest.name}`;
  const existing = state.resources[id];
  const now = nowIso();
  const resource = {
    id,
    kind: "tool",
    name: manifest.name,
    description: manifest.description,
    version: manifest.version,
    originUrl: originUrl ?? existing?.originUrl,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    manifest
  };
  state.resources[id] = resource;
  return resource;
}
function upsertMcpResource(state, input2) {
  const id = `mcp:${input2.name}`;
  const existing = state.resources[id];
  const now = nowIso();
  const resource = {
    id,
    kind: "mcp",
    name: input2.name,
    description: existing?.description ?? `Remote MCP server at ${input2.url}`,
    originUrl: input2.originUrl ?? existing?.originUrl ?? input2.url,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    url: input2.url,
    headers: input2.headers && Object.keys(input2.headers).length ? input2.headers : void 0
  };
  state.resources[id] = resource;
  return resource;
}
function upsertPluginResource(state, input2) {
  const id = `plugin:${input2.spec}`;
  const existing = state.resources[id];
  const now = nowIso();
  const resource = {
    id,
    kind: "plugin",
    name: input2.spec,
    description: existing?.description ?? `OpenCode plugin ${input2.spec}`,
    originUrl: input2.url ?? existing?.originUrl,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    spec: input2.spec,
    toolNames: input2.toolNames ?? existing?.toolNames ?? []
  };
  state.resources[id] = resource;
  return resource;
}
async function updateResourceInState(state, resourceId) {
  const resource = state.resources[resourceId];
  if (!resource) throw new InstallError(`Unknown resource: ${resourceId}`);
  const next = normalizeState(JSON.parse(JSON.stringify(state)));
  if (resource.kind === "skill") {
    if (!resource.skillId || !resource.source) throw new InstallError("Skill resource has no source to update from.");
    if (resource.source.type === "skill-catalog") {
      const { install } = await fetchCatalog(resource.source.url);
      const entryName = resource.source.entryName;
      const entry = install.entries.find((candidate) => candidate.name === entryName);
      if (!entry) throw new InstallError(`Skill "${entryName}" is no longer listed in ${resource.source.url}.`);
      if (resource.version !== void 0 && entry.version !== void 0 && String(entry.version) === resource.version) {
        next.resources[resourceId].updatedAt = nowIso();
        return { state: next, changed: false, message: `Already up to date (version ${resource.version}).` };
      }
      const skill2 = await buildCatalogSkill(install, entry);
      upsertSkillResource(next, skill2, { existingSkillId: resource.skillId, overwrite: true });
      return {
        state: next,
        changed: true,
        message: `Updated to version ${skill2.version ?? "latest"}.`
      };
    }
    const skill = await buildDirectSkill(resource.source.url);
    const merged = { ...skill, skillId: resource.skillId, originUrl: resource.originUrl ?? skill.originUrl, source: { ...skill.source, url: resource.source.url } };
    upsertSkillResource(next, merged, { existingSkillId: resource.skillId, overwrite: true });
    return {
      state: next,
      changed: true,
      message: `Updated${skill.version ? ` to version ${skill.version}` : ""}.`
    };
  }
  if (resource.kind === "tool") {
    if (!resource.originUrl) throw new InstallError("Tool resource has no manifest URL to update from.");
    const fetched = await fetchURL(resource.originUrl);
    if (!fetched.ok) throw new InstallError(`Could not fetch tool manifest (${fetched.status}).`);
    let json;
    try {
      json = JSON.parse(fetched.text);
    } catch {
      throw new InstallError("Tool manifest URL did not return valid JSON.");
    }
    const manifest = validateToolManifest(json);
    if (manifest.name !== resource.name) {
      throw new InstallError(`Manifest now uses name "${manifest.name}" instead of "${resource.name}". Remove and reinstall it.`);
    }
    upsertToolResource(next, manifest, fetched.finalUrl || resource.originUrl);
    return { state: next, changed: true, message: `Updated tool "${manifest.name}"${manifest.version ? ` to version ${manifest.version}` : ""}.` };
  }
  if (resource.kind === "mcp") {
    next.resources[resourceId].updatedAt = nowIso();
    return { state: next, changed: true, message: `MCP server "${resource.name}" re-applied.` };
  }
  throw new InstallError("Plugin updates are handled by the OpenCode plugin CLI.");
}

// src/shared/bundle.ts
var SHARE_PREFIX = "ocorch:v1:";
var SAFE_SKILL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
var SAFE_AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
function buildBundle(state, agentId) {
  const agent = state.agents[agentId];
  if (!agent) throw new InstallError(`Unknown agent: ${agentId}`);
  const libraries = agent.libraries.map((id) => state.libraries[id]).filter((library) => Boolean(library)).map((library) => ({ ...library, resourceIds: [...library.resourceIds] }));
  const resourceMap = /* @__PURE__ */ new Map();
  for (const resource of resolveAgentResources(agent, state)) if (!isLinked(resource)) resourceMap.set(resource.id, resource);
  const resources = [];
  for (const resource of resourceMap.values()) {
    const copy = JSON.parse(JSON.stringify(resource));
    if (resource.kind === "skill" && resource.skillId) {
      const files = readSkillDirectory(resource.skillId);
      if (!files["SKILL.md"]) {
        throw new InstallError(
          `Skill "${resource.name}" has no SKILL.md at ${path3.join("skills", resource.skillId)}. Fix it before sharing.`
        );
      }
      copy.skillFiles = files;
    }
    resources.push(copy);
  }
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt: nowIso(),
    agent: JSON.parse(JSON.stringify(agent)),
    libraries,
    resources
  };
}
function linkedNames(state, agentId) {
  const agent = state.agents[agentId];
  return agent ? resolveAgentResources(agent, state).filter(isLinked).map((resource) => resource.name) : [];
}
function validateBundle(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InstallError("Bundle must be a JSON object.");
  const record = raw;
  if (record.format !== BUNDLE_FORMAT) {
    throw new InstallError(`Not an orchestrator bundle (expected format "${BUNDLE_FORMAT}").`);
  }
  if (typeof record.version !== "number" || record.version > BUNDLE_VERSION) {
    throw new InstallError("This bundle was created by a newer orchestrator version.");
  }
  if (!record.agent || typeof record.agent !== "object" || Array.isArray(record.agent)) {
    throw new InstallError("Bundle has no agent definition.");
  }
  const agentRaw = record.agent;
  if (typeof agentRaw.id !== "string" || !SAFE_AGENT_ID.test(agentRaw.id)) {
    throw new InstallError("Bundle agent id is missing or invalid.");
  }
  const resources = [];
  if (!Array.isArray(record.resources)) throw new InstallError("Bundle has no resources array.");
  for (const rawResource of record.resources) {
    if (!rawResource || typeof rawResource !== "object" || Array.isArray(rawResource)) continue;
    const res = rawResource;
    const kind = res.kind;
    if (kind !== "skill" && kind !== "tool" && kind !== "mcp" && kind !== "plugin") continue;
    if (typeof res.id !== "string" || !res.id.startsWith(`${kind}:`)) {
      throw new InstallError(`Bundle resource has an invalid id for kind ${kind}.`);
    }
    if (isLinked({ id: res.id, kind })) continue;
    const resource = {
      ...res,
      installedAt: typeof res.installedAt === "string" ? res.installedAt : nowIso(),
      updatedAt: typeof res.updatedAt === "string" ? res.updatedAt : nowIso()
    };
    if (resource.kind === "skill") {
      if (typeof resource.skillId !== "string" || !SAFE_SKILL_ID.test(resource.skillId)) {
        throw new InstallError(`Bundle skill "${String(res.name ?? res.id)}" has an invalid skill id.`);
      }
      if (resource.skillFiles && (typeof resource.skillFiles !== "object" || Array.isArray(resource.skillFiles))) {
        throw new InstallError(`Bundle skill "${resource.skillId}" has invalid files.`);
      }
      if (resource.skillFiles) {
        let hasMain = false;
        for (const [file, content] of Object.entries(resource.skillFiles)) {
          if (typeof content !== "string") throw new InstallError(`Bundle skill "${resource.skillId}" has non-text file content.`);
          const normalized = file.replace(/\\/g, "/");
          if (normalized.startsWith("/") || normalized.split("/").some((part) => part === ".." || part === "" || part === ".")) {
            throw new InstallError(`Bundle skill "${resource.skillId}" contains an unsafe file path: ${file}`);
          }
          if (normalized === "SKILL.md") hasMain = true;
        }
        if (!hasMain) throw new InstallError(`Bundle skill "${resource.skillId}" is missing SKILL.md.`);
      }
    }
    if (resource.kind === "tool") {
      if (!resource.manifest || typeof resource.manifest !== "object") {
        throw new InstallError(`Bundle tool "${resource.id}" has no manifest.`);
      }
    }
    if (resource.kind === "mcp") {
      if (typeof resource.url !== "string" || !/^https?:\/\//i.test(resource.url)) {
        throw new InstallError(`Bundle MCP server "${resource.id}" has no valid URL.`);
      }
    }
    if (resource.kind === "plugin" && typeof resource.spec !== "string") {
      throw new InstallError(`Bundle plugin "${resource.id}" has no package spec.`);
    }
    resources.push(resource);
  }
  const libraries = [];
  if (Array.isArray(record.libraries)) {
    for (const rawLibrary of record.libraries) {
      if (!rawLibrary || typeof rawLibrary !== "object" || Array.isArray(rawLibrary)) continue;
      const lib = rawLibrary;
      if (typeof lib.id !== "string" || !lib.id.trim()) continue;
      libraries.push({
        id: slugify(lib.id, "library"),
        name: typeof lib.name === "string" && lib.name ? lib.name : lib.id,
        description: typeof lib.description === "string" ? lib.description : "",
        resourceIds: Array.isArray(lib.resourceIds) ? lib.resourceIds.filter((value) => typeof value === "string") : [],
        createdAt: typeof lib.createdAt === "string" ? lib.createdAt : nowIso(),
        updatedAt: typeof lib.updatedAt === "string" ? lib.updatedAt : nowIso()
      });
    }
  }
  const agent = {
    id: agentRaw.id,
    name: typeof agentRaw.name === "string" && agentRaw.name.trim() ? agentRaw.name : agentRaw.id,
    description: typeof agentRaw.description === "string" ? agentRaw.description : "",
    mode: agentRaw.mode === "subagent" || agentRaw.mode === "all" || agentRaw.mode === "primary" ? agentRaw.mode : "primary",
    system: typeof agentRaw.system === "string" ? agentRaw.system : "",
    model: typeof agentRaw.model === "string" && agentRaw.model.trim() ? agentRaw.model.trim() : void 0,
    color: typeof agentRaw.color === "string" && agentRaw.color.trim() ? agentRaw.color.trim() : void 0,
    steps: typeof agentRaw.steps === "number" && agentRaw.steps > 0 ? Math.floor(agentRaw.steps) : void 0,
    hidden: agentRaw.hidden === true ? true : void 0,
    attached: Array.isArray(agentRaw.attached) ? agentRaw.attached.filter((value) => typeof value === "string") : [],
    libraries: Array.isArray(agentRaw.libraries) ? agentRaw.libraries.filter((value) => typeof value === "string") : [],
    createdAt: typeof agentRaw.createdAt === "string" ? agentRaw.createdAt : nowIso(),
    updatedAt: typeof agentRaw.updatedAt === "string" ? agentRaw.updatedAt : nowIso()
  };
  return {
    format: BUNDLE_FORMAT,
    version: record.version,
    exportedAt: typeof record.exportedAt === "string" ? record.exportedAt : nowIso(),
    agent,
    libraries,
    resources,
    ...Array.isArray(record.claudePlugins) ? { claudePlugins: record.claudePlugins.filter((value) => typeof value === "string") } : {}
  };
}
function encodeShareCode(bundle) {
  const json = JSON.stringify(bundle);
  const compressed = gzipSync(Buffer.from(json, "utf8"), { level: 9 });
  return `${SHARE_PREFIX}${compressed.toString("base64url")}`;
}
function parseBundleText(text3) {
  const value = text3.trim();
  if (!value) throw new InstallError("Empty bundle input.");
  if (value.startsWith("ocorch:")) {
    const prefixMatch = value.match(/^ocorch:v(\d+):(.+)$/s);
    if (!prefixMatch) throw new InstallError("Invalid share code.");
    if (prefixMatch[1] !== "1") throw new InstallError(`Unsupported share code version: v${prefixMatch[1]}`);
    try {
      const decoded = Buffer.from(prefixMatch[2].trim(), "base64url");
      const json = gunzipSync(decoded).toString("utf8");
      return validateBundle(JSON.parse(json));
    } catch (error) {
      if (error instanceof InstallError) throw error;
      throw new InstallError("Share code could not be decoded. It may be truncated or corrupted.");
    }
  }
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new InstallError("Input is not a valid share code or bundle JSON.");
  }
  return validateBundle(parsed);
}
function saveBundleFile(bundle) {
  const dir = sharesDir();
  fs3.mkdirSync(dir, { recursive: true });
  const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
  const base = `${slugify(bundle.agent.id, "agent")}-${stamp}`;
  const file = path3.join(dir, `${base}.ocorch.json`);
  fs3.writeFileSync(file, JSON.stringify(bundle, null, 2) + "\n", { mode: 384 });
  const codeFile = path3.join(dir, `${base}.ocorch.txt`);
  fs3.writeFileSync(codeFile, encodeShareCode(bundle) + "\n", { mode: 384 });
  return { file, codeFile };
}
function findImportConflicts(state, bundle) {
  const conflicts = [];
  if (state.agents[bundle.agent.id]) conflicts.push(`agent "${bundle.agent.id}"`);
  for (const resource of bundle.resources) {
    if (state.resources[resource.id]) conflicts.push(`${resource.kind} "${resource.name}"`);
    else if (resource.kind === "skill" && resource.skillId && skillDirectoryExists(resource.skillId)) {
      conflicts.push(`existing skill folder "${resource.skillId}"`);
    }
  }
  for (const library of bundle.libraries) {
    if (state.libraries[library.id]) conflicts.push(`library "${library.name}"`);
  }
  return conflicts;
}
function applyBundle(state, bundle, options = {}) {
  const next = JSON.parse(JSON.stringify(state));
  const now = nowIso();
  const pluginSpecs = [];
  for (const resource of bundle.resources) {
    const { skillFiles, ...plain } = resource;
    if (next.resources[resource.id] && !options.overwrite) {
    }
    const record = {
      ...plain,
      installedAt: next.resources[resource.id]?.installedAt ?? now,
      updatedAt: now
    };
    if (record.kind === "skill" && record.skillId) {
      const existing = next.resources[record.id];
      const dirExists = skillDirectoryExists(record.skillId);
      if (dirExists && !existing && !options.overwrite) {
        throw new InstallError(`Skill folder "${record.skillId}" already exists and is not managed. Re-run and confirm overwrite.`);
      }
      if (skillFiles) {
        overwriteSkillFiles(record.skillId, skillFiles);
      } else if (!dirExists) {
        throw new InstallError(`Bundle has no files for skill "${record.name}".`);
      }
    }
    next.resources[record.id] = record;
    if (record.kind === "plugin" && record.spec) pluginSpecs.push(record.spec);
  }
  for (const library of bundle.libraries) {
    const id = slugify(library.id, "library");
    const resourceIds = library.resourceIds.filter((resourceId) => Boolean(next.resources[resourceId]));
    next.libraries[id] = {
      ...library,
      id,
      resourceIds,
      createdAt: next.libraries[id]?.createdAt ?? now,
      updatedAt: now
    };
  }
  const attached = bundle.agent.attached.filter((id) => Boolean(next.resources[id]));
  const libraries = bundle.agent.libraries.map((id) => slugify(id, "library")).filter((id) => Boolean(next.libraries[id]));
  next.agents[bundle.agent.id] = {
    ...bundle.agent,
    attached,
    libraries,
    createdAt: next.agents[bundle.agent.id]?.createdAt ?? now,
    updatedAt: now
  };
  return {
    state: next,
    agentId: bundle.agent.id,
    resources: bundle.resources.length,
    libraries: bundle.libraries.length,
    pluginSpecs: Array.from(new Set(pluginSpecs))
  };
}
function copyToClipboard(text3) {
  const attempts = process.platform === "darwin" ? [{ command: "pbcopy", args: [] }] : process.platform === "win32" ? [{ command: "clip", args: [] }] : [
    { command: "wl-copy", args: [] },
    { command: "xclip", args: ["-selection", "clipboard"] },
    { command: "xsel", args: ["--clipboard", "--input"] }
  ];
  for (const attempt of attempts) {
    try {
      const result = spawnSync(attempt.command, attempt.args, { input: text3, timeout: 3e3 });
      if (result.status === 0) return true;
    } catch {
    }
  }
  return false;
}

// src/shared/cleanup.ts
import fs4 from "node:fs";
import path4 from "node:path";
function cleanupProgressPath() {
  return path4.join(orchestratorDir(), "setup.json");
}
function emptyCleanupProgress() {
  return { version: 1, completed: false, kept: [], deleted: [] };
}
function loadCleanupProgress() {
  try {
    const raw = JSON.parse(fs4.readFileSync(cleanupProgressPath(), "utf8"));
    if (!raw || typeof raw !== "object") return emptyCleanupProgress();
    return {
      version: 1,
      completed: raw.completed === true,
      kept: Array.isArray(raw.kept) ? raw.kept.filter((value) => typeof value === "string") : [],
      deleted: Array.isArray(raw.deleted) ? raw.deleted.filter((value) => typeof value === "string") : [],
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : void 0,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : void 0,
      completedAt: typeof raw.completedAt === "string" ? raw.completedAt : void 0
    };
  } catch {
    return emptyCleanupProgress();
  }
}
function saveCleanupProgress(progress) {
  const dir = orchestratorDir();
  fs4.mkdirSync(dir, { recursive: true });
  const next = {
    ...progress,
    version: 1,
    kept: Array.from(new Set(progress.kept)),
    deleted: Array.from(new Set(progress.deleted)),
    createdAt: progress.createdAt ?? nowIso(),
    updatedAt: nowIso()
  };
  const target = cleanupProgressPath();
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs4.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 384 });
  fs4.renameSync(tmp, target);
  return next;
}

// src/shared/http-tool.ts
var MAX_TOOL_OUTPUT = 4e4;
function readPath(input2, key) {
  let current = input2;
  for (const part of key.split(".")) {
    if (current === null || current === void 0) return void 0;
    if (typeof current !== "object") return void 0;
    const record = current;
    if (part in record) current = record[part];
    else return void 0;
  }
  return current;
}
function stringifyValue(value) {
  if (value === null || value === void 0) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return JSON.stringify(value);
}
function interpolate(template, input2) {
  return template.replace(/\{\{\s*([A-Za-z0-9_.\-\[\]]+)\s*\}\}/g, (_match, key) => {
    const normalized = key.replace(/\[(\d+)\]/g, ".$1");
    return stringifyValue(readPath(input2, normalized));
  });
}
function deepInterpolate(value, input2) {
  if (typeof value === "string") return interpolate(value, input2);
  if (Array.isArray(value)) return value.map((entry) => deepInterpolate(entry, input2));
  if (value && typeof value === "object") {
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = deepInterpolate(entry, input2);
    }
    return result;
  }
  return value;
}
async function executeHttpTool(manifest, input2, context) {
  const request = manifest.request;
  const method = (request.method ?? "GET").toUpperCase();
  let url;
  try {
    url = new URL(interpolate(request.url, input2));
  } catch {
    throw new Error(`Invalid request URL in tool "${manifest.name}": ${request.url}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Tool "${manifest.name}" only supports http(s) request URLs.`);
  }
  if (request.query) {
    for (const [key, template] of Object.entries(request.query)) {
      url.searchParams.set(key, interpolate(String(template), input2));
    }
  }
  const headers = {};
  for (const [key, template] of Object.entries(request.headers ?? {})) {
    headers[key] = interpolate(String(template), input2);
  }
  let body;
  if (request.body !== void 0 && method !== "GET" && method !== "HEAD") {
    const value = deepInterpolate(request.body, input2);
    if (typeof value === "string") {
      body = value;
    } else {
      body = JSON.stringify(value);
      if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
        headers["content-type"] = "application/json";
      }
    }
  }
  await context.progress?.({ status: `${method} ${url.host}` });
  const response = await fetch(url, {
    method,
    headers,
    body,
    signal: context.signal
  });
  const raw = await response.text();
  if (!response.ok) {
    const snippet = raw.length > 500 ? `${raw.slice(0, 500)}\u2026` : raw;
    throw new Error(`HTTP ${response.status} ${response.statusText}${snippet ? `: ${snippet}` : ""}`);
  }
  let content = raw;
  try {
    content = JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
  }
  if (content.length > MAX_TOOL_OUTPUT) {
    content = `${content.slice(0, MAX_TOOL_OUTPUT)}
\u2026 [truncated]`;
  }
  return {
    content: content || "(empty response)",
    metadata: { status: response.status, url: url.toString() }
  };
}

// src/shared/ops.ts
var OpError = class extends Error {
};
var AGENT_ID_PATTERN = /^[a-z][a-z0-9_-]{1,47}$/;
function validateAgentId(id, state, ignoreExisting = false) {
  const value = id.trim().toLowerCase();
  if (!AGENT_ID_PATTERN.test(value)) {
    throw new OpError('Agent id must be 2-48 characters: lowercase letters, digits, "_" or "-", starting with a letter.');
  }
  if (RESERVED_AGENT_IDS.has(value)) {
    throw new OpError(`Agent id "${value}" is reserved by OpenCode's built-in agents.`);
  }
  if (!ignoreExisting && state.agents[value]) {
    throw new OpError(`An agent with id "${value}" already exists.`);
  }
  return value;
}
function uniquifyAgentId(base, state) {
  let candidate = slugify(base, "agent").replace(/^[^a-z]+/, "") || "agent";
  if (candidate.length < 2) candidate = `${candidate}-agent`;
  candidate = candidate.slice(0, 44);
  if (!RESERVED_AGENT_IDS.has(candidate) && !state.agents[candidate]) return candidate;
  for (let index = 2; index < 1e3; index += 1) {
    const next = `${candidate.slice(0, 45)}-${index}`;
    if (!RESERVED_AGENT_IDS.has(next) && !state.agents[next]) return next;
  }
  throw new OpError("Could not generate a free agent id.");
}
function createAgent(state, input2) {
  const name = input2.name.trim();
  if (!name) throw new OpError("Agent name must not be empty.");
  const id = input2.id ? validateAgentId(input2.id, state) : uniquifyAgentId(name, state);
  const now = nowIso();
  const agent = {
    id,
    name: name.slice(0, 80),
    description: (input2.description ?? "").trim(),
    mode: input2.mode ?? "primary",
    system: input2.system ?? "",
    model: input2.model?.trim() || void 0,
    attached: [],
    libraries: [],
    createdAt: now,
    updatedAt: now
  };
  state.agents[id] = agent;
  return agent;
}
function updateAgent(state, id, patch) {
  const agent = state.agents[id];
  if (!agent) throw new OpError(`Unknown agent: ${id}`);
  if (patch.name !== void 0) {
    const name = patch.name.trim();
    if (!name) throw new OpError("Agent name must not be empty.");
    agent.name = name.slice(0, 80);
  }
  if (patch.description !== void 0) agent.description = patch.description.trim();
  if (patch.mode !== void 0) agent.mode = patch.mode;
  if (patch.system !== void 0) agent.system = patch.system;
  if (patch.model !== void 0) agent.model = patch.model.trim() || void 0;
  if (patch.color !== void 0) agent.color = patch.color.trim() || void 0;
  if (patch.steps !== void 0) agent.steps = patch.steps > 0 ? Math.floor(patch.steps) : void 0;
  if (patch.hidden !== void 0) agent.hidden = patch.hidden ? true : void 0;
  agent.updatedAt = nowIso();
  return agent;
}
function deleteAgent(state, id) {
  if (!state.agents[id]) return false;
  delete state.agents[id];
  return true;
}
function attachToAgent(state, agentId, resourceId) {
  const agent = state.agents[agentId];
  if (!agent) throw new OpError(`Unknown agent: ${agentId}`);
  if (!state.resources[resourceId]) throw new OpError(`Unknown building block: ${resourceId}`);
  if (agent.attached.includes(resourceId)) return false;
  agent.attached.push(resourceId);
  agent.updatedAt = nowIso();
  return true;
}
function detachFromAgent(state, agentId, resourceId) {
  const agent = state.agents[agentId];
  if (!agent) throw new OpError(`Unknown agent: ${agentId}`);
  const before = agent.attached.length;
  agent.attached = agent.attached.filter((id) => id !== resourceId);
  if (agent.attached.length === before) return false;
  agent.updatedAt = nowIso();
  return true;
}
function attachLibraryToAgent(state, agentId, libraryId) {
  const agent = state.agents[agentId];
  if (!agent) throw new OpError(`Unknown agent: ${agentId}`);
  if (!state.libraries[libraryId]) throw new OpError(`Unknown library: ${libraryId}`);
  if (agent.libraries.includes(libraryId)) return false;
  agent.libraries.push(libraryId);
  agent.updatedAt = nowIso();
  return true;
}
function detachLibraryFromAgent(state, agentId, libraryId) {
  const agent = state.agents[agentId];
  if (!agent) throw new OpError(`Unknown agent: ${agentId}`);
  const before = agent.libraries.length;
  agent.libraries = agent.libraries.filter((id) => id !== libraryId);
  if (agent.libraries.length === before) return false;
  agent.updatedAt = nowIso();
  return true;
}
function createLibrary(state, name, description = "") {
  const trimmed = name.trim();
  if (!trimmed) throw new OpError("Library name must not be empty.");
  const base = slugify(trimmed, "library");
  let id = base;
  for (let index = 2; state.libraries[id]; index += 1) id = `${base}-${index}`;
  const now = nowIso();
  const library = {
    id,
    name: trimmed.slice(0, 80),
    description: description.trim(),
    resourceIds: [],
    createdAt: now,
    updatedAt: now
  };
  state.libraries[id] = library;
  return library;
}
function updateLibrary(state, id, patch) {
  const library = state.libraries[id];
  if (!library) throw new OpError(`Unknown library: ${id}`);
  if (patch.name !== void 0) {
    const name = patch.name.trim();
    if (!name) throw new OpError("Library name must not be empty.");
    library.name = name.slice(0, 80);
  }
  if (patch.description !== void 0) library.description = patch.description.trim();
  library.updatedAt = nowIso();
  return library;
}
function deleteLibrary(state, id) {
  if (!state.libraries[id]) return false;
  delete state.libraries[id];
  for (const agent of Object.values(state.agents)) {
    if (agent.libraries.includes(id)) {
      agent.libraries = agent.libraries.filter((libraryId) => libraryId !== id);
      agent.updatedAt = nowIso();
    }
  }
  return true;
}
function addResourceToLibrary(state, libraryId, resourceId) {
  const library = state.libraries[libraryId];
  if (!library) throw new OpError(`Unknown library: ${libraryId}`);
  if (!state.resources[resourceId]) throw new OpError(`Unknown building block: ${resourceId}`);
  if (library.resourceIds.includes(resourceId)) return false;
  library.resourceIds.push(resourceId);
  library.updatedAt = nowIso();
  return true;
}
function removeResourceFromLibrary(state, libraryId, resourceId) {
  const library = state.libraries[libraryId];
  if (!library) throw new OpError(`Unknown library: ${libraryId}`);
  const before = library.resourceIds.length;
  library.resourceIds = library.resourceIds.filter((id) => id !== resourceId);
  if (library.resourceIds.length === before) return false;
  library.updatedAt = nowIso();
  return true;
}
function removeResource(state, resourceId) {
  const resource = state.resources[resourceId];
  if (!resource) return { removed: false, detachedFromAgents: 0, removedFromLibraries: 0 };
  let detachedFromAgents = 0;
  for (const agent of Object.values(state.agents)) {
    const before = agent.attached.length;
    agent.attached = agent.attached.filter((id) => id !== resourceId);
    if (agent.attached.length !== before) {
      detachedFromAgents += 1;
      agent.updatedAt = nowIso();
    }
  }
  let removedFromLibraries = 0;
  for (const library of Object.values(state.libraries)) {
    const before = library.resourceIds.length;
    library.resourceIds = library.resourceIds.filter((id) => id !== resourceId);
    if (library.resourceIds.length !== before) {
      removedFromLibraries += 1;
      library.updatedAt = nowIso();
    }
  }
  if (resource.kind === "skill" && resource.skillId) {
    const shared = Object.values(state.resources).some(
      (other) => other.id !== resourceId && other.kind === "skill" && !isLinked(other) && other.skillId === resource.skillId
    );
    if (!shared) {
      try {
        removeSkillDirectory(resource.skillId);
      } catch {
      }
    }
  }
  delete state.resources[resourceId];
  return { removed: true, detachedFromAgents, removedFromLibraries };
}
function agentsUsingResource(state, resourceId) {
  return Object.values(state.agents).filter((agent) => {
    if (agent.attached.includes(resourceId)) return true;
    return agent.libraries.some((libraryId) => state.libraries[libraryId]?.resourceIds.includes(resourceId));
  }).sort((a, b) => a.name.localeCompare(b.name));
}
function agentsUsingLibrary(state, libraryId) {
  return Object.values(state.agents).filter((agent) => agent.libraries.includes(libraryId)).sort((a, b) => a.name.localeCompare(b.name));
}
function setPluginToolNames(state, resourceId, toolNames) {
  const resource = state.resources[resourceId];
  if (!resource || resource.kind !== "plugin") throw new OpError("Not a plugin resource.");
  const unique = Array.from(new Set(toolNames.map((name) => name.trim()).filter(Boolean)));
  resource.toolNames = unique;
  resource.updatedAt = nowIso();
}
function setMcpDetails(state, resourceId, patch) {
  const resource = state.resources[resourceId];
  if (!resource || resource.kind !== "mcp") throw new OpError("Not an MCP server resource.");
  if (patch.description !== void 0) resource.description = patch.description.trim();
  if (patch.url !== void 0) {
    const url = patch.url.trim();
    if (!/^https?:\/\//i.test(url)) throw new OpError("MCP URL must start with http:// or https://");
    resource.url = url;
  }
  if (patch.headers !== void 0) resource.headers = Object.keys(patch.headers).length ? patch.headers : void 0;
  resource.updatedAt = nowIso();
}
function setToolDescription(state, resourceId, description) {
  const resource = state.resources[resourceId];
  if (!resource || resource.kind !== "tool" || !resource.manifest) throw new OpError("Not a tool resource.");
  const trimmed = description.trim();
  if (!trimmed) throw new OpError("Tool description must not be empty.");
  resource.description = trimmed;
  resource.manifest = { ...resource.manifest, description: trimmed };
  resource.updatedAt = nowIso();
}
function parseHeadersInput(input2) {
  const result = {};
  for (const part of input2.split(/[\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const index = trimmed.indexOf(":");
    if (index <= 0) throw new OpError(`Header must look like "Name: value": ${trimmed}`);
    result[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return result;
}

// src/claude/agents.ts
import fs6 from "node:fs";
import path6 from "node:path";

// src/claude/host.ts
import { spawnSync as spawnSync2 } from "node:child_process";
import fs5 from "node:fs";
import os2 from "node:os";
import path5 from "node:path";
var HostError = class extends Error {
};
function claudeDir() {
  return process.env.CLAUDE_CONFIG_DIR?.trim() || path5.join(os2.homedir(), ".claude");
}
function claudeJsonPath() {
  const custom = process.env.CLAUDE_CONFIG_DIR?.trim();
  return custom ? path5.join(custom, ".claude.json") : path5.join(os2.homedir(), ".claude.json");
}
function agentsDir() {
  return path5.join(claudeDir(), "agents");
}
function useClaudeHost() {
  setHostPaths({
    orchestratorDir: path5.join(claudeDir(), "orchestrator"),
    skillsDir: path5.join(claudeDir(), "skills")
  });
}
function runClaude(args, options = {}) {
  const result = spawnSync2(process.env.ORCHESTRATOR_CLAUDE_BIN || "claude", args, {
    encoding: "utf8",
    input: options.input,
    cwd: options.cwd,
    timeout: 18e4,
    maxBuffer: 32 * 1024 * 1024
  });
  if (result.error) throw new HostError(`Could not run claude ${args.slice(0, 2).join(" ")}: ${result.error.message}`);
  if (result.status !== 0) {
    const reason = (result.stderr || result.stdout || "").trim().slice(0, 600);
    throw new HostError(`claude ${args.slice(0, 2).join(" ")} failed: ${reason || `exit code ${result.status}`}`);
  }
  return result.stdout;
}
function writeAtomic(file, content, mode = 384) {
  fs5.mkdirSync(path5.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs5.writeFileSync(tmp, content, { mode });
  fs5.renameSync(tmp, file);
}
function readText(file) {
  try {
    return fs5.readFileSync(file, "utf8");
  } catch {
    return void 0;
  }
}
function readJson(file) {
  const text3 = readText(file);
  if (text3 === void 0) return void 0;
  try {
    return JSON.parse(text3);
  } catch {
    return void 0;
  }
}

// src/claude/agents.ts
var PLUGIN_NAME = "orchestrator";
var MARKER = "# managed-by: opencode-orchestrator (edit with /orchestrator, changes here are overwritten)";
var BASE_TOOLS = [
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
  "Agent"
];
var COLORS = /* @__PURE__ */ new Set(["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"]);
var EFFORTS = /* @__PURE__ */ new Set(["low", "medium", "high", "xhigh", "max"]);
var RESERVED = /* @__PURE__ */ new Set(["claude", "general-purpose", "statusline-setup", "claude-code-guide", "web-fetch"]);
function assertFreeAgentId(id) {
  if (RESERVED.has(id)) throw new HostError(`Agent id "${id}" is used by a built-in Claude Code agent.`);
  const text3 = readText(agentFile(id));
  if (text3 !== void 0 && !isManaged(text3)) {
    throw new HostError(`${agentFile(id)} already exists and is not managed by Orchestrator. Choose another id.`);
  }
}
function agentFile(id) {
  return path6.join(agentsDir(), `${id}.md`);
}
function isManaged(text3) {
  return text3.includes(`
${MARKER}
`);
}
function claudeModel(model) {
  let value = model?.trim();
  if (!value) return {};
  let effort;
  const hash = value.lastIndexOf("#");
  if (hash > 0) {
    const variant = value.slice(hash + 1);
    if (EFFORTS.has(variant)) effort = variant;
    value = value.slice(0, hash);
  }
  if (value.startsWith("anthropic/")) value = value.slice("anthropic/".length);
  if (value.includes("/")) return { isForeign: true };
  return { model: value, effort };
}
function portableModel(model) {
  const value = model?.trim();
  if (!value) return void 0;
  if (value.includes("/")) return value;
  return value.startsWith("claude-") ? `anthropic/${value}` : void 0;
}
function agentTools(agent, state) {
  const extra = [];
  const skills = [];
  for (const resource of resolveAgentResources(agent, state)) {
    const skill = skillName(resource);
    if (skill) skills.push(skill);
    else if (resource.kind === "mcp") extra.push(`mcp__${normalizeMcpToolPart(resource.name)}__*`);
    else if (resource.kind === "tool" && resource.manifest) extra.push(`mcp__${PLUGIN_NAME}__${resource.manifest.name}`);
    else if (resource.kind === "plugin" || resource.kind === "tool") extra.push(...resource.toolNames ?? []);
  }
  if (extra.length) extra.unshift("ToolSearch");
  return { tools: Array.from(/* @__PURE__ */ new Set([...BASE_TOOLS, ...extra])), skills: Array.from(new Set(skills)) };
}
function renderAgent(agent, state) {
  const { tools, skills } = agentTools(agent, state);
  const { model, effort } = claudeModel(agent.model);
  const lines = [
    "---",
    `name: ${agent.id}`,
    MARKER,
    `description: ${JSON.stringify(agent.description || agent.name)}`,
    "tools:",
    ...tools.map((tool) => `  - ${JSON.stringify(tool)}`)
  ];
  if (skills.length) lines.push("skills:", ...skills.map((skill) => `  - ${JSON.stringify(skill)}`));
  if (model) lines.push(`model: ${JSON.stringify(model)}`);
  if (effort) lines.push(`effort: ${effort}`);
  if (agent.steps) lines.push(`maxTurns: ${agent.steps}`);
  if (agent.color && COLORS.has(agent.color)) lines.push(`color: ${agent.color}`);
  return `${lines.join("\n")}
---

${agent.system.trim() || `You are ${agent.name}.`}
`;
}
function syncAgents(state) {
  for (const agent of Object.values(state.agents)) {
    const text3 = readText(agentFile(agent.id));
    if (text3 !== void 0 && !isManaged(text3)) continue;
    const next = renderAgent(agent, state);
    if (next !== text3) writeAtomic(agentFile(agent.id), next, 420);
  }
  let names2 = [];
  try {
    names2 = fs6.readdirSync(agentsDir());
  } catch {
    return;
  }
  for (const name of names2) {
    if (!name.endsWith(".md") || state.agents[name.slice(0, -3)]) continue;
    const file = path6.join(agentsDir(), name);
    const text3 = readText(file);
    if (text3 !== void 0 && isManaged(text3)) fs6.rmSync(file);
  }
}

// src/claude/existing.ts
import fs7 from "node:fs";
import path8 from "node:path";

// src/shared/existing.ts
import os3 from "node:os";
import path7 from "node:path";
function isObj(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function prettyPath(target) {
  const home = os3.homedir();
  const normalized = path7.normalize(target);
  if (normalized === home) return "~";
  if (normalized.startsWith(home + path7.sep)) return `~${normalized.slice(home.length)}`;
  return normalized;
}
function stripYamlInlineComment(text3) {
  let quote = null;
  for (let i = 0; i < text3.length; i += 1) {
    const ch = text3[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(text3[i - 1]))) {
      return text3.slice(0, i);
    }
  }
  return text3;
}
function tokenizeYaml(source) {
  const out = [];
  for (const rawLine of source.replace(/\r\n?/g, "\n").split("\n")) {
    const expanded = rawLine.replace(/\t/g, "  ");
    const trimmed = expanded.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = expanded.length - expanded.trimStart().length;
    const text3 = stripYamlInlineComment(trimmed).trimEnd();
    if (!text3.trim()) continue;
    out.push({ indent, text: text3.trim(), raw: expanded });
  }
  return out;
}
function isSeqItem(text3) {
  return text3 === "-" || text3.startsWith("- ");
}
function findKeyColon(text3) {
  let quote = null;
  for (let i = 0; i < text3.length; i += 1) {
    const ch = text3[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ":" && (i === text3.length - 1 || /\s/.test(text3[i + 1]))) return i;
  }
  return -1;
}
function unquoteYaml(text3) {
  const s = text3.trim();
  if (s.length >= 2 && (s.startsWith('"') && s.endsWith('"') || s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}
function splitFlow(text3) {
  const parts = [];
  let current = "";
  let quote = null;
  let depth = 0;
  for (let i = 0; i < text3.length; i += 1) {
    const ch = text3[i];
    if (quote) {
      current += ch;
      if (quote === '"' && ch === "\\") {
        if (i + 1 < text3.length) {
          current += text3[i + 1];
          i += 1;
        }
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "[" || ch === "{") depth += 1;
    if (ch === "]" || ch === "}") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}
function parseYamlScalar(raw) {
  const s = raw.trim();
  if (!s) return null;
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  const lower = s.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  if (lower === "null" || s === "~") return null;
  if (/^-?(0|[1-9]\d*)$/.test(s)) return Number(s);
  if (/^-?(0|[1-9]\d*)\.\d+$/.test(s)) return Number(s);
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitFlow(inner).map((part) => parseYamlScalar(part));
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim();
    const result = {};
    if (!inner) return result;
    for (const part of splitFlow(inner)) {
      const idx = findKeyColon(part);
      if (idx < 0) continue;
      result[unquoteYaml(part.slice(0, idx))] = parseYamlScalar(part.slice(idx + 1));
    }
    return result;
  }
  return s;
}
function parseYamlDocument(source) {
  const lines = tokenizeYaml(source);
  let pos = 0;
  const eof = () => pos >= lines.length;
  const peek = () => lines[pos];
  function parseBlockScalar(indicator, keyIndent) {
    const folded = indicator.startsWith(">");
    const raw = [];
    let base;
    while (!eof() && peek().indent > keyIndent) {
      const line = lines[pos];
      pos += 1;
      if (base === void 0) base = line.indent;
      raw.push(" ".repeat(Math.max(0, line.indent - base)) + line.raw.trim());
    }
    const joined = folded ? raw.join(" ") : raw.join("\n");
    return indicator.includes("-") ? joined.replace(/\n+$/, "") : joined;
  }
  function valueAfter(rest, keyIndent) {
    if (rest.startsWith("|") || rest.startsWith(">")) {
      return parseBlockScalar(rest, keyIndent);
    }
    if (rest !== "") return parseYamlScalar(rest);
    if (eof()) return null;
    const next = peek();
    if (next.indent > keyIndent) return parseNode(next.indent);
    if (next.indent === keyIndent && isSeqItem(next.text)) return parseSeq(next.indent);
    return null;
  }
  function parseEntryInto(target, text3, keyIndent) {
    const idx = findKeyColon(text3);
    if (idx < 0) return;
    const key = unquoteYaml(text3.slice(0, idx));
    if (!key) return;
    const rest = text3.slice(idx + 1).trim();
    target[key] = valueAfter(rest, keyIndent);
  }
  function parseSeq(indent) {
    const out = [];
    while (!eof()) {
      const line = peek();
      if (line.indent !== indent || !isSeqItem(line.text)) break;
      const rest = line.text === "-" ? "" : line.text.slice(2).trimStart();
      const restCol = indent + (line.text.length - rest.length);
      pos += 1;
      if (!rest) {
        if (!eof() && peek().indent > indent) out.push(parseNode(peek().indent));
        else out.push(null);
        continue;
      }
      if (findKeyColon(rest) >= 0) {
        const item = {};
        parseEntryInto(item, rest, restCol);
        while (!eof() && peek().indent > indent) {
          const cont = peek();
          if (isSeqItem(cont.text) || findKeyColon(cont.text) < 0) break;
          pos += 1;
          parseEntryInto(item, cont.text, cont.indent);
        }
        out.push(item);
      } else {
        out.push(parseYamlScalar(rest));
      }
    }
    return out;
  }
  function parseMap(indent) {
    const out = {};
    while (!eof()) {
      const line = peek();
      if (line.indent !== indent || isSeqItem(line.text)) break;
      if (findKeyColon(line.text) < 0) {
        pos += 1;
        continue;
      }
      pos += 1;
      parseEntryInto(out, line.text, indent);
    }
    return out;
  }
  function parseNode(indent) {
    if (eof()) return null;
    const line = peek();
    if (line.indent < indent) return null;
    if (isSeqItem(line.text)) return parseSeq(line.indent);
    return parseMap(line.indent);
  }
  if (eof()) return {};
  if (isSeqItem(lines[0].text)) return parseSeq(lines[0].indent);
  return parseMap(lines[0].indent);
}
function parseFrontmatter2(text3) {
  const clean = text3.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = clean.split("\n");
  if (!lines.length || lines[0].trim() !== "---") return { data: {}, body: clean, hasFrontmatter: false };
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === "---" || trimmed === "...") {
      end = i;
      break;
    }
  }
  if (end < 0) return { data: {}, body: clean, hasFrontmatter: false };
  let data = {};
  try {
    const parsed = parseYamlDocument(lines.slice(1, end).join("\n"));
    if (isObj(parsed)) data = parsed;
  } catch {
    data = {};
  }
  return { data, body: lines.slice(end + 1).join("\n").replace(/^\n+/, ""), hasFrontmatter: true };
}

// src/claude/existing.ts
var MAX_PROMPT = 6e3;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function listDir(dir) {
  try {
    return fs7.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}
function isFile(file) {
  try {
    return fs7.statSync(file).isFile();
  } catch {
    return false;
  }
}
function markdownFiles(dir, prefix = "") {
  return listDir(dir).flatMap((entry) => {
    if (entry.name.startsWith(".")) return [];
    const rel = path8.join(prefix, entry.name);
    if (entry.isDirectory()) return markdownFiles(path8.join(dir, entry.name), rel);
    return entry.name.endsWith(".md") ? [rel] : [];
  });
}
function projectDirs(cwd) {
  const dirs = [];
  const user = path8.resolve(claudeDir());
  for (let dir = path8.resolve(cwd); ; dir = path8.dirname(dir)) {
    if (path8.join(dir, ".claude") !== user) dirs.push(dir);
    if (path8.dirname(dir) === dir) return dirs;
  }
}
function text(value) {
  if (Array.isArray(value)) return value.map(text).join(", ");
  if (isRecord(value)) return Object.keys(value).join(", ");
  return value === void 0 || value === null ? "" : String(value);
}
function scanMarkdown(kind, root, scope, delivery) {
  return markdownFiles(root).map((rel) => {
    const file = path8.join(root, rel);
    const raw = readText(file) ?? "";
    const { data, body } = parseFrontmatter2(raw);
    const name = (delivery?.prefix ?? "") + (kind === "agent" && text(data.name) || rel.replace(/\.md$/, "").split(path8.sep).join(":"));
    const detail = [`${prettyPath(file)} (${scope})`];
    if (data.description) detail.push(text(data.description));
    if (kind === "agent") {
      detail.push("", `Tools: ${text(data.tools) || "all (inherited)"}`);
      if (data.disallowedTools) detail.push(`Denied tools: ${text(data.disallowedTools)}`);
      if (data.skills) detail.push(`Skills: ${text(data.skills)}`);
      if (data.mcpServers) {
        const servers = Array.isArray(data.mcpServers) ? data.mcpServers : [data.mcpServers];
        detail.push(`MCP servers: ${servers.map(text).join(", ")}`);
      }
      detail.push(`Model: ${text(data.model) || "inherited"}`);
    }
    const prompt = body.trim();
    detail.push("", kind === "agent" ? "System prompt:" : "Prompt:", prompt.slice(0, MAX_PROMPT) || "(empty)");
    if (prompt.length > MAX_PROMPT) detail.push(`\u2026 ${prompt.length - MAX_PROMPT} more characters in the file`);
    const link = kind === "command" ? { kind: "skill", name, description: text(data.description) || void 0 } : void 0;
    return { key: `${kind}:${file}`, link, kind, name, scope, detail, target: file, isManaged: !delivery && kind === "agent" && isManaged(raw), protectedBy: delivery?.protectedBy };
  });
}
function scanSkills(root, scope, state, delivery) {
  const managed = new Set(Object.values(state.resources).map((resource) => resource.skillId));
  return listDir(root).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "synced") return [];
    const dir = path8.join(root, entry.name);
    if (!isFile(path8.join(dir, "SKILL.md"))) return [];
    const { data } = parseFrontmatter2(readText(path8.join(dir, "SKILL.md")) ?? "");
    const name = (delivery?.prefix ?? "") + entry.name;
    const isUserOnly = data["disable-model-invocation"] === true || data["disable-model-invocation"] === "true";
    const isPlugin = isFile(path8.join(dir, ".claude-plugin", "plugin.json"));
    return [
      {
        key: `skill:${dir}`,
        kind: "skill",
        name,
        link: isUserOnly ? void 0 : { kind: "skill", name: scope === "synced" ? `anthropic-skills:${name}` : name, description: text(data.description) || void 0 },
        scope,
        target: dir,
        protectedBy: delivery?.protectedBy,
        isManaged: scope === "user" && managed.has(entry.name),
        detail: [
          `${prettyPath(dir)} (${scope})${entry.isSymbolicLink() && !delivery ? " \xB7 symlink, only the link is removed" : ""}`,
          ...isUserOnly ? ["Only you can start it (disable-model-invocation), so it cannot be attached to agents."] : [],
          ...isPlugin ? ["Also loads as a plugin."] : [],
          ...data.description ? ["", text(data.description)] : []
        ]
      }
    ];
  });
}
function syncedSkills(state) {
  const root = path8.join(claudeDir(), "skills", "synced");
  const delivery = { prefix: "", protectedBy: "Delivered by claude.ai or your organization, not removable here." };
  return listDir(root).flatMap((entry) => entry.name.startsWith(".") ? [] : scanSkills(path8.join(root, entry.name), "synced", state, delivery));
}
function pluginContents(plugin, state) {
  const root = text(plugin.installPath);
  if (!root || plugin.enabled === false) return [];
  const name = text(plugin.id).split("@")[0];
  const delivery = { prefix: `${name}:`, protectedBy: `Comes with the plugin ${text(plugin.id)}.` };
  return [
    ...scanMarkdown("agent", path8.join(root, "agents"), "plugin", delivery),
    ...scanSkills(path8.join(root, "skills"), "plugin", state, delivery),
    ...scanMarkdown("command", path8.join(root, "commands"), "plugin", delivery)
  ];
}
function describeServer(server) {
  const lines = [];
  if (typeof server.url === "string") lines.push(`${text(server.type) || "http"} \xB7 ${server.url.replace(/[?#].*$/, "")}`);
  if (typeof server.command === "string") {
    const count = Array.isArray(server.args) ? server.args.length : 0;
    lines.push(`stdio \xB7 ${server.command}${count ? ` (${count} arguments)` : ""}`);
  }
  if (isRecord(server.headers) && Object.keys(server.headers).length) lines.push(`Headers: ${text(server.headers)} (values hidden)`);
  if (isRecord(server.env) && Object.keys(server.env).length) lines.push(`Environment: ${text(server.env)} (values hidden)`);
  return lines;
}
function serverSources(cwd) {
  const sources = [];
  const config = readJson(claudeJsonPath());
  if (isRecord(config)) {
    if (isRecord(config.mcpServers)) sources.push({ scope: "user", file: claudeJsonPath(), servers: config.mcpServers });
    const projects = isRecord(config.projects) ? config.projects : {};
    const dir = projectDirs(cwd).find((candidate) => isRecord(projects[candidate]));
    const project = dir ? projects[dir] : void 0;
    if (isRecord(project) && isRecord(project.mcpServers)) {
      sources.push({ scope: "local", file: claudeJsonPath(), servers: project.mcpServers, cwd: dir });
    }
  }
  for (const dir of projectDirs(cwd)) {
    const file = path8.join(dir, ".mcp.json");
    const data = readJson(file);
    if (isRecord(data) && isRecord(data.mcpServers)) sources.push({ scope: "project", file, servers: data.mcpServers, cwd: dir });
  }
  return sources;
}
function userMcpServer(name) {
  const config = readJson(claudeJsonPath());
  return isRecord(config) && isRecord(config.mcpServers) ? config.mcpServers[name] : void 0;
}
function scanMcp(cwd, state) {
  return serverSources(cwd).flatMap(
    (source) => Object.entries(source.servers).map(([name, server]) => ({
      key: `mcp:${source.scope}:${source.cwd ?? ""}:${name}`,
      kind: "mcp",
      name,
      link: { kind: "mcp", name, description: `MCP server (${source.scope})` },
      scope: source.scope,
      cwd: source.cwd,
      isManaged: source.scope === "user" && Boolean(state.resources[`mcp:${name}`]),
      detail: [`${prettyPath(source.file)} (${source.scope})`, ...describeServer(isRecord(server) ? server : {})]
    }))
  );
}
function scanPlugins(cwd, state) {
  const parsed = JSON.parse(runClaude(["plugin", "list", "--json"], { cwd }));
  if (!Array.isArray(parsed)) return [];
  const plugins = parsed.filter(isRecord);
  const contents = plugins.flatMap((plugin) => pluginContents(plugin, state));
  const items = plugins.map((plugin) => {
    const id = text(plugin.id);
    const scope = text(plugin.scope) || "user";
    let protectedBy;
    if (id.split("@")[0] === PLUGIN_NAME) protectedBy = "This is Orchestrator itself.";
    else if (id.endsWith("@builtin")) protectedBy = "Ships with Claude Code.";
    else if (plugin.requiredByOrganization || !["user", "project", "local"].includes(scope)) {
      protectedBy = `Scope "${scope}": delivered by your organization, claude.ai or a skills folder, not removable here.`;
    }
    return {
      key: `plugin:${scope}:${id}`,
      kind: "plugin",
      name: id,
      scope,
      cwd,
      protectedBy,
      isManaged: Boolean(state.resources[`plugin:${id}`]),
      detail: [
        `Version ${text(plugin.version) || "unknown"} \xB7 ${plugin.enabled === false ? "disabled" : "enabled"} \xB7 ${scope}`,
        ...plugin.installPath ? [prettyPath(text(plugin.installPath))] : []
      ]
    };
  });
  return [...items, ...new Map(contents.map((item) => [item.key, item])).values()];
}
function scanClaude(fullState, cwd) {
  const state = withoutLinks(fullState);
  const warnings = [];
  const user = claudeDir();
  const items = [
    ...scanMarkdown("agent", path8.join(user, "agents"), "user"),
    ...scanSkills(path8.join(user, "skills"), "user", state),
    ...syncedSkills(state),
    ...scanMarkdown("command", path8.join(user, "commands"), "user")
  ];
  for (const dir of projectDirs(cwd)) {
    items.push(
      ...scanMarkdown("agent", path8.join(dir, ".claude", "agents"), "project"),
      ...scanSkills(path8.join(dir, ".claude", "skills"), "project", state),
      ...scanMarkdown("command", path8.join(dir, ".claude", "commands"), "project")
    );
  }
  items.push(...scanMcp(cwd, state));
  try {
    items.push(...scanPlugins(cwd, state));
  } catch (error) {
    warnings.push(`Plugins could not be listed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { items, warnings };
}
function trashDir() {
  return path8.join(orchestratorDir(), "trash");
}
function describeRemoval(item) {
  if (item.target) return [`Moves ${prettyPath(item.target)}`, `to ${prettyPath(trashDir())}, from where you can restore it.`];
  if (item.kind === "mcp") {
    return [
      `Runs: claude mcp remove ${item.name} --scope ${item.scope}`,
      `Its configuration, credentials included, is kept in ${prettyPath(trashDir())} (readable by you only).`
    ];
  }
  return [`Runs: claude plugin uninstall ${item.name} --scope ${item.scope}`, "Reinstall it from its marketplace to get it back."];
}
function removeItem(item, cwd) {
  if (item.protectedBy) throw new HostError(item.protectedBy);
  const slot = path8.join(trashDir(), `${nowIso().replace(/[:.]/g, "-")}-${item.kind}-${item.name.replace(/[^A-Za-z0-9_-]+/g, "_")}`);
  if (item.target) {
    fs7.mkdirSync(slot, { recursive: true });
    const destination = path8.join(slot, path8.basename(item.target));
    try {
      fs7.renameSync(item.target, destination);
    } catch (error) {
      if (error.code !== "EXDEV") throw error;
      fs7.cpSync(item.target, destination, { recursive: true, verbatimSymlinks: true });
      fs7.rmSync(item.target, { recursive: true });
    }
    return;
  }
  if (item.kind === "mcp") {
    const source = serverSources(cwd).find((entry) => entry.scope === item.scope && entry.cwd === item.cwd && item.name in entry.servers);
    if (source) writeAtomic(path8.join(slot, "mcp.json"), JSON.stringify({ [item.name]: source.servers[item.name] }, null, 2) + "\n");
    runClaude(["mcp", "remove", "--scope", item.scope, "--", item.name], { cwd: item.cwd });
    return;
  }
  runClaude(["plugin", "uninstall", "--scope", item.scope, "--", item.name], { cwd: item.cwd });
}

// src/claude/view.ts
var byName = (a, b) => a.name.localeCompare(b.name);
var KIND = { skill: "Skill", tool: "Tool", mcp: "MCP server", plugin: "Plugin" };
function confirm(title, lines, label, cmd, args) {
  return { kind: "menu", title, lines, actions: [{ key: "yes", label, hotkey: "y", isDanger: true, cmd, args }] };
}
function names(items) {
  return items.map((item) => item.name).join(", ") || "none";
}
var newAgentForm = {
  kind: "form",
  title: "New agent",
  submit: "Create",
  cmd: "agent.create",
  fields: [
    { key: "name", label: "Name" },
    { key: "id", label: "Id", placeholder: "optional, made from the name" },
    { key: "description", label: "When to use it", placeholder: "Claude reads this to decide when to delegate" },
    { key: "model", label: "Model", placeholder: "empty = inherit, e.g. opus or claude-opus-5-6#high" },
    { key: "system", label: "System prompt", rows: 6 }
  ]
};
var installForm = {
  kind: "form",
  title: "Install from URL",
  lines: ["SKILL.md, skill catalog index.json, HTTP tool manifest, MCP endpoint, agent bundle,", "a GitHub repository with a Claude Code plugin marketplace, or plugin@marketplace.", "Also a command: npx skills add owner/repo --skill name"],
  submit: "Check",
  cmd: "install.detect",
  fields: [{ key: "url", label: "URL or command" }]
};
var importForm = {
  kind: "form",
  title: "Import an agent",
  lines: ["A share code (ocorch:v1:\u2026), a bundle URL or a file path. Bundles from OpenCode work too."],
  submit: "Check",
  cmd: "import.preview",
  fields: [{ key: "source", label: "Source" }]
};
function linkCandidates(items, tools, state) {
  const targets = items.flatMap((item) => item.link && !item.isManaged ? [item.link] : []);
  const servers = new Set([...targets, ...Object.values(state.resources)].filter((one) => one.kind === "mcp").map((one) => normalizeMcpToolPart(one.name)));
  for (const tool of tools) {
    const server = tool.name.match(/^mcp__(.+?)__/)?.[1];
    if (server === PLUGIN_NAME) continue;
    if (server && !tool.isPlugin) {
      if (servers.has(server)) continue;
      servers.add(server);
      targets.push({ kind: "mcp", name: server, description: "MCP server connected in the session" });
    } else if (!BASE_NAMES.has(tool.name)) {
      targets.push({ kind: "tool", name: tool.name, description: tool.description.split("\n")[0].slice(0, 200), toolNames: [tool.name] });
    }
  }
  const links = new Map(targets.map((target) => [linkId(target.kind, target.name), target]));
  return [...links].filter(([id]) => !state.resources[id]).map(([, target]) => linkResource(target)).sort((x, y) => LINK_ORDER.indexOf(x.kind) - LINK_ORDER.indexOf(y.kind) || byName(x, y));
}
var LINK_ORDER = ["skill", "mcp", "tool", "plugin"];
var BASE_NAMES = new Set(BASE_TOOLS);
function linkActions(link, state) {
  const agents = Object.values(state.agents).sort(byName);
  const libraries = Object.values(state.libraries).sort(byName);
  return [
    {
      key: "attach",
      label: "Attach",
      hotkey: "t",
      dialog: {
        kind: "menu",
        title: `Attach ${link.name} to`,
        lines: agents.length ? [] : ["No agents yet. Create one on the Agents tab."],
        actions: agents.map((agent) => ({ key: agent.id, label: agent.name, cmd: "agent.attach", args: { agent: agent.id, block: link.id } }))
      }
    },
    {
      key: "library",
      label: "Add to library",
      hotkey: "l",
      dialog: {
        kind: "menu",
        title: `Add ${link.name} to`,
        lines: libraries.length ? [] : ["No libraries yet. Create one on the Libraries tab."],
        actions: libraries.map((library) => ({ key: library.id, label: library.name, cmd: "library.toggle", args: { library: library.id, block: link.id } }))
      }
    }
  ];
}
function agentRow(agent, state, candidates) {
  const attached = agent.attached.map((id) => state.resources[id]).filter((r) => Boolean(r));
  const libraries = agent.libraries.map((id) => state.libraries[id]).filter((l) => Boolean(l));
  const blocks = Object.values(state.resources).filter((r) => !agent.attached.includes(r.id)).sort(byName);
  const freeLibraries = Object.values(state.libraries).filter((l) => !agent.libraries.includes(l.id)).sort(byName);
  const model = claudeModel(agent.model);
  return {
    key: `agent:${agent.id}`,
    title: agent.name,
    tag: `${attached.length} blocks`,
    detail: [
      `${agent.id} \xB7 ${prettyPath(agentFile(agent.id))}`,
      ...agent.description ? [agent.description] : [],
      "",
      `Model: ${model.isForeign ? `inherited (${agent.model} is not available in Claude Code)` : agent.model || "inherited"}`,
      `Blocks: ${attached.map((r) => `${r.name} (${KIND[r.kind]})`).join(", ") || "none"}`,
      `Libraries: ${names(libraries)}`,
      `Run it as the main agent: claude --agent ${agent.id}`,
      "",
      "System prompt:",
      agent.system || "(empty)"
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
          fields: [{ key: "system", label: "System prompt", value: agent.system, rows: 14 }]
        }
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
            { key: "color", label: "Color", value: agent.color ?? "", placeholder: "red, blue, green, yellow, purple, orange, pink, cyan" }
          ]
        }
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
            ...[...blocks, ...candidates].map((r) => ({ key: r.id, label: `${r.name} (${KIND[r.kind]})`, cmd: "agent.attach", args: { agent: agent.id, block: r.id } }))
          ]
        }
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
            ...attached.map((r) => ({ key: r.id, label: `${r.name} (${KIND[r.kind]})`, cmd: "agent.detach", args: { agent: agent.id, block: r.id } }))
          ]
        }
      },
      { key: "share", label: "Share", hotkey: "s", cmd: "agent.share", args: { agent: agent.id } },
      {
        key: "delete",
        label: "Delete",
        hotkey: "d",
        isDanger: true,
        dialog: confirm(`Delete ${agent.name}?`, [`Removes ${prettyPath(agentFile(agent.id))}. Its building blocks stay installed.`], "Delete", "agent.delete", { agent: agent.id })
      }
    ]
  };
}
function editBlock(resource) {
  if (isLinked(resource)) return void 0;
  const form = (fields, lines) => ({
    key: "edit",
    label: "Edit",
    hotkey: "e",
    dialog: { kind: "form", title: `Edit ${resource.name}`, lines, submit: "Save", cmd: "block.edit", args: { block: resource.id }, fields }
  });
  if (resource.kind === "tool") return form([{ key: "description", label: "Description", value: resource.description ?? "" }]);
  if (resource.kind === "mcp") {
    return form(
      [
        { key: "description", label: "Description", value: resource.description ?? "" },
        { key: "url", label: "URL", value: resource.url ?? "" },
        { key: "headers", label: "Headers", placeholder: "empty = keep, - = remove all, or Name: value, Name: value" }
      ],
      ["Header values are stored in Claude Code's configuration and in the Orchestrator state, both on this machine."]
    );
  }
  if (resource.kind === "plugin") {
    return form(
      [{ key: "toolNames", label: "Tools agents may use", value: (resource.toolNames ?? []).join(", "), placeholder: "e.g. mcp__plugin_name_server__*" }],
      ["Only MCP tools need this. Run /mcp to see their names."]
    );
  }
  return void 0;
}
function blockRow(resource, state) {
  const users = agentsUsingResource(state, resource.id);
  const edit = editBlock(resource);
  const agents = Object.values(state.agents).filter((agent) => !agent.attached.includes(resource.id)).sort(byName);
  const libraries = Object.values(state.libraries).filter((l) => !l.resourceIds.includes(resource.id)).sort(byName);
  const isLink = isLinked(resource);
  const removal = [`Agents using it: ${names(users)}`];
  if (isLink) removal.push("They lose access to it. It stays on this system, nothing is deleted or uninstalled.");
  else if (resource.kind === "skill") removal.push(`Deletes the folder skills/${resource.skillId}.`);
  if (!isLink && resource.kind === "mcp") removal.push(`Runs: claude mcp remove ${resource.name} --scope user`);
  if (resource.kind === "plugin") removal.push(`Runs: claude plugin uninstall ${resource.name} --scope user`);
  return {
    key: resource.id,
    title: resource.name,
    tag: isLink ? "linked" : resource.version,
    detail: [
      ...resource.description ? [resource.description, ""] : [],
      ...resource.url ? [`URL: ${resource.url.replace(/[?#].*$/, "")}`] : [],
      ...resource.headers ? [`Headers: ${Object.keys(resource.headers).join(", ")} (values hidden)`] : [],
      ...resource.manifest ? [`Request: ${resource.manifest.request.method ?? "GET"} ${resource.manifest.request.url.replace(/[?#].*$/, "")}`] : [],
      ...resource.toolNames ? [`Tools for agents: ${resource.toolNames.join(", ") || "none set"}`] : [],
      ...isLink ? ["Linked: attached from what was already on this system."] : [],
      ...resource.originUrl ? [`Source: ${resource.originUrl.replace(/[?#].*$/, "")}`] : [],
      `Used by: ${names(users)}`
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
          actions: agents.map((agent) => ({ key: agent.id, label: agent.name, cmd: "agent.attach", args: { agent: agent.id, block: resource.id } }))
        }
      },
      {
        key: "library",
        label: "Add to library",
        hotkey: "l",
        dialog: {
          kind: "menu",
          title: `Add ${resource.name} to`,
          lines: libraries.length ? [] : ["No library without it. Create one on the Libraries tab."],
          actions: libraries.map((l) => ({ key: l.id, label: l.name, cmd: "library.toggle", args: { library: l.id, block: resource.id } }))
        }
      },
      ...isLink ? [] : [{ key: "update", label: "Update", hotkey: "u", cmd: "block.update", args: { block: resource.id } }],
      ...edit ? [edit] : [],
      {
        key: "remove",
        label: isLink ? "Unlink" : "Remove",
        hotkey: "d",
        isDanger: true,
        dialog: confirm(`${isLink ? "Unlink" : "Remove"} ${resource.name}?`, removal, isLink ? "Unlink" : "Remove", "block.remove", { block: resource.id })
      }
    ]
  };
}
function libraryBlocksDialog(state, library) {
  const blocks = Object.values(state.resources).sort(byName);
  return {
    kind: "menu",
    title: `Blocks in ${library.name}`,
    lines: blocks.length ? ["Agents with this library get every change at once."] : ["No building blocks installed yet."],
    actions: blocks.map((r) => ({
      key: r.id,
      label: `${library.resourceIds.includes(r.id) ? "[x]" : "[ ]"} ${r.name} (${KIND[r.kind]})`,
      cmd: "library.toggle",
      args: { library: library.id, block: r.id, stay: true }
    }))
  };
}
function libraryRow(library, state) {
  const users = agentsUsingLibrary(state, library.id);
  const agents = Object.values(state.agents).sort(byName);
  const pick = (key, label, hotkey, cmd, list) => ({
    key,
    label,
    hotkey,
    dialog: {
      kind: "menu",
      title: `${label} ${library.name}`,
      lines: list.length ? [] : ["No matching agent."],
      actions: list.map((agent) => ({ key: agent.id, label: agent.name, cmd, args: { agent: agent.id, library: library.id } }))
    }
  });
  return {
    key: `library:${library.id}`,
    title: library.name,
    tag: `${library.resourceIds.length} blocks`,
    detail: [
      ...library.description ? [library.description, ""] : [],
      ...library.resourceIds.map((id) => `- ${state.resources[id]?.name ?? id}`),
      `Used by: ${names(users)}`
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
            { key: "description", label: "Description", value: library.description }
          ]
        }
      },
      pick("attach", "Attach", "t", "agent.attach", agents.filter((agent) => !users.includes(agent))),
      pick("detach", "Detach", "x", "agent.detach", users),
      { key: "delete", label: "Delete", hotkey: "d", isDanger: true, dialog: confirm(`Delete ${library.name}?`, ["Its building blocks stay installed.", `Agents using it: ${names(users)}`], "Delete", "library.delete", { library: library.id }) }
    ]
  };
}
var EXISTING_KIND = { agent: "Agent", skill: "Skill", command: "Command", mcp: "MCP server", plugin: "Plugin" };
function existingRow(item) {
  return {
    key: `existing:${item.key}`,
    title: item.name,
    tag: `${EXISTING_KIND[item.kind]}${item.isManaged ? " \xB7 managed" : ""}${item.protectedBy ? " \xB7 protected" : ""}`,
    detail: [...item.detail, ...item.protectedBy ? ["", item.protectedBy] : []],
    actions: item.protectedBy ? [] : [
      {
        key: "delete",
        label: "Delete from system",
        hotkey: "d",
        isDanger: true,
        dialog: confirm(`Delete ${item.name}?`, describeRemoval(item), "Delete", "existing.remove", { item: item.key })
      }
    ]
  };
}
function foreignRow(item, state) {
  const row = existingRow(item);
  return { ...row, actions: [...item.link ? linkActions(linkResource(item.link), state) : [], ...row.actions], tag: item.kind === "command" ? `command \xB7 ${item.scope}` : item.scope, detail: [...row.detail, ...item.protectedBy ? [] : ["", NOT_MANAGED]] };
}
var NOT_MANAGED = "Not installed through Orchestrator.";
function sessionRows(tools, items, state) {
  const servers = /* @__PURE__ */ new Map();
  const single = [];
  for (const tool of tools) {
    const [, server, name] = tool.name.match(/^mcp__(.+?)__(.+)$/) ?? [];
    if (server === PLUGIN_NAME) continue;
    if (server && !tool.isPlugin) servers.set(server, [...servers.get(server) ?? [], name]);
    else single.push({
      key: `session:${tool.name}`,
      title: tool.name,
      tag: tool.isPlugin ? "plugin" : "built-in",
      detail: [tool.description, "", tool.isPlugin ? "Added by a plugin." : "Part of Claude Code.", ...BASE_NAMES.has(tool.name) ? ["Every agent made here has it."] : []],
      actions: BASE_NAMES.has(tool.name) ? [] : linkActions(linkResource({ kind: "tool", name: tool.name }), state)
    });
  }
  const toolsOf = (name) => {
    const found = servers.get(normalizeMcpToolPart(name));
    return found ? ["", `${found.length} ${found.length === 1 ? "tool" : "tools"} in this session: ${found.join(", ")}`] : [];
  };
  const configured = new Set([...items, ...Object.values(state.resources)].filter((item) => item.kind === "mcp").map((item) => normalizeMcpToolPart(item.name)));
  const rest = [...servers.keys()].filter((name) => !configured.has(name)).sort();
  return {
    toolsOf,
    tools: single.sort((a, b) => a.title.localeCompare(b.title)),
    servers: rest.map((name) => ({
      key: `session:mcp:${name}`,
      title: name.replace(/^claude_ai_/, "").replace(/_/g, " "),
      tag: name.startsWith("claude_ai_") ? "claude.ai" : name.startsWith("plugin_") ? "plugin" : "session",
      detail: ["Connected in this session, not set up in a configuration file on this machine.", ...toolsOf(name)],
      actions: linkActions(linkResource({ kind: "mcp", name }), state)
    }))
  };
}
function cleanupDialog(left, kept, deleted) {
  const item = left[0];
  return {
    kind: "menu",
    title: `Cleanup \xB7 ${left.length} undecided \xB7 ${kept} kept \xB7 ${deleted} deleted`,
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
          [...left.slice(0, 30).map((entry) => `- ${EXISTING_KIND[entry.kind]}: ${entry.name}`), ...left.length > 30 ? [`\u2026 and ${left.length - 30} more`] : []],
          "Delete all",
          "cleanup.deleteAll",
          { items: left.map((entry) => entry.key) }
        )
      }
    ]
  };
}
function buildView(state, items, isCleanupDone, sessionTools2 = []) {
  const install = { key: "install", label: "Install from URL", hotkey: "a", dialog: installForm };
  const blocks = (kind) => Object.values(state.resources).filter((r) => r.kind === kind).sort(byName).map((r) => blockRow(r, state));
  const foreign = (...kinds) => items.filter((item) => kinds.includes(item.kind) && !item.isManaged && !(item.link && state.resources[linkId(item.link.kind, item.link.name)])).sort(byName).map((item) => foreignRow(item, state));
  const candidates = linkCandidates(items, sessionTools2, state);
  const session = sessionRows(sessionTools2, items, state);
  const withTools = (row) => ({ ...row, detail: [...row.detail, ...session.toolsOf(row.title)] });
  const blockTab = (id, title, hint, rows) => ({ id, title, hint, rows, actions: [install] });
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
          { key: "from-opencode", label: "Copy from OpenCode", hotkey: "o", cmd: "opencode.list" }
        ]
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
            dialog: { kind: "form", title: "New library", submit: "Create", cmd: "library.create", fields: [{ key: "name", label: "Name" }, { key: "description", label: "Description" }] }
          }
        ]
      },
      {
        id: "existing",
        title: "Existing",
        hint: "Nothing found on this system.",
        rows: items.map(existingRow),
        actions: [
          { key: "rescan", label: "Rescan", hotkey: "r", cmd: "view" },
          { key: "cleanup", label: "Cleanup", hotkey: "w", cmd: "cleanup.restart" }
        ]
      }
    ]
  };
}

// src/claude/commands.ts
var PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/;
var PLUGIN_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
function str(args, key) {
  const value = args[key];
  return typeof value === "string" ? value : "";
}
function commit(state) {
  saveState(state);
  syncAgents(state);
}
function pendingPath() {
  return path9.join(orchestratorDir(), "pending.json");
}
function savePending(pending) {
  writeAtomic(pendingPath(), JSON.stringify(pending));
}
function takePending() {
  const pending = readJson(pendingPath());
  fs8.rmSync(pendingPath(), { force: true });
  if (!pending || typeof pending !== "object") throw new HostError("Nothing is waiting to be installed. Check the source again.");
  return pending;
}
function applyMcp(resource, wasManaged) {
  const existing = userMcpServer(resource.name);
  const url = resource.url ?? "";
  if (existing !== void 0) {
    if (!wasManaged) {
      if (existing.url === url) return;
      throw new HostError(`Claude Code already has a different MCP server named "${resource.name}". Remove it on the Existing tab first.`);
    }
    runClaude(["mcp", "remove", "--scope", "user", "--", resource.name]);
  }
  const type = /\/sse\/?$/.test(new URL(url).pathname) ? "sse" : "http";
  runClaude(["mcp", "add-json", "--scope", "user", "--", resource.name, "-"], {
    input: JSON.stringify({ type, url, ...resource.headers ? { headers: resource.headers } : {} })
  });
}
async function detect(url) {
  const input2 = url.trim();
  if (PLUGIN_ID.test(input2)) {
    savePending({ detection: { kind: "plugin", spec: input2, url: input2 } });
    return { ok: true, dialog: installDialog(`Install plugin ${input2}?`, pluginWarning(input2)) };
  }
  const found = await detectSource(input2);
  if (found.kind === "bundle") return previewBundle(validateBundle(found.bundle));
  if (found.kind === "plugin") return detectMarketplace(found.spec);
  savePending({ detection: found });
  if (found.kind === "skill-catalog") {
    return {
      ok: true,
      dialog: {
        kind: "menu",
        title: "Skill catalog",
        lines: [found.catalog.catalogUrl],
        actions: [
          { key: "*", label: `Install all ${found.catalog.entries.length}`, cmd: "install.apply", args: { all: true } },
          ...found.catalog.entries.map((entry) => ({ key: entry.name, label: entry.name, cmd: "install.apply", args: { pick: entry.name } }))
        ]
      }
    };
  }
  if (found.kind === "skill") {
    const isTaken = skillDirectoryExists(found.skill.skillId);
    return {
      ok: true,
      dialog: installDialog(`Install skill ${found.skill.name}?`, [
        found.skill.description,
        `Files: ${Object.keys(found.skill.files).join(", ")}`,
        ...isTaken ? [`This replaces the existing skill folder "${found.skill.skillId}".`] : []
      ])
    };
  }
  if (found.kind === "tool") {
    const { manifest } = found;
    return { ok: true, dialog: installDialog(`Install tool ${manifest.name}?`, [manifest.description, `Calls ${manifest.request.method} ${manifest.request.url}`]) };
  }
  return {
    ok: true,
    dialog: installDialog(`Add MCP server ${found.name}?`, [found.url, "Every Claude Code session on this machine will connect to it."])
  };
}
function installDialog(title, lines) {
  return { kind: "menu", title, lines: lines.filter(Boolean), actions: [{ key: "yes", label: "Install", hotkey: "y", cmd: "install.apply" }] };
}
function pluginWarning(id) {
  return [`Runs: claude plugin install ${id}`, "A plugin can run its own code on this machine. Install only what you trust."];
}
async function detectMarketplace(spec) {
  const match = spec.match(/^github:([\w.-]+)\/([\w.-]+)$/);
  if (!match || match[1].startsWith("-")) {
    throw new HostError("Claude Code installs plugins from marketplaces: enter a GitHub repository (default branch) or plugin@marketplace.");
  }
  const source = `${match[1]}/${match[2]}`;
  const fetched = await fetchURL(`https://raw.githubusercontent.com/${source}/HEAD/.claude-plugin/marketplace.json`);
  if (!fetched.ok) throw new HostError(`${source} has no .claude-plugin/marketplace.json, so it offers no Claude Code plugins.`);
  let plugins = [];
  try {
    const data = JSON.parse(fetched.text);
    plugins = (data.plugins ?? []).map((plugin) => plugin.name).filter((name) => typeof name === "string" && PLUGIN_NAME_PATTERN.test(name));
  } catch {
    throw new HostError(`The marketplace file of ${source} is not valid JSON.`);
  }
  if (!plugins.length) throw new HostError(`The marketplace ${source} lists no plugins.`);
  savePending({ detection: { kind: "marketplace", source } });
  return {
    ok: true,
    dialog: {
      kind: "menu",
      title: `Plugins in ${source}`,
      lines: ["Choosing one installs it. A plugin can run its own code on this machine. Install only what you trust."],
      actions: plugins.map((name) => ({ key: name, label: name, cmd: "install.apply", args: { pick: name } }))
    }
  };
}
function installedPluginId(name) {
  const list = JSON.parse(runClaude(["plugin", "list", "--json"]));
  const ids = list.filter((plugin) => plugin.scope === "user").map((plugin) => String(plugin.id));
  return ids.filter((id) => id.split("@")[0] === name).pop() ?? name;
}
async function applyInstall(state, args) {
  const pending = takePending();
  if (!("detection" in pending)) throw new HostError("Check the source again.");
  const found = pending.detection;
  if (found.kind === "skill" || found.kind === "skill-catalog") {
    let skills;
    if (found.kind === "skill") skills = [found.skill];
    else {
      const entries = found.catalog.entries.filter((entry) => args.all === true || entry.name === str(args, "pick"));
      skills = await Promise.all(entries.map((entry) => buildCatalogSkill(found.catalog, entry)));
      const taken = skills.filter((skill) => skillDirectoryExists(skill.skillId) && !state.resources[`skill:${skill.skillId}`]);
      if (taken.length) throw new HostError(`Already on this system and not managed by Orchestrator: ${taken.map((skill) => skill.skillId).join(", ")}`);
    }
    for (const skill of skills) upsertSkillResource(state, skill, { overwrite: true });
    commit(state);
    return `Installed ${skills.map((skill) => skill.name).join(", ")}.`;
  }
  if (found.kind === "tool") {
    upsertToolResource(state, found.manifest, found.url);
    commit(state);
    return `Installed tool ${found.manifest.name}. It is available now.`;
  }
  if (found.kind === "mcp") {
    const wasManaged = Boolean(state.resources[`mcp:${found.name}`]);
    applyMcp(upsertMcpResource(state, found), wasManaged);
    commit(state);
    return `Added MCP server ${found.name}. Start a new session to connect it.`;
  }
  if (found.kind === "marketplace") {
    const name = str(args, "pick");
    if (!PLUGIN_NAME_PATTERN.test(name)) throw new HostError("Choose a plugin.");
    runClaude(["plugin", "install", "--scope", "user", "--marketplace", found.source, "--", name]);
    return recordPlugin(state, installedPluginId(name), `https://github.com/${found.source}`);
  }
  if (found.kind === "plugin") {
    runClaude(["plugin", "install", "--scope", "user", "--", found.spec]);
    return recordPlugin(state, found.spec, void 0);
  }
  throw new HostError("Check the source again.");
}
function recordPlugin(state, id, url) {
  const resource = upsertPluginResource(state, { spec: id, url });
  resource.description = `Claude Code plugin ${id}`;
  commit(state);
  return `Installed ${id}. Run /reload-plugins to load it.`;
}
function share(state, agentId) {
  const bundle = buildBundle(state, agentId);
  const linked = linkedNames(state, agentId);
  const plugins = bundle.resources.filter((resource) => resource.kind === "plugin");
  const withHeaders = bundle.resources.filter((resource) => resource.kind === "mcp" && resource.headers);
  const toolsWithHeaders = bundle.resources.filter((resource) => resource.manifest?.request.headers);
  bundle.resources = bundle.resources.filter((resource) => resource.kind !== "plugin").map(({ headers: _secret, ...resource }) => resource);
  if (plugins.length) bundle.claudePlugins = plugins.map((resource) => resource.name);
  bundle.agent.model = portableModel(bundle.agent.model);
  const { file, codeFile } = saveBundleFile(bundle);
  const isCopied = !process.env.ORCHESTRATOR_NO_CLIPBOARD && copyToClipboard(encodeShareCode(bundle));
  return {
    ok: true,
    message: isCopied ? "Share code copied." : "Share code saved.",
    dialog: {
      kind: "menu",
      title: `Share ${bundle.agent.name}`,
      lines: [
        isCopied ? "The share code is in your clipboard. It works in Claude Code and OpenCode." : "The share code works in Claude Code and OpenCode.",
        `Bundle: ${file}`,
        `Code: ${codeFile}`,
        ...withHeaders.length ? [`Left out: header values of ${withHeaders.map((resource) => resource.name).join(", ")}. The recipient sets their own.`] : [],
        ...toolsWithHeaders.length ? [`Check before sharing: ${toolsWithHeaders.map((resource) => resource.name).join(", ")} send headers, which are part of the bundle.`] : [],
        ...linked.length ? [`Not included, because it was not installed through Orchestrator: ${linked.join(", ")}.`] : [],
        ...plugins.length ? [`Named but not included: plugins ${plugins.map((resource) => resource.name).join(", ")}.`] : []
      ],
      actions: []
    }
  };
}
async function readBundle(source) {
  const input2 = source.trim();
  if (!input2) throw new HostError("Enter a share code, URL or file path.");
  if (input2.startsWith("ocorch:") || input2.startsWith("{")) return parseBundleText(input2);
  if (/^https?:\/\//i.test(input2)) {
    const fetched = await fetchURL(input2);
    if (!fetched.ok) throw new HostError(`Could not download the bundle (HTTP ${fetched.status}).`);
    return parseBundleText(fetched.text);
  }
  const file = input2.startsWith("~/") ? path9.join(os4.homedir(), input2.slice(2)) : path9.resolve(input2);
  if (!fs8.existsSync(file)) throw new HostError(`No such file: ${file}`);
  return parseBundleText(fs8.readFileSync(file, "utf8"));
}
function previewBundle(bundle) {
  const state = loadState();
  assertFreeAgentId(bundle.agent.id);
  const foreign = bundle.resources.filter((resource) => resource.kind === "plugin");
  bundle.resources = bundle.resources.filter((resource) => resource.kind !== "plugin");
  const conflicts = findImportConflicts(state, bundle);
  savePending({ bundle });
  const described = bundle.resources.map((resource) => {
    if (resource.kind === "mcp") return `- MCP server ${resource.name}: ${resource.url}`;
    if (resource.kind === "tool") return `- Tool ${resource.name}: calls ${resource.manifest?.request.url}`;
    return `- Skill ${resource.name}: ${Object.keys(resource.skillFiles ?? {}).length} files`;
  });
  return {
    ok: true,
    dialog: {
      kind: "menu",
      title: `Import ${bundle.agent.name}?`,
      lines: [
        ...bundle.agent.description ? [bundle.agent.description] : [],
        ...described.length ? ["Installs:", ...described] : ["No building blocks."],
        ...conflicts.length ? [`Replaces: ${conflicts.join(", ")}`] : [],
        ...foreign.length ? [`Skipped, OpenCode only: ${foreign.map((resource) => resource.name).join(", ")}`] : [],
        ...bundle.claudePlugins?.length ? [`Install yourself if you trust them: ${bundle.claudePlugins.join(", ")}`] : [],
        "",
        "System prompt:",
        bundle.agent.system || "(empty)"
      ],
      actions: [{ key: "yes", label: conflicts.length ? "Import and replace" : "Import", hotkey: "y", isDanger: conflicts.length > 0, cmd: "import.apply" }]
    }
  };
}
function applyImport(state) {
  const pending = takePending();
  if (!("bundle" in pending)) throw new HostError("Check the source again.");
  const { bundle } = pending;
  for (const resource of bundle.resources) {
    if (resource.kind === "mcp") applyMcp(resource, Boolean(state.resources[resource.id]));
  }
  const result = applyBundle(state, bundle, { overwrite: true });
  commit(result.state);
  return `Imported ${bundle.agent.name} with ${result.resources} building blocks.`;
}
function withOpenCode(read) {
  setHostPaths(void 0);
  try {
    return read(loadState());
  } finally {
    useClaudeHost();
  }
}
function openItems(items, kept) {
  return items.filter((item) => !item.protectedBy && !item.isManaged && !kept.includes(item.key));
}
function removeExisting(state, item, cwd) {
  removeItem(item, cwd);
  const link = item.link && linkId(item.link.kind, item.link.name);
  if (link && state.resources[link] && !scanClaude(state, cwd).items.some((one) => one.link?.kind === item.link?.kind && one.link?.name === item.link?.name)) {
    removeResource(state, link);
    commit(state);
  }
  if (!item.isManaged) return;
  if (item.kind === "agent") deleteAgent(state, path9.basename(item.target ?? "", ".md"));
  else removeResource(state, `${item.kind}:${item.name}`);
  commit(state);
}
function find(items, key) {
  const item = items.find((entry) => entry.key === key);
  if (!item) throw new HostError("This item is gone. Rescan the list.");
  return item;
}
function cleanup(command, state, args, cwd) {
  const { items } = scanClaude(state, cwd);
  let progress = loadCleanupProgress();
  const failed = [];
  const remove = (key) => {
    try {
      removeExisting(state, find(items, key), cwd);
      progress.deleted.push(key);
    } catch (error) {
      failed.push(error instanceof Error ? error.message : String(error));
    }
  };
  if (command === "cleanup.restart") progress = { ...progress, completed: false, kept: [], deleted: [] };
  if (command === "cleanup.keep") progress.kept.push(str(args, "item"));
  if (command === "cleanup.keepAll") progress.kept.push(...openItems(items, progress.kept).map((item) => item.key));
  if (command === "cleanup.delete") remove(str(args, "item"));
  if (command === "cleanup.deleteAll" && Array.isArray(args.items)) args.items.forEach(remove);
  const left = openItems(items, progress.kept).filter((item) => !progress.deleted.includes(item.key));
  if (!left.length) progress = { ...progress, completed: true, completedAt: (/* @__PURE__ */ new Date()).toISOString() };
  saveCleanupProgress(progress);
  if (failed.length) throw new HostError(`Not deleted: ${failed.join(" \xB7 ")}`);
  if (!left.length) return { ok: true, message: `Cleanup finished: ${progress.kept.length} kept, ${progress.deleted.length} deleted.` };
  return { ok: true, dialog: cleanupDialog(left, progress.kept.length, progress.deleted.length) };
}
var NOT_OWNED = "This was not installed through Orchestrator, so it is not changed here.";
function linkIfNeeded(state, id, args, cwd) {
  if (!id || state.resources[id]) return;
  const link = linkCandidates(scanClaude(state, cwd).items, sessionTools(args), state).find((one) => one.id === id);
  if (!link) throw new HostError("This item is gone. Open the tab again.");
  ensureLink(state, link);
}
function sessionTools(args) {
  return JSON.parse(str(args, "sessionTools") || "[]");
}
async function updateBlock(state, id) {
  const resource = state.resources[id];
  if (!resource) throw new HostError("Unknown building block.");
  if (isLinked(resource)) throw new HostError(NOT_OWNED);
  if (resource.kind === "plugin") {
    runClaude(["plugin", "update", "--", resource.name]);
    return `Updated ${resource.name}. Run /reload-plugins to load it.`;
  }
  if (resource.kind === "mcp") applyMcp(resource, true);
  const result = await updateResourceInState(state, id);
  commit(result.state);
  return result.message;
}
function editBlock2(state, args) {
  const id = str(args, "block");
  const resource = state.resources[id];
  if (!resource) throw new HostError("Unknown building block.");
  if (isLinked(resource)) throw new HostError(NOT_OWNED);
  if (resource.kind === "tool") setToolDescription(state, id, str(args, "description"));
  if (resource.kind === "plugin") {
    const toolNames = str(args, "toolNames").split(/[\s,]+/).filter(Boolean);
    setPluginToolNames(state, id, toolNames);
  }
  if (resource.kind === "mcp") {
    const headers = str(args, "headers").trim();
    setMcpDetails(state, id, {
      description: str(args, "description"),
      url: str(args, "url"),
      ...headers ? { headers: headers === "-" ? {} : parseHeadersInput(headers) } : {}
    });
    applyMcp(resource, true);
  }
  commit(state);
  return `Saved ${resource.name}.`;
}
function removeBlock(state, id) {
  const resource = state.resources[id];
  if (!resource) throw new HostError("Unknown building block.");
  if (isLinked(resource)) {
    removeResource(state, id);
    commit(state);
    return `Unlinked ${resource.name}. It stays on this system.`;
  }
  if (resource.kind === "mcp" && userMcpServer(resource.name) !== void 0) {
    runClaude(["mcp", "remove", "--scope", "user", "--", resource.name]);
  }
  if (resource.kind === "plugin") runClaude(["plugin", "uninstall", "--scope", "user", "--", resource.name]);
  removeResource(state, id);
  commit(state);
  return `Removed ${resource.name}.`;
}
function updateAgent2(state, args) {
  const patch = {};
  for (const key of ["name", "description", "system", "model", "color"]) {
    if (typeof args[key] === "string") patch[key] = args[key];
  }
  if (typeof args.steps === "string") {
    if (args.steps.trim() && !/^\d+$/.test(args.steps.trim())) throw new HostError("The turn limit must be a whole number.");
    patch.steps = Number(args.steps.trim() || 0);
  }
  const agent = updateAgent(state, str(args, "agent"), patch);
  commit(state);
  return `Saved ${agent.name}.`;
}
async function perform(command, state, args, cwd) {
  const said = (message) => ({ ok: true, message });
  switch (command) {
    case "view":
      return { ok: true };
    case "agent.create": {
      const agent = createAgent(state, { name: str(args, "name"), id: str(args, "id").trim() || void 0, description: str(args, "description"), model: str(args, "model"), system: str(args, "system"), mode: "all" });
      assertFreeAgentId(agent.id);
      commit(state);
      return said(`Created ${agent.name}. Claude can use it within a few seconds.`);
    }
    case "agent.update":
      return said(updateAgent2(state, args));
    case "agent.delete":
      deleteAgent(state, str(args, "agent"));
      commit(state);
      return said("Agent deleted.");
    case "agent.attach":
    case "agent.detach": {
      const isAttach = command === "agent.attach";
      const agent = str(args, "agent");
      if (isAttach) linkIfNeeded(state, str(args, "block"), args, cwd);
      if (args.library) (isAttach ? attachLibraryToAgent : detachLibraryFromAgent)(state, agent, str(args, "library"));
      else (isAttach ? attachToAgent : detachFromAgent)(state, agent, str(args, "block"));
      commit(state);
      return said(isAttach ? "Attached." : "Detached.");
    }
    case "agent.share":
      return share(state, str(args, "agent"));
    case "library.create":
      createLibrary(state, str(args, "name"), str(args, "description"));
      commit(state);
      return said("Library created.");
    case "library.update":
      updateLibrary(state, str(args, "library"), { name: str(args, "name"), description: str(args, "description") });
      commit(state);
      return said("Library saved.");
    case "library.delete":
      deleteLibrary(state, str(args, "library"));
      commit(state);
      return said("Library deleted.");
    case "library.toggle": {
      const [library, block] = [str(args, "library"), str(args, "block")];
      linkIfNeeded(state, block, args, cwd);
      if (!addResourceToLibrary(state, library, block)) removeResourceFromLibrary(state, library, block);
      commit(state);
      return args.stay === true ? { ok: true, dialog: libraryBlocksDialog(state, state.libraries[library]) } : said("Library saved.");
    }
    case "install.detect":
      return detect(str(args, "url"));
    case "install.apply":
      return said(await applyInstall(state, args));
    case "block.update":
      return said(await updateBlock(state, str(args, "block")));
    case "block.edit":
      return said(editBlock2(state, args));
    case "block.remove":
      return said(removeBlock(state, str(args, "block")));
    case "import.preview":
      return previewBundle(await readBundle(str(args, "source")));
    case "import.apply":
      return said(applyImport(state));
    case "opencode.list": {
      const agents = withOpenCode((other) => Object.values(other.agents));
      return {
        ok: true,
        dialog: {
          kind: "menu",
          title: "Copy an agent from OpenCode",
          lines: agents.length ? ["OpenCode keeps its own copy, unchanged."] : ["OpenCode Orchestrator has no agents on this machine."],
          actions: agents.map((agent) => ({ key: agent.id, label: agent.name, cmd: "opencode.copy", args: { agent: agent.id } }))
        }
      };
    }
    case "opencode.copy":
      return previewBundle(withOpenCode((other) => buildBundle(other, str(args, "agent"))));
    case "existing.remove": {
      const item = find(scanClaude(state, cwd).items, str(args, "item"));
      removeExisting(state, item, cwd);
      return said(`Deleted ${item.name}.`);
    }
    default:
      if (command.startsWith("cleanup.")) return cleanup(command, state, args, cwd);
      throw new HostError(`Unknown command: ${command}`);
  }
}
async function run(command, args, cwd) {
  try {
    useClaudeHost();
    const state = loadState();
    const tools = (from) => Object.values(from.resources).flatMap(
      (resource) => resource.manifest ? [{ name: resource.manifest.name, description: resource.manifest.description, input: resource.manifest.input }] : []
    );
    if (command === "tools") return { ok: true, tools: tools(state) };
    if (command === "tool.run") {
      const manifest = state.resources[`tool:${str(args, "tool")}`]?.manifest;
      if (!manifest) throw new HostError(`Tool "${str(args, "tool")}" is not installed any more.`);
      const { content } = await executeHttpTool(manifest, JSON.parse(str(args, "input") || "{}"), { signal: AbortSignal.timeout(11e4) });
      return { ok: true, content };
    }
    const done = await perform(command, state, args, cwd);
    const fresh = loadState();
    const { items, warnings } = scanClaude(fresh, cwd);
    return {
      ...done,
      message: [done.message, ...warnings].filter(Boolean).join(" ") || void 0,
      view: buildView(fresh, items, loadCleanupProgress().completed, sessionTools(args)),
      tools: tools(fresh)
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// src/claude/cli.ts
var input = (await text2(process.stdin)).trim();
var reply = await run(process.argv[2] ?? "view", input ? JSON.parse(input) : {}, process.cwd());
process.stdout.write(JSON.stringify(reply));
