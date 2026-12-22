import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, test } from "node:test"
import { detectSource, parseSkillsCommand, updateResourceInState, upsertSkillResource } from "../src/shared/install.ts"
import { emptyState } from "../src/shared/state.ts"

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const files: Record<string, string> = {
  "README.md": "x",
  "skills/engineering/tdd/SKILL.md": "---\nname: tdd\ndescription: Test first\n---\nSee [tests](tests.md)",
  "skills/engineering/tdd/tests.md": "good tests",
  "skills/engineering/tdd/agents/openai.yaml": "a: 1",
  "skills/engineering/tdd/logo.png": "binary",
  "skills/misc/other/SKILL.md": "---\nname: other\n---\nx",
}

function fakeGithub() {
  const requested: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    requested.push(url)
    if (url.startsWith("https://api.github.com/repos/o/skills/git/trees/")) {
      return Response.json({ tree: Object.keys(files).map((file) => ({ path: file, type: "blob", mode: "100644" })) })
    }
    const file = url.match(/^https:\/\/raw\.githubusercontent\.com\/o\/skills\/[^/]+\/(.+)$/)?.[1]
    return file && files[file] ? new Response(files[file]) : new Response("", { status: 404 })
  }) as typeof fetch
  return requested
}

test("skills commands are recognized in their usual spellings", () => {
  const tdd = { source: "https://github.com/mattpocock/skills", skills: ["tdd"] }
  assert.deepEqual(parseSkillsCommand("npx skills add https://github.com/mattpocock/skills --skill tdd"), tdd)
  assert.deepEqual(parseSkillsCommand("$ npx -y skills@latest add https://github.com/mattpocock/skills --skill='tdd' -g -a opencode claude-code -y"), tdd)
  assert.deepEqual(parseSkillsCommand("pnpm dlx skills add o/r -s a b"), { source: "o/r", skills: ["a", "b"] })
  assert.deepEqual(parseSkillsCommand("bunx skills add o/r@a"), { source: "o/r", skills: ["a"] })
  assert.deepEqual(parseSkillsCommand("npx skills add o/r --skill '*'"), { source: "o/r", skills: [] })
  for (const other of ["https://github.com/o/skills", "npx other add o/r", "npm:skills", "skills add o/r"]) assert.equal(parseSkillsCommand(other), undefined, other)
})

test("one named skill comes with its whole folder and can be updated", async () => {
  process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "orch-skills-"))
  const requested = fakeGithub()
  const found = await detectSource("npx skills add https://github.com/o/skills --skill tdd")
  assert.ok(found.kind === "skill")
  assert.deepEqual(Object.keys(found.skill.files).sort(), ["SKILL.md", "agents/openai.yaml", "tests.md"])
  assert.ok(!requested.some((url) => url.includes("other") || url.includes("logo")))

  const state = emptyState()
  const resource = upsertSkillResource(state, found.skill)
  files["skills/engineering/tdd/tests.md"] = "better tests"
  await updateResourceInState(state, resource.id)
  assert.equal(fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME, "opencode", "skills", "tdd", "tests.md"), "utf8"), "better tests")
  fs.rmSync(process.env.XDG_CONFIG_HOME, { recursive: true })
})

test("without a name the skills are offered, with a folder only those in it", async () => {
  fakeGithub()
  const all = await detectSource("npx skills add o/skills")
  assert.ok(all.kind === "skill-catalog")
  assert.deepEqual(all.catalog.entries.map((entry) => entry.name).sort(), ["other", "tdd"])
  const one = await detectSource("npx skills add https://github.com/o/skills/tree/main/skills/misc/other")
  assert.ok(one.kind === "skill" && one.skill.skillId === "other")
})

test("an unknown skill or host is explained", async () => {
  fakeGithub()
  await assert.rejects(detectSource("npx skills add o/skills --skill nope"), /nope\. Available: .*tdd/)
  await assert.rejects(detectSource("npx skills add https://gitlab.com/o/r"), /Only GitHub/)
})
