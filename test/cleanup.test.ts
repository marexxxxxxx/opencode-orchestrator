import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, before, test } from "node:test"
import {
  cleanupCompleted,
  cleanupProgressPath,
  emptyCleanupProgress,
  loadCleanupProgress,
  saveCleanupProgress,
} from "../src/shared/cleanup.ts"

let root = ""
let previousXdg: string | undefined

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "orch-cleanup-"))
  previousXdg = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, "config")
})

after(() => {
  if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = previousXdg
  fs.rmSync(root, { recursive: true, force: true })
})

test("cleanup progress defaults to incomplete when no setup file exists", () => {
  assert.equal(cleanupProgressPath(), path.join(root, "config", "opencode", "orchestrator", "setup.json"))
  assert.deepEqual(loadCleanupProgress(), emptyCleanupProgress())
  assert.equal(cleanupCompleted(), false)
})

test("cleanup progress round-trips, dedupes keys and writes 0600 atomically", () => {
  const saved = saveCleanupProgress({
    version: 1,
    completed: false,
    kept: ["agent:one", "agent:one", "skill:two"],
    deleted: ["mcp:old", "mcp:old"],
  })
  assert.deepEqual(saved.kept, ["agent:one", "skill:two"])
  assert.deepEqual(saved.deleted, ["mcp:old"])
  assert.ok(saved.createdAt && saved.updatedAt)
  assert.equal(saved.completed, false)
  assert.equal(fs.existsSync(cleanupProgressPath()), true)
  assert.equal(fs.statSync(cleanupProgressPath()).mode & 0o777, 0o600)

  const loaded = loadCleanupProgress()
  assert.equal(loaded.completed, false)
  assert.deepEqual(loaded.kept, ["agent:one", "skill:two"])
  assert.deepEqual(loaded.deleted, ["mcp:old"])
  assert.equal(cleanupCompleted(), false)

  saveCleanupProgress({
    ...loaded,
    completed: true,
    completedAt: new Date().toISOString(),
  })
  assert.equal(cleanupCompleted(), true)
  assert.ok(loadCleanupProgress().completedAt)
})

test("corrupt or malformed setup files fall back to empty progress", () => {
  fs.writeFileSync(cleanupProgressPath(), "{ not json")
  assert.deepEqual(loadCleanupProgress(), emptyCleanupProgress())
  fs.writeFileSync(cleanupProgressPath(), JSON.stringify({ completed: true, kept: [1, "ok"], deleted: "nope" }))
  const loaded = loadCleanupProgress()
  assert.equal(loaded.completed, true)
  assert.deepEqual(loaded.kept, ["ok"])
  assert.deepEqual(loaded.deleted, [])
})
