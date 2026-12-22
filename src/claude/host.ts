import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { setHostPaths } from "../shared/state.ts"

export class HostError extends Error {}

export function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".claude")
}

/** The file that holds user and local MCP servers. Read only: Claude Code itself writes to it all the time. */
export function claudeJsonPath(): string {
  const custom = process.env.CLAUDE_CONFIG_DIR?.trim()
  return custom ? path.join(custom, ".claude.json") : path.join(os.homedir(), ".claude.json")
}

export function agentsDir(): string {
  return path.join(claudeDir(), "agents")
}

export function useClaudeHost(): void {
  setHostPaths({
    orchestratorDir: path.join(claudeDir(), "orchestrator"),
    skillsDir: path.join(claudeDir(), "skills"),
  })
}

/** Runs `claude <args>`; settings the CLI owns are only ever changed through it. */
export function runClaude(args: string[], options: { input?: string; cwd?: string } = {}): string {
  const result = spawnSync(process.env.ORCHESTRATOR_CLAUDE_BIN || "claude", args, {
    encoding: "utf8",
    input: options.input,
    cwd: options.cwd,
    timeout: 180_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error) throw new HostError(`Could not run claude ${args.slice(0, 2).join(" ")}: ${result.error.message}`)
  if (result.status !== 0) {
    const reason = (result.stderr || result.stdout || "").trim().slice(0, 600)
    throw new HostError(`claude ${args.slice(0, 2).join(" ")} failed: ${reason || `exit code ${result.status}`}`)
  }
  return result.stdout
}

export function writeAtomic(file: string, content: string, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, content, { mode })
  fs.renameSync(tmp, file)
}

export function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

export function readJson(file: string): unknown {
  const text = readText(file)
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
