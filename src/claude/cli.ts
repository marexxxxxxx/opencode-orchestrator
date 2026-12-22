/**
 * `node cli.mjs <command>`: arguments as JSON on stdin, one JSON reply on stdout.
 * The Claude Code mod calls it, as a mod itself has no access to Node.
 */
import { text } from "node:stream/consumers"
import type { Args } from "../../claude-code/types/index.d.ts"
import { run } from "./commands.ts"

const input = (await text(process.stdin)).trim()
const reply = await run(process.argv[2] ?? "view", input ? (JSON.parse(input) as Args) : {}, process.cwd())
process.stdout.write(JSON.stringify(reply))
