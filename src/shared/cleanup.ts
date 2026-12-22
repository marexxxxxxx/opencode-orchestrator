import fs from "node:fs"
import path from "node:path"
import { nowIso, orchestratorDir } from "./state.ts"

export interface CleanupProgress {
  version: 1
  /** True once the user saved, kept all, deleted all or reviewed every item. */
  completed: boolean
  /** Item keys the user decided to keep (skipped on the next wizard run). */
  kept: string[]
  /** Item keys deleted through the wizard (for the summary). */
  deleted: string[]
  createdAt?: string
  updatedAt?: string
  completedAt?: string
}

export function cleanupProgressPath(): string {
  return path.join(orchestratorDir(), "setup.json")
}

export function emptyCleanupProgress(): CleanupProgress {
  return { version: 1, completed: false, kept: [], deleted: [] }
}

export function loadCleanupProgress(): CleanupProgress {
  try {
    const raw = JSON.parse(fs.readFileSync(cleanupProgressPath(), "utf8")) as Partial<CleanupProgress>
    if (!raw || typeof raw !== "object") return emptyCleanupProgress()
    return {
      version: 1,
      completed: raw.completed === true,
      kept: Array.isArray(raw.kept) ? raw.kept.filter((value): value is string => typeof value === "string") : [],
      deleted: Array.isArray(raw.deleted) ? raw.deleted.filter((value): value is string => typeof value === "string") : [],
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
      completedAt: typeof raw.completedAt === "string" ? raw.completedAt : undefined,
    }
  } catch {
    return emptyCleanupProgress()
  }
}

export function saveCleanupProgress(progress: CleanupProgress): CleanupProgress {
  const dir = orchestratorDir()
  fs.mkdirSync(dir, { recursive: true })
  const next: CleanupProgress = {
    ...progress,
    version: 1,
    kept: Array.from(new Set(progress.kept)),
    deleted: Array.from(new Set(progress.deleted)),
    createdAt: progress.createdAt ?? nowIso(),
    updatedAt: nowIso(),
  }
  const target = cleanupProgressPath()
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 })
  fs.renameSync(tmp, target)
  return next
}

export function cleanupCompleted(): boolean {
  return loadCleanupProgress().completed
}
