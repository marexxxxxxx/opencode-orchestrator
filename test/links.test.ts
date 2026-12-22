import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { validateBundle } from "../src/shared/bundle.ts"
import { removeExisting, scanExisting, type ExistingItem } from "../src/shared/existing.ts"
import { ensureLink, linkId, linkResource, linkTargetOf } from "../src/shared/links.ts"
import { attachToAgent, createAgent, removeResource } from "../src/shared/ops.ts"
import { buildPermissions } from "../src/shared/permissions.ts"
import { emptyState, normalizeState } from "../src/shared/state.ts"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "orch-links-"))
const config = path.join(root, "opencode")
process.env.XDG_CONFIG_HOME = root
after(() => fs.rmSync(root, { recursive: true, force: true }))
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}
const skillFile = path.join(config, "skills", "byhand", "SKILL.md")

function setup() {
  write(skillFile, "---\nname: byhand\ndescription: Mine\n---\nx")
  write(path.join(config, "tools", "lint.ts"), "export default {}")
  write(path.join(config, "opencode.json"), JSON.stringify({ mcp: { servers: { "my docs": { type: "remote", url: "https://mcp.example.com/mcp" } } }, tools: { "github*": true } }))
  const state = emptyState()
  createAgent(state, { name: "Planner" })
  const items = scanExisting(state).items.filter((item) => path.resolve(JSON.stringify(item)).includes(config))
  for (const item of items) {
    const target = linkTargetOf(item)
    if (target) attachToAgent(state, "planner", ensureLink(state, linkResource(target)).id)
  }
  return { state: normalizeState(JSON.parse(JSON.stringify(state))), items }
}

test("OpenCode agents get access to linked items, which stay unmanaged", () => {
  const { state, items } = setup()
  const allowed = buildPermissions(state.agents.planner, state).filter((rule) => rule.effect === "allow").map((rule) => `${rule.action} ${rule.resource}`)
  for (const rule of ["skill byhand", "my_docs_* *", "lint *", "lint_* *"]) assert.ok(allowed.includes(rule), rule)
  assert.ok(!allowed.some((rule) => rule.startsWith("github")))
  // Without a URL the server plugin does not register the MCP server a second time.
  assert.equal(state.resources[linkId("mcp", "my docs")].url, undefined)
  assert.ok(scanExisting(state).items.filter((item) => items.some((one) => one.key === item.key)).every((item) => !item.managed))
})

test("unlinking keeps the files; deleting the item removes the link", () => {
  const { state, items } = setup()
  removeResource(state, linkId("skill", "byhand"))
  assert.ok(fs.existsSync(skillFile))
  assert.deepEqual(state.agents.planner.attached.filter((id) => id.startsWith("skill:")), [])

  const again = setup()
  const skill = items.find((item: ExistingItem) => item.kind === "skill")!
  const { nextState, stateChanged } = removeExisting(skill, again.state)
  assert.ok(stateChanged && !nextState.resources[linkId("skill", "byhand")])
})

test("a link does not keep a managed skill's folder alive, and a bundle cannot bring links", () => {
  const { state } = setup()
  state.resources["skill:byhand"] = { id: "skill:byhand", kind: "skill", name: "byhand", skillId: "byhand", installedAt: "", updatedAt: "" }
  removeResource(state, "skill:byhand")
  assert.ok(!fs.existsSync(skillFile))
  const link = linkResource({ kind: "tool", name: "Bash", toolNames: ["Bash"] })
  assert.deepEqual(validateBundle({ format: "opencode-orchestrator/bundle", version: 1, agent: { id: "x" }, resources: [link] }).resources, [])
})
