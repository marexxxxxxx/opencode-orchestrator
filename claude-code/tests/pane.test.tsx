import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import type { Reply, View } from '../types'

const PANE = {
  plugin: 'orchestrator',
  component: 'Pane',
  requestId: 'orchestrator',
  props: {
    title: 'Orchestrator',
    isFocused: true,
    bodyColumns: 120,
    placement: 'full',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const COMMAND = {
  command: 'orchestrator',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 160 },
} as const

const form = {
  kind: 'form' as const,
  title: 'New agent',
  submit: 'Create',
  cmd: 'agent.create',
  fields: [{ key: 'name', label: 'Name' }, { key: 'system', label: 'System prompt', rows: 4 }],
}
const view: View = {
  isCleanupDone: true,
  tabs: [
    {
      id: 'agents',
      title: 'Agents',
      hint: 'No agents yet.',
      actions: [{ key: 'new', label: 'New agent', hotkey: 'a', dialog: form }],
      rows: [
        { key: 'agent:one', title: 'One', detail: ['First agent'], actions: [] },
        { key: 'agent:two', title: 'Two', detail: ['Second agent'], actions: [] },
      ],
    },
    { id: 'skills', title: 'Skills', hint: 'No skills yet.', actions: [], rows: [] },
  ],
}
const weather = { name: 'weather', description: 'Weather', input: { type: 'object', properties: {} } }

type Call = { cmd: string; args: { [key: string]: unknown } }

let focused: string[] = []

/** Stands for the engine and for `node cli.mjs`. */
function host(on: On, answer: (call: Call) => Reply) {
  const calls: Call[] = []
  focused = []
  on('command.register', () => ({ value: { command: 'orchestrator' } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__orchestrator__${e.name}` } }))
  on('ui.focus', { plugin: '*' }, (_, e) => {
    focused.push(e.element ?? '')

    return {}
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    const call = { cmd: e.argv[2] ?? '', args: JSON.parse(e.init?.stdin ?? '{}') as Call['args'] }
    calls.push(call)

    return { value: { exitCode: 0, stdout: JSON.stringify(answer(call)), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  return calls
}

test('the command loads the view, and every surface draws it', async ($, on) => {
  host(on, () => ({ ok: true, view, tools: [] }))
  await $.command.run(COMMAND)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /First agent/ }))?.text).toBe('First agent')
    await ui.unmount()
  }
})

test('a form sends what was typed, and an error keeps it open', async ($, on) => {
  const calls = host(on, ({ cmd }) => (cmd === 'agent.create' ? { ok: false, error: 'Id is taken' } : { ok: true, view, tools: [] }))
  await $.command.run(COMMAND)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'agents-tab|new' })
  expect(focused.at(-1)).toBe('field|agent.create|name')
  await ui.input({ key: 'field|agent.create|name', text: 'Reviewer' })
  await ui.press({ key: 'dialog|submit' })

  expect(calls.at(-1)).toEqual({ cmd: 'agent.create', args: { name: 'Reviewer', system: '' } })
  expect((await ui.find({ type: 'Text', text: /Id is taken/ }))?.text).toBe('Id is taken')
  expect((await ui.find({ key: 'field|agent.create|name' }))?.props.value).toBe('Reviewer')
  await ui.unmount()
})

test('an installed HTTP tool is registered and runs through the CLI', async ($, on) => {
  const calls = host(on, ({ cmd }) => (cmd === 'tool.run' ? { ok: true, content: 'sunny' } : { ok: true, tools: [weather] }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ran = await $.tool.run({ tool: 'mcp__orchestrator__weather', tool_use_id: 't1', city: 'Berlin' })

  expect(ran.result).toBe('sunny')
  expect(calls.at(-1)).toEqual({ cmd: 'tool.run', args: { tool: 'weather', input: '{"city":"Berlin"}' } })
})

test('the tools of the session go along with a command', async ($, on) => {
  const calls = host(on, () => ({ ok: true, view, tools: [] }))
  on('tool.list', () => ({ value: [{ name: 'Read', description: 'Reads a file', mcp: false }] }))
  await $.command.run(COMMAND)

  expect(JSON.parse(String(calls.at(-1)?.args.sessionTools))).toEqual([{ name: 'Read', description: 'Reads a file', isPlugin: false }])
})
