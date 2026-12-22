/**
 * What the Node side (src/claude) answers and the Claude Code pane draws.
 * Everything is plain JSON; the pane holds no logic about agents or blocks.
 */
export type Args = { [key: string]: string | string[] | boolean }

export type Field = {
  key: string
  label: string
  value?: string
  placeholder?: string
  /** Two or more make a multi-line field. */
  rows?: number
}

export type Action = {
  key: string
  label: string
  hotkey?: string
  isDanger?: boolean
  /** Runs this command... */
  cmd?: string
  args?: Args
  /** ...or opens this dialog first. */
  dialog?: Dialog
}

export type Dialog =
  | { kind: 'form'; title: string; lines?: string[]; fields: Field[]; submit: string; cmd: string; args?: Args }
  | { kind: 'menu'; title: string; lines: string[]; actions: Action[] }

export type Row = {
  key: string
  title: string
  tag?: string
  detail: string[]
  actions: Action[]
}

export type Tab = {
  id: string
  title: string
  /** Shown while the tab has no rows. */
  hint: string
  rows: Row[]
  actions: Action[]
}

export type View = { tabs: Tab[]; isCleanupDone: boolean }

export type ToolInfo = { name: string; description: string; input: { [key: string]: unknown } }

/** A tool of the running session, sent along as JSON in the argument `sessionTools`. */
export type SessionTool = { name: string; description: string; isPlugin: boolean }

export type Reply =
  | { ok: true; message?: string; view?: View; dialog?: Dialog; tools?: ToolInfo[]; content?: string }
  | { ok: false; error: string }

export type Ui = {
  tab: string
  /** The selected row of each tab. */
  selected: { [tab: string]: string }
  /** Open dialogs, the last one on top. */
  dialogs: Dialog[]
  isBusy: boolean
  notice?: { text: string; isError: boolean }
}

declare module 'claude-code' {
  interface PluginState {
    orchestrator: { view: Shaped<View | null>; ui: Shaped<Ui> }
  }
}
