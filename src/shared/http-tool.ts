import type { ToolManifest } from "./state.ts"

const MAX_TOOL_OUTPUT = 40_000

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

export async function executeHttpTool(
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
