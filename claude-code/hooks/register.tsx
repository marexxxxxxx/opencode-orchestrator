import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Action, Args, Dialog, Reply, SessionTool, ToolInfo, Ui, View } from '../types'

const PANE = 'orchestrator'
const TITLE = 'Orchestrator'
const start: Ui = { tab: 'agents', selected: {}, dialogs: [], isBusy: false }
const view = atom({ plugin: 'orchestrator', key: 'view' } as const, null as View | null, { shape: 'view-1' })
const ui = atom({ plugin: 'orchestrator', key: 'ui' } as const, start, { shape: 'ui-1' })

type Registered = { spec: string; dispose: () => Promise<unknown> }

// What the person typed into the open form. Not in $.state: a write there
// would redraw the field under their cursor.
let draft: { [key: string]: string } = {}
const registered = new Map<string, Registered>()

async function call($: EngineInterface, cmd: string, args: Args = {}): Promise<Reply> {
  try {
    const ran = await $.process.run(['node', `${$.plugin.root}/dist/cli.mjs`, cmd], {
      stdin: JSON.stringify(args),
      timeoutMs: 240_000,
    })
    if (ran.exitCode !== 0) return { ok: false, error: ran.stderr.trim().slice(0, 500) || `node exited with ${ran.exitCode}` }

    return JSON.parse(ran.stdout) as Reply
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)

    return { ok: false, error: `Orchestrator needs Node.js 20 or newer on PATH. ${reason}` }
  }
}

/** What only the running session knows: built-in tools and connected MCP servers. */
async function sessionTools($: EngineInterface): Promise<Args> {
  try {
    const tools = (await $.tool.list()).map((tool): SessionTool => ({
      name: tool.name,
      description: tool.description.slice(0, 600),
      isPlugin: Boolean(tool.registeredBy),
    }))

    return tools.length ? { sessionTools: JSON.stringify(tools) } : {}
  } catch {
    return {}
  }
}

async function syncTools($: EngineInterface, tools: ToolInfo[]) {
  for (const [name, one] of registered) {
    if (tools.some(tool => tool.name === name)) continue
    registered.delete(name)
    await one.dispose()
  }
  for (const tool of tools) {
    const spec = JSON.stringify(tool)
    if (registered.get(tool.name)?.spec === spec) continue
    const { dispose } = await $.tool.register({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.input,
    })
    registered.set(tool.name, { spec, dispose })
  }
}

/** The first field or safe choice of the open dialog, else the selected row. */
function focusKey(now: Ui, data: View | null): string | undefined {
  const dialog = now.dialogs[now.dialogs.length - 1]
  if (dialog?.kind === 'form') return `field|${dialog.cmd}|${dialog.fields[0]?.key}`
  if (dialog) {
    const [action] = dialog.actions

    return action && !action.isDanger ? `dialog|${action.key}` : 'dialog|back'
  }
  const tab = data?.tabs.find(one => one.id === now.tab)
  const row = tab?.rows.find(one => one.key === now.selected[now.tab]) ?? tab?.rows[0]

  return row && `row|${row.key}`
}

/** What had the keyboard may be gone after a change: puts it where the person goes on. */
async function settleFocus($: EngineInterface) {
  const key = focusKey(await read($, ui), await read($, view))
  if (!key) return
  try {
    await $.ui.focus({ requestId: PANE, key })
  } catch {
    // The pane does not hold the keyboard: nothing to move.
  }
}

async function openTab($: EngineInterface, tab: string) {
  await update($, ui, now => ({ ...now, tab, notice: undefined }))
  await settleFocus($)
}

async function back($: EngineInterface) {
  await update($, ui, now => ({ ...now, dialogs: now.dialogs.slice(0, -1), notice: undefined }))
  await settleFocus($)
}

async function act($: EngineInterface, cmd: string, args?: Args) {
  if ((await read($, ui)).isBusy) return
  await update($, ui, now => ({ ...now, isBusy: true, notice: undefined }))
  let reply = await call($, cmd, { ...args, ...(await sessionTools($)) })
  if (reply.ok && reply.tools) {
    try {
      await syncTools($, reply.tools)
    } catch (error) {
      reply = { ...reply, message: `${reply.message ?? ''} A tool could not be registered: ${String(error)}`.trim() }
    }
  }
  if (!reply.ok) {
    const text = reply.error
    // The dialog stays, so nothing typed is lost.
    await update($, ui, now => ({ ...now, isBusy: false, notice: { text, isError: true } }))

    return
  }
  const { view: next, dialog, message } = reply
  draft = {}
  if (next) await update($, view, () => next)
  await update($, ui, now => ({
    ...now,
    isBusy: false,
    dialogs: dialog ? [dialog] : [],
    notice: message ? { text: message, isError: false } : undefined,
  }))
  await settleFocus($)
}

async function press($: EngineInterface, action: Action) {
  const { dialog, cmd, args } = action
  if (dialog) {
    draft = {}
    await update($, ui, now => ({ ...now, dialogs: [...now.dialogs, dialog], notice: undefined }))
    await settleFocus($)
  } else if (cmd) await act($, cmd, args)
}

async function submit($: EngineInterface, form: Extract<Dialog, { kind: 'form' }>) {
  const values = Object.fromEntries(form.fields.map(field => [field.key, draft[field.key] ?? field.value ?? '']))
  await act($, form.cmd, { ...form.args, ...values })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'orchestrator',
      description: 'Manage agents, skills, tools, MCP servers, plugins and libraries',
      aliases: ['orch'],
      immediate: true,
    })
    const reply = await call($, 'tools')
    if (reply.ok && reply.tools) await syncTools($, reply.tools)

    return next(e)
  })

  on('command.run', { command: 'orchestrator' }, async $ => {
    await update($, ui, now => ({ ...now, dialogs: [], isBusy: false, notice: undefined }))
    await $.ui.open({ id: PANE, title: TITLE, focus: true, placement: 'full', rows: 30 })
    await act($, 'view')
    // First run: go through what is already on this system, as in OpenCode.
    if ((await read($, view))?.isCleanupDone === false) await act($, 'cleanup.next')

    return {}
  })

  on('tool.run', { tool: /^mcp__orchestrator__/ }, async ($, e, next) => {
    const name = e.tool.replace(/^mcp__orchestrator__/, '')
    if (!registered.has(name)) return next(e)
    const { tool: _tool, tool_use_id: _id, ...input } = e as unknown as { [key: string]: unknown }
    const reply = await call($, 'tool.run', { tool: name, input: JSON.stringify(input) })
    if (!reply.ok) return { deny: reply.error }

    return { result: reply.content ?? '' }
  })

  // Walking the list with the arrows shows each row's details.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    if (e.element?.startsWith('row|')) {
      const key = e.element.slice(4)
      const now = await read($, ui)
      if (now.selected[now.tab] !== key) await update($, ui, one => ({ ...one, selected: { ...one.selected, [one.tab]: key } }))
    }

    return moved
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input } = $.ui.resolve(e)
    const data = await read($, view)
    const now = await read($, ui)
    const dialog = now.dialogs[now.dialogs.length - 1]
    const isWide = e.props.bodyColumns >= 90

    const lines = (list: string[]) =>
      list.flatMap(line => line.split('\n')).map(line => <Text wrap="wrap">{line || ' '}</Text>)
    const button = (action: Action, prefix: string) => (
      <Button
        key={`${prefix}|${action.key}`}
        label={action.hotkey ? `${action.label} (${action.hotkey})` : action.label}
        hotkey={action.hotkey}
        onPress={() => press($, action)}
      />
    )
    const status = (
      <Box flexDirection="column">
        {now.isBusy && <Text color="warning">Working…</Text>}
        {!now.isBusy && now.notice && (
          <Text wrap="wrap" color={now.notice.isError ? 'error' : 'success'}>
            {now.notice.text}
          </Text>
        )}
      </Box>
    )

    if (dialog) {
      const backButton = (
        <Button
          key="dialog|back"
          label={dialog.kind === 'menu' ? 'Back (b)' : 'Back'}
          hotkey={dialog.kind === 'menu' ? 'b' : undefined}
          onPress={() => back($)}
        />
      )
      // Choices without a hotkey are a list, one to a line.
      const isList = dialog.kind === 'menu' && dialog.actions.some(action => !action.hotkey)

      return (
        <Box flexDirection="column" gap={1}>
          <Text bold color="claude">{dialog.title}</Text>
          {dialog.kind === 'form' ? (
            <Box flexDirection="column" gap={1}>
              {lines(dialog.lines ?? [])}
              {dialog.fields.map((field, index) => (
                <Input
                  key={`field|${dialog.cmd}|${field.key}`}
                  label={field.label}
                  value={draft[field.key] ?? field.value ?? ''}
                  placeholder={field.placeholder}
                  rows={field.rows}
                  submitLabel={dialog.submit.toLowerCase()}
                  {...(index === 0 ? { autoFocus: true as const } : {})}
                  onInput={value => {
                    draft[field.key] = value
                  }}
                  onSubmit={value => {
                    draft[field.key] = value
                    void submit($, dialog)
                  }}
                />
              ))}
              <Box flexDirection="row" gap={1}>
                <Button key="dialog|submit" label={dialog.submit} variant="primary" onPress={() => submit($, dialog)} />
                {backButton}
              </Box>
            </Box>
          ) : (
            <Box flexDirection="column" gap={1}>
              <Box flexDirection={isList ? 'column' : 'row'} gap={isList ? 0 : 1} flexWrap={isList ? 'nowrap' : 'wrap'}>
                {dialog.actions.map(action => button(action, 'dialog'))}
                {backButton}
              </Box>
              <Box flexDirection="column">{lines(dialog.lines)}</Box>
            </Box>
          )}
          {status}
        </Box>
      )
    }

    const tab = data?.tabs.find(one => one.id === now.tab) ?? data?.tabs[0]
    if (!data || !tab) return <Box flexDirection="column">{now.notice || now.isBusy ? status : <Text dimColor>Run /orchestrator to load.</Text>}</Box>
    const row = tab.rows.find(one => one.key === now.selected[tab.id]) ?? tab.rows[0]

    // Only the rows around the selected one, so its details stay in sight.
    const size = Math.max(6, e.props.scroll.bodyRows - 8)
    const at = row ? tab.rows.indexOf(row) : 0
    const first = Math.max(0, Math.min(at - Math.floor(size / 2), tab.rows.length - size))
    const shown = tab.rows.slice(first, first + size)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          {data.tabs.map((one, index) => (
            <Button
              key={`tab|${one.id}`}
              plain
              hotkey={String(index + 1)}
              dimColor={one.id !== tab.id}
              onPress={() => openTab($, one.id)}
            >
              {`${one.id === tab.id ? '▸' : ''}${one.title} ${one.rows.length}`}
            </Button>
          ))}
        </Box>
        <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
          {tab.actions.map(action => button(action, `${tab.id}-tab`))}
          {/* Where a tab and its row share a key, the row's action keeps its label but not the key. */}
          {row?.actions.map(action =>
            button(tab.actions.some(one => one.hotkey === action.hotkey) ? { ...action, hotkey: undefined } : action, `${tab.id}-row`),
          )}
        </Box>
        {status}
        {tab.rows.length === 0 ? (
          <Text dimColor>{tab.hint}</Text>
        ) : (
          <Box flexDirection={isWide ? 'row' : 'column'} gap={isWide ? 2 : 1}>
            <Box flexDirection="column" flexShrink={0} width={isWide ? '40%' : '100%'}>
              {first > 0 && <Text dimColor>{`  ↑ ${first} more`}</Text>}
              {shown.map(one => (
                <Button
                  key={`row|${one.key}`}
                  plain
                  onPress={() => update($, ui, last => ({ ...last, selected: { ...last.selected, [tab.id]: one.key } }))}
                >
                  {`${one.key === row?.key ? '▸ ' : '  '}${one.title}`} <Text dimColor>{one.tag ?? ''}</Text>
                </Button>
              ))}
              {first + size < tab.rows.length && <Text dimColor>{`  ↓ ${tab.rows.length - first - size} more`}</Text>}
            </Box>
            {row && (
              <Box flexDirection="column" flexGrow={1} flexShrink={1}>
                <Text bold>{row.title}</Text>
                {lines(row.detail)}
              </Box>
            )}
          </Box>
        )}
      </Box>
    )
  })
}
