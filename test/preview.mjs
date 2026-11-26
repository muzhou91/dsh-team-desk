/**
 * Render the real client bundle to static HTML, for a screenshot only.
 *
 * Not part of `npm test`: every assertion lives in panel.test.mjs. This exists
 * so a style change can be looked at (queue and task center) without installing
 * the plugin:
 *
 *   node test/preview.mjs
 *   open /tmp/td-overview.html /tmp/td-tasks.html
 *
 * CSS and every component come from client.js; only React is replaced by a
 * one-pass renderer, and the snapshot is a fixture with two teams and
 * timestamps spread over a day so the timeline has something to show.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const dir = path.join(import.meta.dirname, '..')
const source = fs.readFileSync(path.join(dir, 'client.js'), 'utf8')
const cssStart = source.indexOf('const css = `') + 'const css = `'.length
const css = source.slice(cssStart, source.indexOf('`\n\n    const tagId = ', cssStart))

// ------------------------------------------------------------ react in a pass
const instances = new Map()
let cursor = 0
let current = null
const buttons = []

const slot = () => {
  const index = current.index
  current.index += 1
  return { instance: current, index }
}

const react = {
  createElement(type, props, ...children) {
    const merged = { ...(props ?? {}) }
    if (children.length > 0) merged.children = children.length === 1 ? children[0] : children
    return { type, props: merged }
  },
  useState(initial) {
    const { instance, index } = slot()
    if (instance.slots[index] === undefined) instance.slots[index] = { value: initial }
    const cell = instance.slots[index]
    return [cell.value, (next) => { cell.value = typeof next === 'function' ? next(cell.value) : next }]
  },
  useEffect(fn) {
    const { instance, index } = slot()
    if (instance.effects[index] !== undefined) return
    instance.effects[index] = true
    fn()
  },
  useCallback(fn) { slot(); return fn },
  Children: {
    toArray(children) {
      const out = []
      const walk = (node) => {
        if (node === null || node === undefined || node === false || node === true) return
        if (Array.isArray(node)) { node.forEach(walk); return }
        out.push(node)
      }
      walk(children)
      return out
    },
  },
}

const escape = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const kebab = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
const flat = (node) => {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flat).join(' ')
  return flat(node.props?.children)
}

function serialize(node, out) {
  if (node === null || node === undefined || node === false || node === true) return
  if (typeof node === 'string' || typeof node === 'number') { out.push(escape(node)); return }
  if (Array.isArray(node)) { node.forEach((child) => serialize(child, out)); return }

  if (typeof node.type === 'function') {
    const name = node.type.name || 'anonymous'
    const key = `${name}#${cursor++}`
    if (!instances.has(key)) instances.set(key, { slots: [], effects: {}, index: 0 })
    const instance = instances.get(key)
    const previous = current
    current = instance
    instance.index = 0
    const output = node.type(node.props ?? {})
    current = previous
    serialize(output, out)
    return
  }

  const props = node.props ?? {}
  const attrs = []
  for (const [key, value] of Object.entries(props)) {
    if (key === 'children' || key === 'key' || value === null || value === undefined || value === false) continue
    if (key.startsWith('on')) continue
    if (key === 'style') {
      attrs.push(`style="${Object.entries(value).map(([name, entry]) => `${kebab(name)}:${entry}`).join(';')}"`)
      continue
    }
    if (key === 'className') { attrs.push(`class="${escape(value)}"`); continue }
    if (value === true) { attrs.push(key); continue }
    attrs.push(`${key}="${escape(value)}"`)
  }
  if (node.type === 'button') buttons.push({ label: flat(props.children), onClick: props.onClick })
  out.push(`<${node.type}${attrs.length === 0 ? '' : ' ' + attrs.join(' ')}>`)
  if (node.type !== 'input') serialize(props.children, out)
  if (node.type !== 'input') out.push(`</${node.type}>`)
}

// ------------------------------------------------------------- the fixture
const now = '2026-11-15T15:40:00.000Z'
const at = (hour, minute = 0) => `2026-11-15T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`
const task = (fields) => ({
  team: 'team-signup', revision: 1, acceptance: '', blockedBy: [], deps: [], thread: [], verifyNote: '',
  acceptNote: '', createdAt: null, updatedAt: null, dispatchedAt: null, submittedAt: null, verifiedAt: null,
  acceptedAt: null, lane: 'dev', owner: null, ...fields,
})

const signupTasks = [
  task({ id: 'task-01', title: 'Define the signup acceptance criteria', lane: 'lead', status: 'done', owner: 'Avery', revision: 3, acceptance: 'A one-page spec with three testable criteria', createdAt: at(9, 5), updatedAt: at(9, 40), acceptedAt: at(9, 42) }),
  task({ id: 'task-02', title: 'Sketch the form and the empty states', lane: 'pm', status: 'done', owner: 'Mia', revision: 2, acceptance: 'Figma link in the thread, reviewed by the Lead', createdAt: at(9, 20), updatedAt: at(10, 55), acceptedAt: at(11, 2) }),
  task({ id: 'task-03', title: 'Build the signup form', lane: 'dev', status: 'claimed', owner: 'Dana', revision: 4, acceptance: 'pnpm test signup exits 0', deps: ['task-02'], createdAt: at(10, 30), updatedAt: at(14, 10), dispatchedAt: at(13, 40), thread: [{ from: 'lead', text: 'Email + password only for now.', at: at(13, 45) }] }),
  task({ id: 'task-04', title: 'Wire the password strength meter', lane: 'dev', status: 'open', owner: null, revision: 1, acceptance: 'Meter updates under 50ms', deps: ['task-03'], createdAt: at(11, 15), updatedAt: at(11, 15) }),
  task({ id: 'task-05', title: 'Extract the validation rules into a module', lane: 'dev', status: 'review', owner: 'Dana', revision: 5, acceptance: 'Rules are unit tested, 90% covered', createdAt: at(11, 40), updatedAt: at(14, 55), submittedAt: at(14, 55) }),
  task({ id: 'task-06', title: 'Write the e2e suite for signup', lane: 'tester', status: 'claimed', owner: 'Ash', revision: 2, acceptance: 'pnpm e2e signup exits 0 on CI', deps: ['task-03'], createdAt: at(12, 5), updatedAt: at(15, 20), dispatchedAt: at(15, 10) }),
  task({ id: 'task-07', title: 'Accessibility pass on the form', lane: 'tester', status: 'verified', owner: 'Ash', revision: 3, acceptance: 'No axe violations, keyboard reachable', verifyNote: 'axe 4.9 clean on staging', createdAt: at(12, 30), updatedAt: at(14, 20), verifiedAt: at(14, 20) }),
  task({ id: 'task-08', title: 'Instrument signup conversion events', lane: 'pm', status: 'review', owner: 'Mia', revision: 3, acceptance: 'Events visible in the funnel dashboard', createdAt: at(13, 0), updatedAt: at(15, 5), thread: [{ from: 'lead', text: 'Event names must match the analytics spec.', at: at(15, 5) }] }),
  // The intake gate: an offer that came back with a counter-proposal, waiting
  // for the Lead rather than for the member.
  task({ id: 'task-09', title: 'Split the validation copy into a shared module', lane: 'dev', status: 'proposed', owner: 'Dana', revision: 3, deps: ['task-03'], createdAt: at(13, 20), updatedAt: at(15, 40), dispatchedAt: at(15, 40), proposal: { by: 'Dana', at: at(15, 40), reason: 'One turn cannot cover the copy and its tests; narrow it or split it into two cards.', scope: ['src/copy'], acceptance: null } }),
]

const billingTasks = [
  task({ team: 'team-billing', id: 'task-11', title: 'Audit the current plan tables', lane: 'lead', status: 'done', owner: 'Rui', revision: 2, acceptance: 'Every column mapped to its new home', createdAt: at(9, 30), updatedAt: at(10, 10), acceptedAt: at(10, 12) }),
  task({ team: 'team-billing', id: 'task-12', title: 'Write the migration script', lane: 'dev', status: 'claimed', owner: 'Kim', revision: 3, acceptance: 'pnpm migrate --dry-run prints 0 diffs', deps: ['task-11'], createdAt: at(10, 20), updatedAt: at(14, 40), dispatchedAt: at(13, 55) }),
  task({ team: 'team-billing', id: 'task-13', title: 'Backfill invoices for Q3', lane: 'dev', status: 'open', owner: null, revision: 1, acceptance: 'Q3 totals match the ledger', deps: ['task-12'], createdAt: at(11, 0), updatedAt: at(11, 0) }),
  task({ team: 'team-billing', id: 'task-14', title: 'Double-entry reconcile check', lane: 'tester', status: 'review', owner: 'Ash', revision: 2, acceptance: 'Reconcile job exits 0 twice in a row', createdAt: at(12, 45), updatedAt: at(15, 30), submittedAt: at(15, 30) }),
]

const signupProject = {
  id: 'prj-signup-1',
  name: 'Login 1.0',
  goal: 'Login only: form, validation, e2e coverage and conversion events; signup comes next release.',
  createdAt: at(9, 0),
  tasks: 9,
  done: 2,
  percent: 22,
  groups: [
    { id: 'grp-spec', name: 'Clarification', kind: 'clarify', kindLabel: 'Clarification', lane: 'pm', deps: [], tasks: 2, done: 2, percent: 100, waitingOn: [] },
    { id: 'grp-ui', name: 'Front end', kind: 'frontend', kindLabel: 'Front end', lane: 'dev', deps: ['grp-spec'], tasks: 4, done: 0, percent: 0, waitingOn: [] },
    { id: 'grp-api', name: 'Back end', kind: 'backend', kindLabel: 'Back end', lane: 'dev', deps: ['grp-spec'], tasks: 1, done: 0, percent: 0, waitingOn: [] },
    { id: 'grp-qa', name: 'Tests', kind: 'test', kindLabel: 'Tests', lane: 'tester', deps: ['grp-ui', 'grp-api'], tasks: 2, done: 0, percent: 0, waitingOn: [{ id: 'grp-ui', name: 'Front end' }, { id: 'grp-api', name: 'Back end' }] },
  ],
}

const team = {
  id: 'team-signup',
  name: 'Signup revamp',
  goal: 'Ship the new signup page end to end: form, validation, e2e coverage and the conversion events — accepted after verification and signed off by the Lead.',
  owner: 'Avery',
  createdAt: at(9, 0),
  pendingInvites: 1,
  outbox: 0,
  presets: { lead: 'team-lead', pm: 'team-pm', dev: 'team-dev', tester: 'team-tester' },
  progress: { total: 9, done: 2, open: 1, proposed: 1, claimed: 2, review: 1, verified: 1, blocked: 2, unassigned: 1, percent: 22 },
  invites: [{ code: 'K7F2Q9', role: 'dev', memberName: 'Rui', note: 'Own the form', createdAt: at(13, 30), preset: 'team-dev' }],
  members: [
    { key: 'Avery', name: 'Avery', role: 'lead', preset: 'team-lead', origin: 'staffed', remote: false, online: true, status: 'idle', sessionId: 'session-4f1c2a90bb31', joinedAt: at(9, 0), lastSeenAt: now, lastSeenAgoMs: 4000, agentStatus: 'idle', inbox: 0, lane: 'lead', tasks: [] },
    { key: 'Mia', name: 'Mia', role: 'pm', preset: 'team-pm', origin: 'staffed', remote: false, online: true, status: 'working', sessionId: 'session-9a77e1d0c4f2', joinedAt: at(9, 8), lastSeenAt: now, lastSeenAgoMs: 2000, agentStatus: 'busy', inbox: 2, lane: 'pm', tasks: [] },
    { key: 'Dana', name: 'Dana', role: 'dev', preset: 'team-dev', origin: 'joined', remote: true, online: true, status: 'working', sessionId: null, joinedAt: at(10, 20), lastSeenAt: now, lastSeenAgoMs: 6000, agentStatus: 'busy', inbox: 1, lane: 'dev', tasks: [] },
    { key: 'Ash', name: 'Ash', role: 'tester', preset: 'team-tester', origin: 'joined', remote: true, online: false, status: 'offline', sessionId: null, joinedAt: at(12, 0), lastSeenAt: at(14, 30), lastSeenAgoMs: 4200000, agentStatus: null, inbox: 0, lane: 'tester', tasks: [] },
  ],
  asks: [{ id: 'ask-1', from: 'Dana', to: 'Avery', question: 'Is a 300ms debounce on the strength meter acceptable?', createdAt: at(14, 40) }],
  projects: [signupProject],
  tasks: signupTasks.map((entry) => {
    const placement = {
      'task-01': ['grp-spec', 'clarify', 'Clarification'],
      'task-02': ['grp-spec', 'clarify', 'Clarification'],
      'task-03': ['grp-ui', 'frontend', 'Front end'],
      'task-04': ['grp-ui', 'frontend', 'Front end'],
      'task-05': ['grp-ui', 'frontend', 'Front end'],
      'task-06': ['grp-qa', 'test', 'Tests'],
      'task-07': ['grp-qa', 'test', 'Tests'],
      'task-08': ['grp-api', 'backend', 'Back end'],
      'task-09': ['grp-ui', 'frontend', 'Front end'],
    }[entry.id]
    return placement === undefined
      ? { ...entry, projectId: null, groupId: null, groupKind: null, groupName: null }
      : { ...entry, projectId: 'prj-signup-1', groupId: placement[0], groupKind: placement[1], groupName: placement[2] }
  }),
}

const billing = {
  ...team,
  id: 'team-billing',
  name: 'Billing migration',
  goal: 'Move the plan and invoice tables to the new schema without losing a single cent, verified by the reconcile job.',
  owner: 'Rui',
  progress: { total: 4, done: 1, open: 1, proposed: 0, claimed: 1, review: 1, verified: 0, blocked: 2, unassigned: 1, percent: 25 },
  invites: [],
  asks: [],
  members: team.members.map((member) => ({ ...member, key: `B-${member.key}`, name: member.name })),
  tasks: billingTasks,
}

const snapshot = {
  kind: 'host',
  now,
  host: { mode: 'hub', url: 'http://127.0.0.1:8791', listen: '127.0.0.1', port: 8791, intervalMs: 20000, claimRetryMs: 300000, memberApproval: 'never' },
  me: { name: 'console', role: 'lead', console: true },
  notices: [
    { id: 'n1', teamId: 'team-signup', from: 'Dana', text: 'Signup form is at r4: email and password wired, strength meter still TODO.', at: at(14, 12) },
    { id: 'n2', teamId: 'team-billing', from: 'Kim', text: 'Dry run prints two diffs, both in the invoice table.', at: at(15, 22) },
  ],
  teams: [team, billing],
}

// ------------------------------------------------------------- the bundle
const registered = []
const dictionaries = new Map()
globalThis.setInterval = () => 1
globalThis.window = { __ModuleLoader__: { load: (entry) => registered.push(entry.factory(() => react)) } }
await import(pathToFileURL(path.join(dir, 'client.js')).href)
const bundle = registered[0]

const slots = new Map()
bundle.apply({
  get: (service) => (service === 'connection'
    ? { rpc: { async call(_endpoint, method) { return method === 'teamDesk/board' ? { ok: true, value: snapshot } : { ok: true, value: undefined } } } }
    : undefined),
  effect: (fn) => fn(),
  locale: {
    register: (name, dict) => dictionaries.set(name, dict),
    bind: (name) => {
      const dict = dictionaries.get(name)
      return (key, params) => (dict.en[key] ?? key).replace(/\{(\w+)\}/g, (_, field) => String(params?.[field] ?? ''))
    },
  },
  slots: { inject: (_name, fn) => fn(), register: (options, component) => slots.set(`${options.name}:${options.key ?? options.id}`, component) },
})

const render = (Page) => {
  cursor = 0
  buttons.length = 0
  const out = []
  serialize({ type: Page, props: {} }, out)
  return out.join('')
}

/** The board and the center load their snapshot on an effect; settle then draw. */
const settle = async (Page) => {
  let html = render(Page)
  for (let pass = 0; pass < 3 && !html.includes('td-metrics'); pass += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
    html = render(Page)
  }
  return html
}

const wrap = (html) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
:root{--dsw-font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;
  --dsw-font-family-mono:ui-monospace,SFMono-Regular,Menlo,monospace}
html,body{margin:0;background:#fff}
.td-page{height:auto!important;min-height:100vh}
.td-page--workspace{height:100vh!important;min-height:0}
${css}
</style></head><body>${html}</body></html>`

const page = slots.get('main:team-desk')
const shot = async (file, label) => {
  const html = await settle(page)
  fs.writeFileSync(`/tmp/td-${file}.html`, wrap(html))
  return html
}

// The project-follow list is the landing view now. Shoot it, then open the
// whole-workspace card to reach the detail views below.
let followHtml = render(page)
for (let pass = 0; pass < 3 && !followHtml.includes('td-projcard'); pass += 1) {
  await new Promise((resolve) => setTimeout(resolve, 5))
  followHtml = render(page)
}
fs.writeFileSync('/tmp/td-follow.html', wrap(followHtml))
const allButton = buttons.find((entry) => entry.label === 'All teams')
if (allButton === undefined) throw new Error('no whole-workspace card on the follow landing')
allButton.onClick()

// Overview first: the dashboard is the first detail view of the workspace.
await shot('overview', 'overview')

// Then one team, so the project menu and its groups are on screen.
const teamButton = buttons.find((entry) => entry.label.startsWith('Signup revamp'))
if (teamButton === undefined) throw new Error('no team button to open the project menu')
teamButton.onClick()
fs.writeFileSync('/tmp/td-project.html', wrap(await settle(page)))
const projectButton = buttons.find((entry) => entry.label.startsWith('Login 1.0'))
if (projectButton !== undefined) {
  projectButton.onClick()
  fs.writeFileSync('/tmp/td-project-scoped.html', wrap(await settle(page)))
}

/** Press a tab by label prefix, then draw whatever it opened. */
const tab = async (prefix, file, after) => {
  const button = buttons.find((entry) => entry.label.startsWith(prefix))
  if (button === undefined) throw new Error(`no tab ${prefix}`)
  button.onClick()
  let html = render(page)
  if (after !== undefined) {
    const row = buttons.find(after)
    if (row !== undefined) row.onClick()
    html = render(page)
  }
  fs.writeFileSync(`/tmp/td-${file}.html`, wrap(html))
}

await tab('Tasks', 'tasks', (entry) => entry.label.includes('Build the signup form'))
await tab('Timeline', 'timeline')
await tab('People', 'people')
await tab('Inbox', 'inbox')

// The assistant-message actions live outside .td-page, so draw them in a small
// message-tail mock with the popover open to check their styling in isolation.
const chatSlot = slots.get('conversation.chat.assistant-actions:team-desk-workbench')
if (chatSlot !== undefined) {
  const dict = dictionaries.get('teamDesk')
  const tChat = (key, params) => (dict?.en[key] ?? key).replace(/\{(\w+)\}/g, (_, field) => String(params?.[field] ?? ''))
  const sample = [
    'teams 1 · projects 1 · tasks 9',
    'open 1 · claimed 2 · review 1 · verified 1',
    '',
    '# Signup revamp',
    '  Login 1.0 (22%)',
    '    [claimed] Build the signup form — Dana',
    '    [open] Wire the password strength meter',
  ].join('\n')
  // Seed useState: slot 0 = busy, slot 1 = the open popover.
  instances.set('WorkbenchMessageActions#0', {
    slots: [{ value: false }, { value: { title: tChat('actContextTitle'), body: sample, ok: true } }],
    effects: {}, index: 0,
  })
  cursor = 0
  const out = []
  serialize({ type: chatSlot, props: { messageId: 'm-1', sessionId: 's-1', t: tChat } }, out)
  const tail = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{--dsw-font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;
  --dsw-font-family-mono:ui-monospace,SFMono-Regular,Menlo,monospace;
  --dsw-alias-brand-primary:#2563eb;--dsw-alias-bg-surface:#fff;--dsw-alias-bg-soft:#f7f9fc;
  --dsw-alias-fg-default:#1f2937;--dsw-alias-fg-muted:#5b667a;--dsw-alias-border-default:#e3e8f0}
html,body{margin:0;background:#f3f5f9;padding:6em 2em;font-family:var(--dsw-font-family)}
.mock{max-width:40em;margin:auto;padding:1em 1.2em;border:1px solid #e3e8f0;border-radius:.7em;background:#fff;text-align:right}
.mock p{margin:0 0 .6em;color:#5b667a;font-size:14px}
.mock-row{display:flex;align-items:center;gap:8px;justify-content:flex-end;height:28px}
/* Force the first tooltip open for the screenshot. */
.mock .td-msgact-btn[data-tip]::after{content:attr(data-tip);position:absolute;top:calc(100% + 4px);left:50%;transform:translateX(-50%);
  z-index:100;width:max-content;box-sizing:border-box;padding:3px 7px;border-radius:var(--dsw-radius-sm,4px);
  background:var(--dsw-alias-tooltip-bg,#2b3039);color:var(--dsw-alias-tooltip-label,#fff);font-size:13px;line-height:20px;
  white-space:nowrap;pointer-events:none;box-shadow:0 2px 8px rgba(16,24,40,.18)}
${css}
</style></head><body><div class="mock"><p>Assistant message tail →</p><div class="mock-row"><button class="td-msgact-btn" type="button" aria-label="native copy"><svg viewBox="0 0 16 16" width="15" height="15" fill="none"><rect x="3" y="3" width="9" height="10" rx="1.5" stroke="currentColor"/><path d="M5 1.5h7a1.5 1.5 0 0 1 1.5 1.5v9" stroke="currentColor"/></svg></button>${out.join('')}</div></div></body></html>`
  fs.writeFileSync('/tmp/td-chat-actions.html', tail)
}
console.log('wrote /tmp/td-{follow,overview,project,project-scoped,tasks,timeline,people,inbox,chat-actions}.html')
process.exit(0)
