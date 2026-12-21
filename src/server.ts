import { Plugin } from "@opencode/plugin"
import fs from "node:fs"
import { buildPermissions, parseAgentModel } from "./shared/permissions.ts"
import {
  emptyState,
  loadState,
  normalizeState,
  statePath,
  type Resource,
  type State,
  type ToolManifest,
} from "./shared/state.ts"

const POLL_INTERVAL_MS = 400
const MAX_TOOL_OUTPUT = 40_000

function log(message: string, error?: unknown): void {
  if (error !== undefined) console.error(`[opencode-orchestrator] ${message}`, error)
  else console.error(`[opencode-orchestrator] ${message}`)
}

function readPath(input: unknown, key: string): unknown {
  let current: unknown = input
  for (const part of key.split(".")) {
    if (current === null || current === undefined) return undefined
    if (typeof current !== "object") return undefined
    const record = current as Record<string, unknown>
    if (part in record) current = record[part]
    else return undefined
  }
  return current
}

function stringifyValue(value: unknown): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value)
  return JSON.stringify(value)
}

function interpolate(template: string, input: unknown): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.\-\[\]]+)\s*\}\}/g, (_match, key: string) => {
    const normalized = key.replace(/\[(\d+)\]/g, ".$1")
    return stringifyValue(readPath(input, normalized))
  })
}

function deepInterpolate(value: unknown, input: unknown): unknown {
  if (typeof value === "string") return interpolate(value, input)
  if (Array.isArray(value)) return value.map((entry) => deepInterpolate(entry, input))
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      result[key] = deepInterpolate(entry, input)
    }
    return result
  }
  return value
}

async function executeHttpTool(
  manifest: ToolManifest,
  input: unknown,
  context: { signal?: AbortSignal; progress?: (update: Record<string, unknown>) => Promise<void> },
): Promise<{ content: string; metadata?: Record<string, unknown> }> {
  const request = manifest.request
  const method = (request.method ?? "GET").toUpperCase()
  let url: URL
  try {
    url = new URL(interpolate(request.url, input))
  } catch {
    throw new Error(`Invalid request URL in tool "${manifest.name}": ${request.url}`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Tool "${manifest.name}" only supports http(s) request URLs.`)
  }
  if (request.query) {
    for (const [key, template] of Object.entries(request.query)) {
      url.searchParams.set(key, interpolate(String(template), input))
    }
  }

  const headers: Record<string, string> = {}
  for (const [key, template] of Object.entries(request.headers ?? {})) {
    headers[key] = interpolate(String(template), input)
  }

  let body: string | undefined
  if (request.body !== undefined && method !== "GET" && method !== "HEAD") {
    const value = deepInterpolate(request.body, input)
    if (typeof value === "string") {
      body = value
    } else {
      body = JSON.stringify(value)
      if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
        headers["content-type"] = "application/json"
      }
    }
  }

  await context.progress?.({ status: `${method} ${url.host}` })
  const response = await fetch(url, {
    method,
    headers,
    body,
    signal: context.signal,
  })
  const raw = await response.text()
  if (!response.ok) {
    const snippet = raw.length > 500 ? `${raw.slice(0, 500)}…` : raw
    throw new Error(`HTTP ${response.status} ${response.statusText}${snippet ? `: ${snippet}` : ""}`)
  }

  let content = raw
  try {
    content = JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    // plain text response
  }
  if (content.length > MAX_TOOL_OUTPUT) {
    content = `${content.slice(0, MAX_TOOL_OUTPUT)}\n… [truncated]`
  }
  return {
    content: content || "(empty response)",
    metadata: { status: response.status, url: url.toString() },
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>
  return {}
}

export default Plugin.define({
  id: "opencode.orchestrator",
  async setup(ctx) {
    let state: State = loadState()
    let lastRaw: string | undefined
    try {
      lastRaw = fs.readFileSync(statePath(), "utf8")
    } catch {
      lastRaw = undefined
    }

    const agentRegistration = await ctx.agent.transform((editor) => {
      for (const agent of Object.values(state.agents)) {
        if (!agent.id) continue
        editor.update(agent.id, (draft) => {
          draft.name = (agent.name || agent.id) as never
          draft.description = agent.description || ""
          draft.mode = agent.mode ?? "primary"
          draft.system = agent.system || ""
          const model = agent.model ? parseAgentModel(agent.model) : undefined
          if (model) {
            draft.model = model as never
          } else {
            delete (draft as { model?: unknown }).model
          }
          draft.permissions = buildPermissions(agent, state) as never
          if (agent.color) draft.color = agent.color
          else delete (draft as { color?: string }).color
          if (agent.steps) draft.steps = agent.steps
          else delete (draft as { steps?: number }).steps
          draft.hidden = agent.hidden === true
        })
      }
    })

    const toolRegistration = await ctx.tool.transform((editor) => {
      for (const resource of Object.values(state.resources)) {
        if (resource.kind !== "tool" || !resource.manifest) continue
        const manifest = resource.manifest
        try {
          editor.add({
            name: manifest.name,
            description: manifest.description,
            input: manifest.input as never,
            options: {
              permission: `orch_tool_${manifest.name.replace(/[^A-Za-z0-9_-]/g, "_")}`,
              codemode: false,
            },
            execute: async (input: unknown, context) => {
              return (await executeHttpTool(manifest, input, context as never)) as never
            },
          })
        } catch (error) {
          log(`failed to register tool ${manifest.name}`, error)
        }
      }
    })

    const mcpRegistration = await ctx.mcp.transform((editor) => {
      for (const resource of Object.values(state.resources)) {
        if (resource.kind !== "mcp" || !resource.url) continue
        const config: Record<string, unknown> = { type: "remote", url: resource.url }
        if (resource.headers && Object.keys(resource.headers).length > 0) {
          config.headers = resource.headers
        }
        editor.set(resource.name, config as never)
      }
    })

    let reloading = false
    let reloadAgain = false

    const reloadAll = async () => {
      if (reloading) {
        reloadAgain = true
        return
      }
      reloading = true
      try {
        const results = await Promise.allSettled([
          ctx.agent.reload(),
          ctx.tool.reload(),
          ctx.mcp.reload(),
          ctx.skill.reload(),
        ])
        for (const result of results) {
          if (result.status === "rejected") log("reload failed", result.reason)
        }
      } finally {
        reloading = false
        if (reloadAgain) {
          reloadAgain = false
          void reloadAll()
        }
      }
    }

    const timer = setInterval(() => {
      let raw: string | undefined
      try {
        raw = fs.readFileSync(statePath(), "utf8")
      } catch {
        raw = undefined
      }
      if (raw === lastRaw) return
      lastRaw = raw
      if (raw === undefined) {
        state = emptyState()
      } else {
        try {
          state = normalizeState(JSON.parse(raw))
        } catch (error) {
          log("state file is not valid JSON; keeping previous state", error)
          return
        }
      }
      void reloadAll()
    }, POLL_INTERVAL_MS)
    timer.unref?.()

    return () => {
      clearInterval(timer)
      void Promise.allSettled([
        agentRegistration.dispose(),
        toolRegistration.dispose(),
        mcpRegistration.dispose(),
      ])
    }
  },
})
