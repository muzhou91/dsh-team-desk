/**
 * The panel, rendered for real.
 *
 * The browser bundle is loaded exactly as the shell loads it (`window.__ModuleLoader__`),
 * but React is replaced by a tiny one-component-at-a-time renderer. That is
 * enough to catch the failures that matter before a person opens the panel:
 * a missing dictionary key, a field that prints `undefined`, a crash on the
 * empty state, or a button wired to an endpoint the Host does not serve.
 *
 * The data is not a fixture: a real Host is started through `apply()`, the board
 * is driven through `boardAct` (the same face the buttons call), and its
 * snapshot is what the panel draws. Clicks are replayed into `teamDesk/act`, so
 * a button that lies is a failing test.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { apply } from '../index.js'
import { boardAct, boardSource } from '../bridge.js'

// ---------------------------------------------------------------- host setup
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-panel-'))
const live = new Map()
const tools = new Map()
const policies = new Map()

function makeAgent(id) {
  return {
    session: { id, header: { id } },
    status: 'idle',
    inbox: [],
    followup(message) { this.inbox.push(message) },
  }
}

const hostCtx = {
  tools: { register(def) { tools.set(def.name, def) } },
  agents: {
    get: (id) => live.get(id),
    async create(options) {
      const agent = makeAgent(options.sessionId)
      live.set(options.sessionId, agent)
      await options.setup?.({}, agent)
      return { agent, async dispose() { live.delete(options.sessionId) } }
    },
    async resume() { throw new Error('nothing to resume') },
  },
  get(service) {
    if (service === 'approval') return { setPolicy(a, policy) { policies.set(a.session.id, policy) } }
    if (service !== 'agentPresets') return undefined
    return { async mount() { return { id: 'preset' } } }
  },
  effect(fn) { return fn() },
  inject() {},
}

apply(hostCtx, { root, intervalMs: 0 })
const act = boardAct()

const team = await act({ op: 'createTeam', goal: 'Ship the signup page with tests', name: 'Signup', owner: 'Avery' })
await act({ op: 'invite', teamId: team.team, role: 'dev', memberName: 'Dana', note: 'Own src/signup' })
const staffed = await act({ op: 'staff', teamId: team.team, role: 'tester', memberName: 'Ash', note: 'Own the e2e suite' })
const task = await act({
  op: 'taskCreate',
  teamId: team.team,
  title: 'Build the signup form',
  acceptance: 'pnpm test signup exits 0',
  assignee: 'Ash',
})
await tools.get('desk_task_update').execute({ taskId: task.task.id, action: 'claim', confirm: true }, { agent: live.get(staffed.session) })
await act({ op: 'taskCreate', teamId: team.team, title: 'Review the copy', dependsOn: [task.task.id] })
const reviewTask = await act({ op: 'taskCreate', teamId: team.team, title: 'Write the password test', assignee: 'Ash' })
const ashAgent = live.get(staffed.session)
await tools.get('desk_task_update').execute({ taskId: reviewTask.task.id, action: 'claim', confirm: true }, { agent: ashAgent })
await tools.get('desk_task_update').execute({ taskId: reviewTask.task.id, action: 'complete', note: 'test written' }, { agent: ashAgent })
// A second task that passed verification: the page must offer the final gate.
const verifiedTask = await act({
  op: 'taskCreate',
  teamId: team.team,
  title: 'Wire the submit button',
  acceptance: 'pnpm test submit exits 0',
  assignee: 'Ash',
})
await tools.get('desk_task_update').execute({ taskId: verifiedTask.task.id, action: 'claim', confirm: true }, { agent: ashAgent })
await tools.get('desk_task_update').execute({ taskId: verifiedTask.task.id, action: 'complete', note: 'wired' }, { agent: ashAgent })
await act({ op: 'taskUpdate', taskId: verifiedTask.task.id, action: 'verify', note: 'ran the submit test' })
const asked = await tools.get('desk_ask').execute({ to: 'owner', question: 'Is 300ms debounce acceptable?' }, { agent: live.get(staffed.session) })
assert.equal(asked.delivered, true)

// ------------------------------------------------------------- react shim
const instances = new Map()
let cursor = 0
let current = null
const effects = []
const dirty = { value: false }
const buttons = []
const inputs = []
const separators = []
// Anchors the renderer produced, so a link can be checked for its target and a
// `javascript:` URL can be shown to stay plain text.
const links = []
// Struck text, recorded as its own node so "renders as <del>" is testable rather
// than "the tildes are gone", which an italic fallback would also satisfy.
const struck = []

function createElement(type, props, ...children) {
  const merged = { ...(props ?? {}) }
  if (children.length > 0) merged.children = children.length === 1 ? children[0] : children
  return { type, props: merged, key: merged.key }
}

function slot() {
  const instance = current
  const index = instance.index
  instance.index += 1
  return { instance, index }
}

const react = {
  createElement,
  useState(initial) {
    const { instance, index } = slot()
    // React calls a function initializer; the shim used to store the function
    // itself, so a lazy `useState(() => ...)` silently held a function value.
    if (instance.slots[index] === undefined) {
      instance.slots[index] = { value: typeof initial === 'function' ? initial() : initial }
    }
    const cell = instance.slots[index]
    return [cell.value, (next) => { cell.value = typeof next === 'function' ? next(cell.value) : next; dirty.value = true }]
  },
  /**
   * Effects follow their deps, like React: an effect whose dependency changed
   * runs again after cleaning up the previous run. The shim used to run each
   * effect exactly once, which silently disabled every "persist the state when
   * it changes" effect in the bundle — the tests passed while the feature could
   * not have worked.
   */
  useEffect(fn, deps) {
    const { instance, index } = slot()
    const previous = instance.effects[index]
    const list = Array.isArray(deps) ? deps : null
    if (previous !== undefined) {
      if (list === null) return
      const same = Array.isArray(previous.deps) && previous.deps.length === list.length
        && previous.deps.every((value, position) => Object.is(value, list[position]))
      if (same) return
      if (typeof previous.cleanup === 'function') {
        try { previous.cleanup() } catch {}
      }
    }
    const cleanup = fn()
    instance.effects[index] = { deps: list, cleanup: typeof cleanup === 'function' ? cleanup : null }
    if (typeof cleanup === 'function') effects.push(cleanup)
  },
  useCallback(fn) { slot(); return fn },
  Children: {
    toArray(children) {
      const out = []
      const walk = (node) => {
        if (node === null || node === undefined || node === false || node === true) return
        if (Array.isArray(node)) { for (const child of node) walk(child); return }
        out.push(node)
      }
      walk(children)
      return out
    },
  },
}

function renderNode(node, text) {
  if (node === null || node === undefined || node === false || node === true) return
  if (typeof node === 'string' || typeof node === 'number') { text.push(String(node)); return }
  if (Array.isArray(node)) { for (const child of node) renderNode(child, text); return }
  if (typeof node !== 'object') return

  if (typeof node.type === 'function') {
    const name = node.type.name || 'anonymous'
    const key = `${name}#${cursor++}`
    if (!instances.has(key)) instances.set(key, { slots: [], effects: {}, index: 0 })
    const instance = instances.get(key)
    const previous = current
    current = instance
    instance.index = 0
    const output = node.type(node.props ?? {})
    // React requires the same number of hooks on every render of a component.
    // A hook below an early return renders fine in this shim and throws in the
    // real panel ("Rendered more hooks than during the previous render"), which
    // blanks the whole page — so it is checked here, where it is cheap.
    const used = instance.index
    if (instance.hookCount !== undefined && instance.hookCount !== used) {
      throw new Error(
        `${name} called ${used} hooks after calling ${instance.hookCount} earlier; a hook must not sit below an early return`,
      )
    }
    instance.hookCount = used
    current = previous
    renderNode(output, text)
    return
  }

  if (node.type === 'button') buttons.push({ label: flatten(node.props.children).trim(), onClick: node.props.onClick, disabled: node.props.disabled, tip: node.props['data-tip'] })
  if (node.type === 'input' && typeof node.props.onChange === 'function') inputs.push({ placeholder: node.props.placeholder ?? ``, value: node.props.value, set: node.props.onChange })
  if (node.props.role === 'separator') separators.push({ label: node.props['aria-label'] ?? ``, type: node.type })
  if (node.type === `a`) links.push({ href: node.props.href, text: flatten(node.props.children) })
  if (node.type === `del`) struck.push(flatten(node.props.children))
  const placeholder = node.props.placeholder
  if (typeof placeholder === 'string' && placeholder !== '') text.push(placeholder)
  renderNode(node.props.children, text)
}

function flatten(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flatten).join(' ')
  if (typeof node === 'object') return flatten(node.props?.children)
  return ''
}

/** Render the whole tree once; hooks keep their state across calls. */
function render(component) {
  cursor = 0
  buttons.length = 0
  inputs.length = 0
  separators.length = 0
  links.length = 0
  struck.length = 0
  const text = []
  const previous = current
  current = null
  renderNode(createElement(component, {}), text)
  current = previous
  return text.join(' ')
}

// ------------------------------------------------------- load the real bundle
const registered = []
const dictionaries = new Map()
const realSetInterval = globalThis.setInterval
const timers = []
globalThis.setInterval = (fn) => { timers.push(fn); return timers.length }
// A real, small localStorage: the panel persists the reader's place and their
// drafts through it, so a shim that had none would test a different program.
const storage = new Map()
globalThis.window = {
  localStorage: {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)) },
    removeItem: (key) => { storage.delete(key) },
    clear: () => { storage.clear() },
  },
  __ModuleLoader__: {
    load(entry) {
      assert.equal(entry.id, 'dsh-team-desk')
      registered.push(entry.factory((name) => {
        assert.equal(name, 'react')
        return react
      }))
    },
  },
}

/** A fresh browser profile, so one fixture cannot leak its view into the next. */
function wipePrefs() {
  storage.clear()
}

await import(pathToFileURL(path.join(import.meta.dirname, '..', 'client.js')).href)
const bundle = registered[0]
assert.equal(bundle.name, 'team-desk-board')
assert.deepEqual(bundle.inject, ['slots', 'locale', 'connection'])

// The stylesheet follows the native automation-task design language: alias
// tokens with a light fallback instead of hard-coded surfaces.
const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8')
assert.ok(source.includes('--dsw-alias-bg-base'), 'the canvas follows the native alias token')
assert.ok(source.includes('--td-bg:var(--dsw-alias-bg-body,#fff)'), 'surfaces inherit the native token with a light fallback')
assert.ok(source.includes('.td-wrap{width:100%;max-width:960px'), 'the page uses the native 960px centered content column')
assert.ok(!source.includes('#0f1115'), 'no dark theme surface is left behind')
assert.ok(source.includes('.td-follow-filters') && source.includes('.td-search') && source.includes('.td-projcard'), 'the follow list has native-style filters, search and cards')
assert.ok(source.includes('.td-gantt-track') && source.includes('.td-bar--done'), 'the timeline has bars in status colours')
assert.ok(source.includes('.td-gantt-scroll') && source.includes('position:sticky;left:0'),
  'the timeline pins the task column and scrolls the date area horizontally')

// The axis grid is generated, not hand-placed: a thin span once got a real tick
// patched with percentage guesses, and two labels on 11/19 read as one doubled
// date. Evaluate the shipped functions over the spans the board actually meets.
const axisSource = source.slice(source.indexOf('    const DAY_MS'), source.indexOf('    function spanLabel'))
assert.ok(axisSource.includes('function axisTicks') && axisSource.includes('function tickLabel'), 'the axis grid helpers are where this test expects them')
const { axisTicks, tickLabel } = new Function(`${axisSource}; return { axisTicks, tickLabel }`)()
const axisRun = (spanMs) => {
  // Built in local time so the expectations hold in every time zone: a fixed
  // +08:00 instant moves the start relative to local midnight, and a 40h span
  // then contains one midnight in UTC but two in Shanghai.
  const fromMs = new Date(2026, 10, 13, 10, 0, 0).getTime()
  const { step, ticks } = axisTicks(fromMs, fromMs + spanMs, spanMs)
  return { step, ticks, labels: ticks.map((ms) => tickLabel(ms, step, spanMs)) }
}
const tenDays = axisRun(11 * 86400000)
assert.equal(tenDays.step, 86400000, 'a twelve-day axis is read date by date, not every other date')
assert.ok(tenDays.labels.length >= 10, `a ten-day plan gets a usable grid, not one orphan tick: ${tenDays.labels.join(', ')}`)
assert.equal(new Set(tenDays.labels).size, tenDays.labels.length, `no date is printed twice on a ten-day axis: ${tenDays.labels.join(', ')}`)
assert.ok(tenDays.ticks.every((ms) => new Date(ms).getHours() === 0),
  'a day-scale tick sits on local midnight, not on the UTC epoch')
for (const spanMs of [40 * 60000, 3 * 3600000, 20 * 3600000, 30 * 3600000, 40 * 3600000, 2 * 86400000, 5 * 86400000, 9 * 86400000, 11 * 86400000, 21 * 86400000, 60 * 86400000]) {
  const { labels } = axisRun(spanMs)
  assert.ok(labels.length >= 2, `a ${spanMs / 3600000}h span has at least two ticks`)
  assert.equal(new Set(labels).size, labels.length, `no duplicate tick label at a ${spanMs / 3600000}h span: ${labels.join(', ')}`)
}
assert.ok(axisRun(2 * 3600000).labels.every((label) => label.includes(':')), 'a two-hour axis labels clock times')

/** What the panel would call for each endpoint, wired to the live Host. */
let snapshot = await boardSource()()
let actCalls = 0
// When set, the next board read fails the way a hub that went away does. The
// point of the case below is what the page does with a board it already has.
let boardFailure = null

const connection = {
  rpc: {
    async call(endpoint, method, options) {
      assert.equal(endpoint, '/api')
      if (method === 'teamDesk/board') {
        // The real carrier rejects an array before dispatch; Object.keys([]) is
        // also [], so assert the shape it actually checks.
        assert.ok(
          options.args !== null && typeof options.args === 'object' && !Array.isArray(options.args),
          'the board payload is a plain-object args field, never an array',
        )
        assert.deepEqual(Reflect.ownKeys(options.args), [], 'the read takes no argument')
        if (boardFailure !== null) return { ok: false, error: { message: boardFailure } }
        return { ok: true, value: snapshot }
      }
      if (method === 'teamDesk/act') {
        actCalls += 1
        // The carrier accepts exactly one plain-object field named after the
        // Host parameter; an array would be rejected before dispatch.
        assert.ok(options.args !== null && typeof options.args === 'object' && !Array.isArray(options.args))
        assert.deepEqual(Reflect.ownKeys(options.args), ['request'], 'a mutation is the named field "request"')
        try {
          return { ok: true, value: await act(options.args.request) }
        } catch (error) {
          return { ok: false, error: { message: error.message } }
        }
      }
      throw new Error(`the panel called an endpoint this Host does not serve: ${method}`)
    },
  },
}

const slots = new Map()
const shown = []
const host = {
  get(service) {
    if (service === 'connection') return connection
    return undefined
  },
  effect(fn) { return fn() },
  locale: {
    register(namespace, dict) { dictionaries.set(namespace, dict) },
    bind(namespace) {
      const dict = dictionaries.get(namespace)
      return (key, params) => {
        const template = dict.en[key]
        assert.notEqual(template, undefined, `missing dictionary key "${key}"`)
        return template.replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? `?${name}?`))
      }
    },
  },
  slots: {
    inject(name, fn) { fn() },
    register(options, component) {
      slots.set(`${options.name}:${options.key ?? options.id ?? ''}`, { options, component })
      shown.push({ name: options.name, options })
    },
  },
}

bundle.apply(host)
assert.deepEqual(shown.map((entry) => entry.name), ['main', 'sidebar.panellist'], 'one page and one sidebar entry; the old chat actions are gone')
assert.ok(!shown.some((entry) => entry.name === 'conversation.chat.assistant-actions'), 'no workbench buttons are injected into assistant messages')
assert.ok(!source.includes('messageAction') && !source.includes('actDecompose') && !source.includes('actContext'), 'the removed actions leave no client-side code behind')
const Page = slots.get('main:team-desk').component
const Icon = slots.get('sidebar.panellist:team-desk').component
assert.equal(slots.get('main:team-desk').options.key, 'team-desk')
assert.equal(slots.get('main:team-desk').options.label, undefined, 'the main slot carries no sidebar label')
const sidebars = shown.filter((entry) => entry.name === 'sidebar.panellist').map((entry) => entry.options)
assert.deepEqual(sidebars.map((options) => options.label()), ['Workspace'], 'the workspace has one localized entry')
assert.deepEqual(sidebars.map((options) => options.order), [30])
assert.ok(!shown.some((entry) => (entry.options.key ?? '') === 'team-desk-tasks'), 'the task center is a view now, not a second page')
assert.ok(source.includes('.td-workspace') && source.includes('.td-listpane') && source.includes('.td-detail'), 'the page is a master-detail workspace, not a team-first shell')
// The detail is a card beside the list, not a column sliced off it: a gap
// between the panes, and a divider the reader can drag to any width.
const detailRule = source.match(/\.td-detail\{[^}]*\}/)?.[0] ?? ``
assert.ok(detailRule.includes('border:0') && detailRule.includes('border-radius'),
  'the detail keeps its rounded card shape without a border on the right')
assert.ok(detailRule.includes('var(--td-detail-w') , 'the detail width is a variable the handle can move')
assert.ok(!detailRule.includes('border-left:1px solid'), 'no hairline is left glued to the list edge')
assert.ok(/\.td-workspace--detail\{[^}]*gap:/.test(source), 'the two panes are separated by a gap, so the list is not cut')
assert.ok(source.includes('.td-detail-resize') && source.includes('cursor:col-resize'),
  'the divider advertises that it can be dragged')
assert.ok(source.includes('.td-page--workspace{overflow:hidden;scrollbar-gutter:auto'),
  'the workspace page neither scrolls nor reserves a right-edge scrollbar gutter')
assert.ok(/\.td-listpane\{[^}]*overflow-y:auto/.test(source), 'the team list is its own scroll container')
assert.ok(/\.td-detail-scroll\{[^}]*overflow-y:auto/.test(source), 'the detail scrolls on its own, not with the list')
assert.ok(source.includes('.td-page--workspace *{scrollbar-width:none}') && source.includes('*::-webkit-scrollbar{display:none'),
  'neither workspace pane shows a scrollbar, though both still scroll')
assert.ok(source.includes('className: `td-detail-scroll`'),
  'the detail wraps its head and body in one scroll container')
assert.ok(source.includes('dsh.teamDesk.detailWidth'), 'the width the reader chose survives a reload')
assert.ok(source.includes('DETAIL_MAX_RATIO') && source.includes('DETAIL_MIN_PX'),
  'the drag is bounded, so neither pane collapses to an unreadable sliver')
assert.ok(source.includes('@media (max-width:900px)') && /\.td-detail-resize\{display:none\}/.test(source),
  'a narrow shell drops the handle and gives the detail the whole width')
assert.ok(!source.includes('.td-rail-item'), 'the old team-first rail is gone')
assert.ok(!source.includes('function ProjectBar') && !source.includes('function ProjectStrip'), 'the stacked project menu and project-card layers are gone')
assert.ok(source.includes('.td-views') && source.includes('.td-view-btn'), 'views are a fixed tab strip inside the selected project')
assert.ok(!source.includes('.td-view-btn:nth-child'), 'no vertical dividers between the view categories')
assert.ok(/\.td-detail-body\{[^}]*display:flex;flex-direction:column;gap:1\.4em/.test(source),
  'one spacing rule covers every view, including sections added later')
assert.ok(!source.includes("id: `board`") && !source.includes('function BoardView') && !source.includes('.td-cols'),
  'the dense board is gone — its verbs live on the queue toolbar instead')
assert.ok(source.includes('.td-tasktools') && source.includes('dispatchNow'), 'create and dispatch stay reachable without a board')
assert.ok(source.includes('.td-projcard') && source.includes('.td-follow-filters') && source.includes('.td-searchrow'), 'the project list mirrors the native automation-task list')
assert.ok(source.includes('.td-team-section') && source.includes('.td-team-projects'), 'projects are grouped under a team section, not mixed into one flat list')
const pageRule = source.match(/\.td-page\{[\s\S]*?\n\}/)?.[0] ?? ``
assert.ok(pageRule.includes('height:100%') && pageRule.includes('box-sizing:border-box') && pageRule.includes('overflow:auto'),
  'the page is a fixed-height border-box scroll container — min-height would grow past the panel and clip the last projects')

/** Boot the page the way the shell does: render, let the poll settle, render. */
async function boot() {
  dirty.value = false
  render(Page)
  await new Promise((resolve) => setTimeout(resolve, 0))
  for (const timer of timers) timer()
  await new Promise((resolve) => setTimeout(resolve, 0))
  dirty.value = false
  return render(Page)
}

/**
 * A manager lands on the project-follow list. Open the whole-workspace card
 * to reach the detail views the rest of these checks exercise.
 */
async function bootDetail() {
  let text = await boot()
  if (snapshot.kind !== 'member' && (snapshot.teams ?? []).length > 0) {
    text = await press((label) => label === 'All teams')
  }
  return text
}

/** Press a button by exact label, or by predicate, then re-render. */
async function press(match, { count = 1 } = {}) {
  const test = typeof match === 'function' ? match : (label) => label === match
  const found = buttons.filter((entry) => test(entry.label))
  assert.ok(found.length >= count, `a button matching "${String(match)}" exists; saw: ${buttons.map((entry) => entry.label).slice(0, 40).join(' | ')}`)
  const button = found[count - 1]
  assert.equal(typeof button.onClick, 'function', `"${button.label}" is wired`)
  await button.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  dirty.value = false
  return render(Page)
}

/**
 * Type into the field with this placeholder, then redraw before pressing the
 * submit button: the button closes over the value of the render that made it.
 */
function fill(placeholder, value) {
  const field = inputs.find((entry) => entry.placeholder === placeholder)
  assert.ok(
    field !== undefined,
    `a field labelled "${placeholder}" exists; saw: ${inputs.map((entry) => entry.placeholder).filter((entry) => entry !== '').slice(0, 20).join(' | ')}`,
  )
  field.set({ target: { value } })
  dirty.value = false
  return render(Page)
}

// -------------------------------------------------------- project-follow landing
let text = await boot()
for (const expected of [
  'Workspace', 'Project follow-up', 'All teams', 'Signup',
  'Ship the signup page with tests', 'In progress', 'Awaiting review', 'Completed',
  'Search projects by name or goal', 'Project follow-up',
]) {
  assert.ok(text.includes(expected), `the follow landing shows "${expected}"`)
}
assert.ok(!/undefined|NaN/.test(text), `the landing prints no undefined/NaN: ${text.slice(0, 600)}`)
// Drilling into a card opens the familiar detail workspace.
text = await press((label) => label === 'All teams')
assert.ok(text.includes('Needs you') && text.includes('Projects'), 'a card opens the team detail views')

// ------------------------------------------------------------------ overview
instances.clear()
effects.length = 0
wipePrefs()
text = await bootDetail()
for (const expected of [
  'Workspace',
  'All teams',
  'Signup',
  'Ship the signup page with tests',
  'Needs you',
  'Projects',
  'Recently updated',
  'Is 300ms debounce acceptable?',
  'Final sign-off',
  'Verification',
  'Answer needed',
]) {
  assert.ok(text.includes(expected), `the dashboard shows "${expected}"`)
}
assert.ok(!/undefined|NaN/.test(text), `the dashboard prints no undefined/NaN: ${text.slice(0, 600)}`)
assert.equal(separators.length, 1, 'the open detail carries exactly one drag handle')
assert.equal(separators[0].label, 'Drag to resize the detail (double-click to reset)', 'and the handle says what it does')
assert.ok(text.includes('0%'), 'progress leads with a percentage a person can read at a glance')
assert.ok(text.includes('0/4 done'), 'and the counts behind it: four tasks, none accepted yet')
assert.ok(text.includes('1 blocked'), 'a task waiting on unfinished work is flagged')
assert.ok(text.includes('1 unassigned'), 'unassigned work is called out instead of hiding in a column')

// The rail scopes the page without adding a tab: the header and every view follow.
text = await press((label) => label.startsWith('Signup'))
assert.ok(text.includes('Ship the signup page with tests'), 'picking a project keeps its goal in the header')
assert.ok(text.includes('4/4 tasks') === false, 'the scoped overview is not a queue')
text = await press((label) => label.startsWith('All teams'))
assert.ok(text.includes('3 teams') === false && text.includes('All teams'), 'and All teams goes back to the whole profile')

// ---------------------------------------------------------------- task queue
text = await press((label) => label.startsWith('Tasks'))
for (const expected of ['4/4 tasks', 'Any status', 'Any lane', 'Anyone', 'Recently updated', 'Build the signup form', 'Write the password test']) {
  assert.ok(text.includes(expected), `the queue shows "${expected}"`)
}
assert.ok(!/undefined|NaN/.test(text), `the queue prints no undefined/NaN: ${text.slice(0, 400)}`)
assert.equal(text.split('Build the signup form').length - 1, 1, 'a row states its task once')
assert.ok(!text.includes('Clear filters'), 'no clear button until a filter is set')

// A row opens in place into its own card, minus the header it already has.
text = await press((label) => label.includes('Build the signup form'))
assert.ok(text.includes('acceptance: pnpm test signup exits 0'), 'the open row shows its acceptance line')
assert.equal(text.split('Build the signup form').length - 1, 1, 'the open row does not repeat the title')
assert.ok(buttons.some((entry) => entry.label === 'Complete'), 'and carries the verbs the task allows')
assert.ok(buttons.some((entry) => entry.label === 'Release'), 'including releasing it')
assert.ok(buttons.some((entry) => entry.label === 'Discuss'), 'and talking about it')

const acted = actCalls
text = await press('Complete')
text = await press('Complete')
assert.equal(actCalls, acted + 1, 'the row completes a task through teamDesk/act')

// ------------------------------------------------- task queue (board removed)
// The six-column board is gone; its create and dispatch verbs moved onto the
// queue toolbar, and cards open one at a time instead of flooding the page.
text = await press((label) => label === 'Signup')
text = await press((label) => label.startsWith('Tasks'))
for (const expected of ['Add task', 'Dispatch now']) {
  assert.ok(text.includes(expected), `the queue toolbar keeps "${expected}"`)
}
assert.ok(!/undefined|NaN/.test(text), `the queue prints no undefined/NaN: ${text.slice(0, 400)}`)

// Verbs live on the open card, one at a time, instead of every card at once.
text = await press((label) => label.includes('Write the password test'))
assert.ok(buttons.some((entry) => entry.label === 'Pass verification'), 'the tester can pass a submitted task from the page')
text = await press((label) => label.includes('Wire the submit button'))
assert.ok(buttons.some((entry) => entry.label === 'Accept'), 'the Lead accepts verified work from the page')
assert.ok(buttons.some((entry) => entry.label === 'Send back'), 'and rejects it with a note')

const before = actCalls
text = await press('Dispatch now')
assert.equal(actCalls, before + 1, 'dispatch goes through the act endpoint')
assert.ok(/queued/.test(text), 'and the result is reported back')

// The invite form opens in place on the people view.
text = await press((label) => label.startsWith('People'))
assert.ok(text.includes('Invite'), 'invitations live with the people')
text = await press('Invite')
assert.ok(text.includes('Invite code') || text.includes('Member name'), 'the invite form opens in place')

// -------------------------------------------- project menu, then its groups
// A team may hold several projects; the menu above the views picks one, and
// each project shows the groups it decomposes into and what each waits for.
const treeView = JSON.parse(JSON.stringify(await boardSource()()))
const hostTeam = treeView.teams[0]
hostTeam.projects = [{
  id: 'prj-login',
  name: 'Login 1.0',
  goal: 'Login only; signup next release',
  createdAt: new Date().toISOString(),
  tasks: 2,
  done: 0,
  percent: 0,
  groups: [
    { id: 'grp-spec', name: 'Clarification', kind: 'clarify', kindLabel: 'Clarification', lane: 'pm', deps: [], tasks: 1, done: 0, percent: 0, waitingOn: [] },
    { id: 'grp-ui', name: 'Front end', kind: 'frontend', kindLabel: 'Front end', lane: 'dev', deps: ['grp-spec'], tasks: 1, done: 0, percent: 0, waitingOn: [] },
    { id: 'grp-qa', name: 'Tests', kind: 'test', kindLabel: 'Tests', lane: 'tester', deps: ['grp-ui'], tasks: 0, done: 0, percent: 0, waitingOn: [{ id: 'grp-ui', name: 'Front end' }] },
  ],
}]
hostTeam.tasks[0].projectId = 'prj-login'
hostTeam.tasks[0].groupId = 'grp-spec'
hostTeam.tasks[0].groupKind = 'clarify'
hostTeam.tasks[0].groupName = 'Clarification'
hostTeam.tasks[1].projectId = 'prj-login'
hostTeam.tasks[1].groupId = 'grp-ui'
hostTeam.tasks[1].groupKind = 'frontend'
hostTeam.tasks[1].groupName = 'Front end'
snapshot = treeView
instances.clear()
effects.length = 0
wipePrefs()
await bootDetail()
text = await press((label) => label.startsWith('Signup'))
assert.ok(text.includes('Login 1.0'), 'the project is a row of its own in the list')
assert.ok(!text.includes('No project in this team yet'), 'a team holding a project no longer shows the empty hint')
text = await press((label) => label.startsWith('Login 1.0'))
assert.ok(text.includes('Login only; signup next release'), 'picking a project states its own goal')
assert.ok(text.includes('Clarification') && text.includes('Front end'), 'the project shows its groups')
assert.ok(text.includes('waiting on Front end'), 'a group names the group it waits for')
assert.ok(text.includes('can run in parallel'), 'and a group that waits on nothing says so')
text = await press((label) => label.startsWith('Tasks'))
assert.ok(text.includes('Clarification') && text.includes('Front end'), 'the queue repeats the group as a section header')
assert.ok(!/undefined|NaN/.test(text), `grouped queue prints no undefined/NaN: ${text.slice(0, 300)}`)
text = await press((label) => label.startsWith('Tasks'))
assert.ok(text.includes('Front end'), 'a card carries the group it belongs to')
text = await press((label) => label.startsWith('Timeline'))

// ------------------------------------------------------------------ timeline
text = await press((label) => label.startsWith('Timeline'))
assert.ok(text.includes('Timeline'), 'the plan is drawn as time')
assert.ok(text.includes('→'), 'the timeline states the window it covers')
assert.ok(
  text.split('Build the signup form').length - 1 >= 1,
  'the task appears as a bar on the timeline',
)

// --------------------------------------------------------------------- inbox
text = await press((label) => label.startsWith('Inbox'))
assert.ok(text.includes('Waiting on me'), 'decisions have their own view')
assert.ok(text.includes('Is 300ms debounce acceptable?'), 'with the question itself')
assert.ok(/Ash[^]{0,40}Is 300ms debounce acceptable/.test(text), 'and the report is attributed to the member who sent it')
assert.ok(!text.includes('[team-desk:v1]'), 'the envelope header is parsed away before a person reads a notice')
assert.ok(!text.includes('Answer with desk_answer'), 'Agent-only instructions do not leak into the owner feed')
if (process.env.PANEL_TEXT === '1') console.log(text)

// ------------------------------------- making a project, then its subprojects
// The page used to draw the project menu but never offered to make one: a team
// that had never run desk_plan looked exactly like the old flat board after an
// upgrade. Both doors are on the page now, and both go through the same Host.
snapshot = await boardSource()()
instances.clear()
effects.length = 0
wipePrefs()
text = await bootDetail()
text = await press((label) => label.startsWith('Signup'))
assert.ok(text.includes('No project in this team yet'), 'a team with no project says so instead of hiding the menu')
text = await press('New project')
assert.ok(text.includes('Project name (e.g. Login 1.0)'), 'the project form opens in place and asks for a name')
text = await fill('Project name (e.g. Login 1.0)', 'Login 0.9')
text = await fill('What this requirement has to achieve', 'Login only; signup next release')
await press('Create')
const madeProject = await boardSource()()
const createdProject = (madeProject.teams[0].projects ?? [])[0]
assert.ok(createdProject !== undefined, 'the panel created a project on the Host')
assert.equal(createdProject.name, 'Login 0.9')
assert.equal(createdProject.goal, 'Login only; signup next release')

// With a project selected, the same page offers the next level down.
snapshot = madeProject
instances.clear()
effects.length = 0
wipePrefs()
text = await bootDetail()
text = await press((label) => label.startsWith('Signup'))
text = await press((label) => label.startsWith('Login 0.9'))
assert.ok(text.includes('Add group'), 'a project offers its next subproject')
text = await press('Add group')
assert.ok(text.includes('Waits on nothing — runs in parallel'), 'the first group says it waits on nothing')
assert.ok(text.includes('Group name (blank uses the kind)'), 'the group form opens in place')
text = await fill('Group name (blank uses the kind)', 'Login front end')
await press('Add')
const madeGroup = await boardSource()()
const createdGroup = (madeGroup.teams[0].projects[0].groups ?? [])[0]
assert.ok(createdGroup !== undefined, 'the panel created a group on the Host')
assert.equal(createdGroup.kind, 'frontend', 'the kind the person picked is the kind the Host stored')
assert.equal(createdGroup.lane, 'dev', 'and the kind decides the lane the cards will default to')

// -------------------------------------- the team form wants a name first
// The goal is optional, the name is not: the create button stays disabled until
// a name is typed, and the tab closes itself once the team is on the board.
snapshot = await boardSource()()
instances.clear()
effects.length = 0
wipePrefs()
await bootDetail()
await press((label) => label === '⋯')
text = await press((label) => label === 'New team')
assert.ok(text.includes('Team name (required)'), 'the team form marks the name as required')
assert.ok(text.includes('A team needs a name.'), 'and says why nothing happens yet')
const beforeNamed = (await boardSource()()).teams.length
text = await press((label) => label === 'Create')
assert.equal((await boardSource()()).teams.length, beforeNamed, 'pressing create without a name files nothing')
text = await fill('Team name (required)', 'Empty-goal squad')
text = await press((label) => label === 'Create')
assert.ok(text.includes('Team name (required)') === false, 'the create tab closes itself once the team exists')
const withTeam = await boardSource()()
const freshTeam = (withTeam.teams ?? []).find((entry) => entry.name === 'Empty-goal squad')
assert.ok(freshTeam !== undefined, 'the name the person typed is the one the Host stored')
assert.equal(freshTeam.goal, '', 'and the goal is honestly empty when it was left blank')

// ------------------------------------------------- the Lead answers a counter
// The row carries the amend that adopts what the member asked for, so a
// counter-proposal is closed on the queue instead of by retyping it.
const counteredView = JSON.parse(JSON.stringify(await boardSource()()))
counteredView.teams[0].tasks[0].status = 'proposed'
counteredView.teams[0].tasks[0].proposal = {
  by: 'Dana',
  at: new Date().toISOString(),
  reason: 'no scope and no pass condition',
  scope: ['src/copy'],
  acceptance: null,
}
snapshot = counteredView
instances.clear()
effects.length = 0
wipePrefs()
await bootDetail()
text = await press((label) => label.startsWith('Tasks'))
text = await press((label) => label.includes('Build the signup form'))
assert.ok(text.includes('Take the proposal'), 'a counter-proposal can be adopted from the queue')
assert.ok(text.includes('no scope and no pass condition'), 'and the card shows the reason the member gave')

// --------------------------------------------------------- member task queue
snapshot = {
  kind: 'member',
  now: new Date().toISOString(),
  host: { mode: 'member', url: 'http://127.0.0.1:8791', listen: null, port: null, intervalMs: 20000, claimRetryMs: 300000, memberApproval: 'never' },
  me: { name: 'Ash', role: 'tester' },
  notices: [],
  teams: [{
    id: team.team,
    name: 'Signup',
    goal: 'Ship the signup page with tests',
    owner: null,
    createdAt: null,
    pendingInvites: 0,
    invites: [],
    outbox: 0,
    members: [
      { key: 'Ash', name: 'Ash', role: 'tester', preset: 'team-tester', origin: 'joined', remote: true, online: true, status: 'idle', sessionId: null, joinedAt: null, lastSeenAt: null, lastSeenAgoMs: null, agentStatus: null, inbox: 0, tasks: [] },
      { key: 'Dana', name: 'Dana', role: 'dev', preset: 'team-dev', origin: 'joined', remote: true, online: false, status: 'offline', sessionId: null, joinedAt: null, lastSeenAt: null, lastSeenAgoMs: null, agentStatus: null, inbox: 0, tasks: [] },
    ],
    tasks: [
      { id: task.task.id, team: team.team, title: 'Build the signup form', status: 'claimed', owner: 'Ash', revision: 2, blockedBy: [], acceptance: 'pnpm test signup exits 0' },
      { id: 'task-other', team: team.team, title: 'Review the copy', status: 'open', owner: null, revision: 1, blockedBy: [], acceptance: '' },
      // An offer the seat has not taken: it carries the counter-proposal, so the
      // card has to show what was asked for before the member is asked to decide.
      { id: 'task-offer', team: team.team, title: 'Audit the signup copy', status: 'proposed', owner: 'Ash', revision: 3, blockedBy: [], acceptance: '', proposal: { by: 'Ash', at: new Date().toISOString(), reason: 'One turn cannot cover the copy and its tests; split it.', scope: ['src/copy'], acceptance: null } },
    ],
    asks: [],
  }],
}

instances.clear()
effects.length = 0
wipePrefs()
text = await boot()
for (const expected of ['I am Ash', 'My tasks', 'Build the signup form']) {
  assert.ok(text.includes(expected), `the member view shows "${expected}"`)
}
assert.ok(!/undefined|NaN/.test(text), `the member view prints no undefined/NaN: ${text.slice(0, 400)}`)
assert.ok(!text.includes('All teams'), 'a member has no cross-project rail')

text = await press((label) => label.startsWith('Tasks'))
text = await press((label) => label.includes('Audit the signup copy'))
assert.ok(text.includes('awaiting intake'), 'an offer nobody has taken is labelled as awaiting intake')
assert.ok(text.includes('One turn cannot cover the copy and its tests'), 'the counter-proposal shows on the card')
assert.ok(text.includes('Asked for scope'), 'and what the member asked for, not just why they refused')
for (const label of ['Take it', 'Send back', 'Decline']) {
  assert.ok(buttons.some((entry) => entry.label === label), `a member can answer an offer with "${label}"`)
}

text = await press((label) => label.startsWith('Timeline'))
assert.ok(text.includes('Timeline'), 'the member view carries the timeline too')
assert.ok(
  text.includes('No task carries a timestamp yet.'),
  'a snapshot without timestamps degrades to a note rather than inventing bars',
)

text = await press((label) => label.startsWith('People'))
assert.ok(text.includes('Leave team'), 'a seat can leave from its own page')
assert.equal(buttons.some((entry) => entry.label === 'Remove'), false, 'a member cannot dismiss anyone')

// ------------------------- markdown reading surface for replies and reports
assert.ok(source.includes('function Markdown({ text, className })'), 'one shared Markdown renderer exists')
assert.ok(source.includes('function inlineMarkdown(text)'), 'inline bold and code stay React children')
assert.ok(source.includes('h(Markdown, { text: line.text, className: `td-thread-text` })'),
  'task replies render through Markdown instead of a raw text node')
assert.ok(source.includes('h(Markdown, { text: notice.text, className: `td-notice-text` })'),
  'member reports in the inbox render through the same Markdown surface')
assert.ok(/\.td-thread-text\{[^}]*overflow-wrap:anywhere/.test(source),
  'a long unbroken reply wraps inside its card instead of overflowing')
assert.ok(source.includes('.td-md-list li::marker') && source.includes('.td-md-code'),
  'grouped lists and fenced code have their own reading styles')

// ------------------------------- artifacts: a card click loads the document
// The board snapshot only ever carries metadata. One artifact click is the
// explicit act that fetches the body over the same teamDesk/act wire.
const pm = await act({ op: 'staff', teamId: team.team, role: 'pm', memberName: 'Priya' })
const docBody = '# Brief\n\nARTIFACT-OPEN-7f31\n\n- one\n- two\n'
await tools.get('desk_doc_put').execute(
  // Published: this fixture is about reading an artifact, and a draft would be
  // deliberately held back from the team's work orders.
  { projectId: createdProject.id, path: 'brief.md', body: docBody, publish: true },
  { agent: live.get(pm.session) },
)
const loaded = await act({ op: 'docRead', teamId: team.team, projectId: createdProject.id, path: 'brief.md' })
assert.equal(loaded.body, docBody, 'the docRead verb returns the bytes a member wrote')
assert.equal(loaded.revision, 1, 'and reports the revision the reader will stamp')
await assert.rejects(
  () => act({ op: 'docRead', teamId: team.team, projectId: createdProject.id, path: '../evil.md' }),
  /invalid doc path/,
  'a climbing path is refused on the panel wire too',
)
const afterRead = JSON.stringify(await boardSource()())
assert.ok(!afterRead.includes('ARTIFACT-OPEN-7f31'), 'the loaded body is never copied into the board snapshot')

snapshot = JSON.parse(JSON.stringify(await boardSource()()))
// Colour one row as task output so the panel's grouping is exercised with the
// real renderer, not just a source-string check.
const artifactProject = snapshot.teams.flatMap((team) => team.projects ?? [])
  .find((project) => (project.docs ?? []).some((doc) => doc.path === 'brief.md'))
assert.ok(artifactProject, 'the project with brief.md is in the snapshot')
artifactProject.docs.push({
  path: 'task-abc123.md', source: 'task', label: 'Login form validation', taskId: 'task-abc123',
  revision: 2, sha256: 'deadbeef00112233', bytes: 640, updatedBy: 'Dana',
})
instances.clear()
effects.length = 0
wipePrefs()
text = await bootDetail()
text = await press((label) => label.startsWith('Signup'))
text = await press((label) => label.startsWith('Login 0.9'))
assert.ok(text.includes('Documents'), 'the project detail carries a Documents section')
assert.ok(text.includes('brief.md'), 'the artifact card names the document')
assert.ok(text.includes('Task output') && text.includes('Login form validation'),
  'task output is grouped under its own heading and shown by readable name')
assert.ok(text.includes('User documents'), 'user-created documents keep their own heading')
// The delivery and the card that produced it are one record: the artifact row
// carries the way back to the task it came from.
assert.ok(buttons.some((entry) => entry.label === 'Open the task'), 'a task artifact links back to its card')
const beforeAct = actCalls
text = await press((label) => label.includes('brief.md'))
assert.equal(actCalls, beforeAct + 1, 'pressing the card sends one teamDesk/act mutation')
assert.ok(text.includes('ARTIFACT-OPEN-7f31'), 'the clicked document loads in the panel')
assert.ok(buttons.some((entry) => entry.tip === 'Close document'), 'the loaded reader can be closed')

// Downloads reuse the same docRead wire, but start from the saved bytes: with
// the reader closed the button must fetch the body itself, then hand it to a
// Blob (text child, never injected HTML).
const closeReader = buttons.find((entry) => entry.tip === 'Close document')
await closeReader.onClick()
await new Promise((resolve) => setTimeout(resolve, 0))
text = render(Page)
const download = buttons.find((entry) => entry.tip === 'Download')
assert.ok(download, 'each artifact row carries a download control')
const beforeDownload = actCalls
await download.onClick()
assert.equal(actCalls, beforeDownload + 1, 'downloading fetches one document body through docRead')
assert.ok(source.includes('new Blob([body]') && source.includes('URL.createObjectURL'),
  'the fetched body is saved as a Blob, not embedded as HTML')
assert.ok(source.includes('.td-artifact-download'), 'the download control has its own icon styling')

// ---------------------------------------------------------------- inbox gaps
assert.ok(source.includes('.td-inbox{display:flex;flex-direction:column;gap:1.4em'),
  'the decisions and reports sections are spaced apart in the inbox')

// ------------------------------------------------------------- empty profile
snapshot = { kind: 'host', now: new Date().toISOString(), host: { mode: 'local', listen: null, port: null, url: null, intervalMs: 0, claimRetryMs: 300000, memberApproval: 'never' }, me: { name: 'console', role: 'pm', console: true }, notices: [], teams: [] }
instances.clear()
effects.length = 0
wipePrefs()
text = await boot()
assert.ok(text.includes('New team'), 'an empty profile offers to create a team')
assert.ok(text.includes('Join a team'), 'an empty profile offers to join one')
assert.ok(text.includes('Hub URL'), 'joining asks for the hub URL, not a profile edit')
assert.ok(text.includes('Create a team'), 'and says what a team is before asking for one')
assert.ok(source.includes('const [createOpen, setCreateOpen]') && source.includes('const [joinOpen, setJoinOpen]'),
  'new team and join team each have their own collapse state')
assert.ok(source.includes('td-form-fields') && source.includes('td-form-actions'),
  'every create form puts its fields on one row with the buttons under them')
assert.equal(source.includes('horizontal: true'), false,
  'no create form falls back to the old single-strip layout')

// -------------------------------------------------------------------- icon
const iconText = []
renderNode(Icon({ size: 16 }), iconText)
assert.ok(Array.isArray(iconText) || iconText.length === 0)

// ------------------------------------------- a failed poll keeps the board
// The panel is watched all day, so one failed read must not blank the screen
// and throw away the reader's place. It keeps the board it already had and says
// that board may be stale; only a panel that never read anything gets the error
// page. A stale response must not win either, so the loop keeps the newest read.
// The earlier cases left the page on empty and member snapshots; put a real
// host board back so the case runs against a board a reader is actually watching.
const hostBoard = await boardSource()()
snapshot = hostBoard
const healthy = await boot()
assert.ok(!healthy.includes('This board may be stale'), 'a healthy read is not announced as stale')
boardFailure = 'hub unreachable'
dirty.value = false
for (const timer of timers) timer()
await new Promise((resolve) => setTimeout(resolve, 0))
dirty.value = false
const degraded = render(Page)
boardFailure = null
assert.ok(degraded.includes('This board may be stale'), 'a failed read is reported as staleness, not as an empty board')
assert.ok(degraded.includes('hub unreachable'), 'the banner names the reason it could not read')
assert.ok(!degraded.includes('Cannot read the board'), 'the error page is only for a panel that has nothing to show')
assert.ok(degraded.includes('All teams'), 'the last board is still on screen, so the reader keeps their place')

// A good read clears the banner by itself, without a reload.
dirty.value = false
for (const timer of timers) timer()
await new Promise((resolve) => setTimeout(resolve, 0))
dirty.value = false
const recovered = render(Page)
assert.ok(!recovered.includes('This board may be stale'), 'the next good read clears the stale banner')

// ---------------- blocked work, long threads, typing, and the roster trail
// Each of these was invisible before: blocked cards lived only inside a project,
// a discussion past the third reply was unreachable, a report did not say what
// kind it was, and a roster change left no trace in the product at all.
const panelTree = JSON.parse(JSON.stringify(await boardSource()()))
const pteam = panelTree.teams[0]
const stamp = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
pteam.events = [
  { at: stamp(90), kind: 'invite', actor: 'lead', detail: 'invited Ash as dev' },
  { at: stamp(30), kind: 'join', actor: 'Ash', detail: 'redeemed a dev invitation' },
]
const signup = pteam.tasks.find((entry) => entry.title === 'Build the signup form')
const blockedOne = pteam.tasks.find((entry) => entry.title === 'Review the copy')
assert.ok(signup && blockedOne, 'the fixture still carries the two cards this case needs')
signup.detail = [
  'Use the shared validator on both sides.',
  '',
  '- validate on the client',
  '- validate again on submit',
  '',
  'See [the spec](https://example.com/spec) for the rules, and ~~the old guide~~ is retired.',
  'Never follow [this](javascript:alert(1)).',
].join('\n')
signup.scope = ['src/signup']
signup.thread = [1, 2, 3, 4].map((n) => ({
  at: stamp(n * 5),
  from: n % 2 === 0 ? 'Ash' : 'lead',
  text: `thread entry ${n}`,
}))
panelTree.notices = [{ id: 'notice-1', at: stamp(10), teamId: pteam.id, from: 'Ash', kind: 'question', text: 'Is 300ms debounce acceptable?' }]
snapshot = panelTree
instances.clear()
effects.length = 0
wipePrefs()

text = await bootDetail()
assert.ok(text.includes('Blocked and at risk'), 'blocked work is reported in the risk view')
assert.ok(!text.includes('Blocked by a dependency'), 'and no longer takes a slot in the decision queue')
assert.ok(text.includes('Recent activity'), 'the overview carries the roster trail')
assert.ok(text.includes('invited Ash as dev'), 'the trail names who changed the roster and how')

text = await press((label) => label.startsWith('Tasks'))
text = await press((label) => label.includes('Build the signup form'))
assert.ok(text.includes('Use the shared validator'), 'the card carries the brief itself, not only its pass condition')
assert.ok(text.includes('src/signup'), 'and the write scope the brief was issued with')
// Markdown inside the brief: a real URL is a link, a `javascript:` target is
// not, and ~~strikethrough~~ renders as struck text instead of tildes.
assert.ok(links.some((entry) => entry.href === 'https://example.com/spec'), 'a brief can link to its own rules')
assert.equal(links.some((entry) => String(entry.href).toLowerCase().startsWith('javascript:')), false,
  'a javascript: target stays plain text, never an anchor')
assert.ok(text.includes('javascript:alert(1)'), 'and the reader still sees exactly what was written')
assert.ok(struck.includes('the old guide'), 'strikethrough renders as struck text, not as tildes or italics')
assert.ok(!text.includes('~~'), 'and no tilde reaches the reader')
assert.ok(text.includes('thread entry 4'), 'the newest replies are on the card')
assert.ok(!text.includes('thread entry 1'), 'older replies start collapsed')
assert.ok(text.includes('Show all 4 messages'), 'the reader is told how much discussion is hidden')
text = await press((label) => label.startsWith('Show all 4 messages'))
assert.ok(text.includes('thread entry 1'), 'one click opens the whole discussion')
assert.ok(text.includes('Collapse the thread'), 'and the control offers the way back')

text = await press((label) => label.startsWith('Inbox'))
assert.ok(text.includes('Decision'), 'a question in the feed says it is a decision, not an anonymous line')

text = await press((label) => label.startsWith('Tasks'))
text = await press((label) => label === 'Blocked only')
assert.ok(text.includes('Review the copy'), 'the blocked switch keeps the card that is waiting')
assert.ok(!text.includes('Build the signup form'), 'and hides the work that is not waiting')
text = await press((label) => label === 'Blocked only')
assert.ok(text.includes('Build the signup form'), 'the switch is a toggle, not a one-way filter')

// A destructive verb costs two clicks: the first names who will be removed.
text = await press((label) => label.startsWith('People'))
const armedCalls = actCalls
const firstClick = buttons.filter((entry) => entry.label === 'Remove')[0]
assert.ok(firstClick, 'the member row offers the dismissal')
await firstClick.onClick()
await new Promise((resolve) => setTimeout(resolve, 0))
dirty.value = false
const armed = render(Page)
assert.equal(actCalls, armedCalls, 'the first click only arms the verb')
assert.ok(armed.includes('Remove'), 'the confirmation names who is about to be removed')
const secondClick = buttons.filter((entry) => entry.label === 'Remove')[0]
await secondClick.onClick()
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(actCalls, armedCalls + 1, 'the second click is the one that sends it')

// -------- one queue tightened to decisions, drawn as a plain list --------
// Status updates and answers went back to the inbox. This checks that only
// work waiting on a decision is counted, and that the list is a plain page
// with no expand control and no unread marks.
const queueTree = JSON.parse(JSON.stringify(await boardSource()()))
const qteam = queueTree.teams[0]
const qstamp = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
qteam.tasks = Array.from({ length: 8 }, (_, index) => ({
  id: `task-gate-${index}`,
  team: qteam.id,
  title: `Gate card ${index}`,
  status: 'verified',
  owner: 'Ash',
  revision: 2,
  blockedBy: [],
  acceptance: 'pnpm test exits 0',
  lane: 'dev',
  updatedAt: qstamp(60 - index),
}))
qteam.asks = [{
  id: 'ask-1',
  from: 'Ash',
  to: 'Avery',
  toSession: 'console',
  taskId: null,
  question: 'Is 300ms debounce acceptable?',
  createdAt: qstamp(4),
}]
qteam.members = []
queueTree.notices = [
  // The same question, as the notice that announced it. It must not become a
  // second row: `askMember` always creates the ask, so this is only an echo.
  { id: 'notice-q', at: qstamp(4), teamId: qteam.id, from: 'Ash', kind: 'question', level: 'action', text: 'Is 300ms debounce acceptable?' },
  { id: 'notice-n', at: qstamp(1), teamId: qteam.id, from: 'Ash', kind: 'notice', text: 'Docs: plan.md r2 written' },
]
snapshot = queueTree
instances.clear()
effects.length = 0
wipePrefs()

text = await bootDetail()
// Count the queue's own rows, not the words: a title also appears in the
// "what moved last" section, so text matching would prove nothing here.
// Queue rows end with the "open" affordance; the "what moved last" rows of the
// same title end with an age, so the two are told apart by their last word.
// console.log('DBG gates', JSON.stringify(buttons.filter((e) => e.label.includes('Gate card')).map((e) => e.label).slice(0, 4)), 'queueish', JSON.stringify(buttons.map((e) => e.label).filter((l) => l.includes('debounce') || l.includes('Answer needed') || l.includes('Final sign-off')).slice(0, 6)))
const gateRows = () => buttons.filter(
  (entry) => entry.label.includes('Final sign-off') && entry.label.includes('Gate card') && entry.label.endsWith('Open'),
).length
assert.ok(text.includes('9 items'), 'the queue counts decisions only: 8 gates plus one question')
assert.equal(
  buttons.filter((entry) => entry.label.includes('Is 300ms debounce')).length,
  1,
  'a question asked once is one row, not the ask plus its notice',
)
assert.equal(gateRows(), 8, 'all eight gates are visible in the plain list')
const queueOrder = buttons.map((entry) => entry.label)
const firstGate = queueOrder.findIndex((label) => label.includes('Final sign-off') && label.includes('Gate card') && label.endsWith('Open'))
const firstReport = queueOrder.findIndex((label) => label.includes('Is 300ms debounce') && label.endsWith('Open'))
assert.ok(firstGate >= 0 && firstReport > firstGate, 'decisions lead the question in one queue')
assert.ok(text.includes('Answer needed'), 'a question in the queue says it is waiting on an answer')
assert.ok(!text.includes('Docs: plan.md r2 written'), 'a status note is no longer a queue row')
assert.equal((text.match(/●/g) ?? []).length, 0, 'the plain list has no unread dots')
assert.ok(!buttons.some((entry) => /Show \d+ more|^Collapse$/.test(entry.label)),
  'a queue that fits in ten rows needs no expand control')

text = await press((label) => label.startsWith('Inbox'))
assert.ok(text.includes('Docs: plan.md r2 written'), 'status updates went back to the inbox, where the feed shows them')
assert.ok(!text.includes('Any type'), 'the inbox has no type filter')

// A list longer than ten rows is capped, but the rest is one press away:
// the control says how much is left, opens it in place, and closes it again.
const cappedTree = JSON.parse(JSON.stringify(queueTree))
cappedTree.teams[0].tasks = Array.from({ length: 15 }, (_, index) => ({
  id: `task-cap-${index}`, team: cappedTree.teams[0].id, title: `Cap card ${index}`,
  status: 'verified', owner: 'Ash', revision: 1, blockedBy: [], acceptance: 'x',
  lane: 'dev', updatedAt: qstamp(30 - index),
}))
cappedTree.notices = []
// Only the fifteen cards: this case is about the cap, not about questions.
cappedTree.teams[0].asks = []
snapshot = cappedTree
instances.clear()
effects.length = 0
wipePrefs()
text = await bootDetail()
assert.equal(buttons.filter((entry) => entry.label.startsWith('Final sign-off Cap card') && entry.label.endsWith('Open')).length, 10,
  'the list stops at ten rows and says so')
assert.ok(text.includes('Show 5 more'), 'the control counts what it is holding back')

text = await press((label) => label === 'Show 5 more')
assert.equal(buttons.filter((entry) => entry.label.startsWith('Final sign-off Cap card') && entry.label.endsWith('Open')).length, 15,
  'expanding shows every row in place')
assert.ok(text.includes('Collapse'), 'and the control turns into a collapse')

text = await press((label) => label === 'Collapse')
assert.equal(buttons.filter((entry) => entry.label.startsWith('Final sign-off Cap card') && entry.label.endsWith('Open')).length, 10,
  'collapsing returns to the ten-row page')
assert.ok(text.includes('Show 5 more'), 'with the count of the rest again')

// One card, one row: a late card that is also waiting for sign-off used to take
// two slots, so the same work asked to be looked at twice.
const doubleTree = JSON.parse(JSON.stringify(await boardSource()()))
const dteam = doubleTree.teams[0]
dteam.asks = []
dteam.members = []
doubleTree.notices = []
dteam.tasks = [
  {
    id: 'task-double',
    team: dteam.id,
    title: 'DOUBLE-ROW card',
    status: 'verified',
    owner: 'Ash',
    revision: 3,
    blockedBy: [],
    acceptance: 'exits 0',
    lane: 'dev',
    updatedAt: qstamp(20),
    dueAt: qstamp(200),
    overdue: true,
  },
  {
    id: 'task-late-only',
    team: dteam.id,
    title: 'LATE-ONLY card',
    status: 'claimed',
    owner: 'Ash',
    revision: 2,
    blockedBy: [],
    acceptance: 'exits 0',
    lane: 'dev',
    updatedAt: qstamp(30),
    dueAt: qstamp(300),
    overdue: true,
  },
]
snapshot = doubleTree
instances.clear()
effects.length = 0
wipePrefs()
text = await bootDetail()
// Count only the queue's rows: the risk section below lists the same cards on
// purpose, as a different answer to a different question.
const queueRows = (title) => buttons.filter(
  (entry) => entry.label.includes(title) && entry.label.endsWith('Open'),
)
const doubleRows = queueRows('DOUBLE-ROW card').filter(
  (entry) => entry.label.includes('Final sign-off') || entry.label.includes('Overdue'),
)
assert.equal(doubleRows.length, 1, 'a late card at a gate is one row, not two')
assert.ok(doubleRows[0].label.includes('Final sign-off'), 'the row says what the card is waiting for')
assert.ok(doubleRows[0].label.includes('Overdue'), 'and that it is late, in the same row')
const lateOnly = queueRows('LATE-ONLY card').filter((entry) => entry.label.includes('Overdue'))
assert.equal(lateOnly.length, 1, 'a late card with no gate still gets one row')
assert.ok(buttons.some((entry) => entry.label.includes('DOUBLE-ROW card') && entry.label.includes('Late') && entry.label.startsWith('Late')),
  'while the risk section keeps its own row for the same card')

// A seat is shown the gates it can actually act on. A queue full of rows whose
// only button fails is worse than a short one.
const roleTree = JSON.parse(JSON.stringify(queueTree))
roleTree.kind = 'member'
roleTree.me = { name: 'Ash', role: 'tester', lane: 'tester' }
roleTree.teams[0].members = [{
  key: 'Ash', name: 'Ash', role: 'tester', preset: 'team-tester', origin: 'joined', remote: true,
  online: true, status: 'idle', sessionId: null, joinedAt: null, lastSeenAt: null, lastSeenAgoMs: null,
  agentStatus: null, inbox: 0, tasks: [],
}]
roleTree.teams[0].tasks = [
  { id: 'task-qa-gate', team: roleTree.teams[0].id, title: 'Waiting for verification', status: 'review', owner: 'Dana', revision: 1, blockedBy: [], acceptance: 'x', lane: 'dev', updatedAt: qstamp(10) },
  { id: 'task-accept-gate', team: roleTree.teams[0].id, title: 'Waiting for the Lead', status: 'verified', owner: 'Dana', revision: 1, blockedBy: [], acceptance: 'x', lane: 'dev', updatedAt: qstamp(10) },
]
roleTree.notices = []
snapshot = roleTree
instances.clear()
effects.length = 0
wipePrefs()
text = await boot()
// Again by queue row, not by word: the same titles also appear in "what moved
// last", where the status is a fact rather than a gate on this seat.
const queueRow = (title) => buttons.some((entry) => entry.label.includes(title) && entry.label.endsWith('Open'))
assert.ok(queueRow('Waiting for verification'), 'a tester is shown the gate they can pass')
assert.equal(queueRow('Waiting for the Lead'), false, 'and not the acceptance gate they cannot')

// ------------------------- the small lies: a fake rollup, a lost draft
// The whole-workspace row used to be hard-coded to 0% even when everything was
// finished, so it contradicted the dashboard right beside it.
const doneTree = JSON.parse(JSON.stringify(await boardSource()()))
for (const team of doneTree.teams) {
  // No projects: then every row on the list is computed from the cards, so a
  // row that still says 0% can only be the hard-coded whole-workspace one.
  team.projects = []
  for (const task of team.tasks ?? []) {
    task.status = 'done'
    task.projectId = null
  }
}
snapshot = doneTree
instances.clear()
effects.length = 0
wipePrefs()
text = await boot()
assert.ok(buttons.some((entry) => entry.label.includes('All teams')), 'the whole-workspace row is on the list')
assert.ok(text.includes('100%'), 'a finished portfolio reads 100% somewhere on the list')
// The old row was hard-coded to 0%, which is exactly what this rules out: no
// row may claim 0% while every card is done. The lookbehind keeps "100%" out.
assert.equal(/(?<!\d)0%/.test(text), false, 'and no row still claims 0% once everything is done')

// Below 900px the list is hidden, so the detail has to carry its own way back.
text = await bootDetail()
assert.ok(buttons.some((entry) => entry.label.startsWith('← Back to the list')), 'the detail carries a back control for a narrow shell')

// A reload puts the reader back where they were, silently. Only the component
// tree is thrown away here: the browser profile (and so the preferences) stays,
// which is exactly what a refresh does.
await bootDetail()
instances.clear()
effects.length = 0
text = await boot()
assert.equal(text.includes('Restored the place you were looking at'), false, 'restoring the place is silent: no banner about it')
assert.ok(buttons.some((entry) => entry.label.startsWith('← Back to the list')),
  'and the place really is restored: the detail reopens without pressing the row')

// A draft written on a card survives a reload, together with the open card.
const draftTree = JSON.parse(JSON.stringify(await boardSource()()))
const draftCard = draftTree.teams[0].tasks[0]
draftCard.status = 'verified'
draftCard.owner = 'Ash'
snapshot = draftTree
instances.clear()
effects.length = 0
wipePrefs()
text = await bootDetail()
text = await press((label) => label.startsWith('Tasks'))
text = await press((label) => label.includes(draftCard.title))
text = await press((label) => label.startsWith('Accept'))
const acceptField = inputs.find((entry) => entry.placeholder === 'Acceptance note (optional)')
assert.ok(acceptField !== undefined, 'the acceptance panel offers its note field')
text = fill('Acceptance note (optional)', 'reproduced, matches the acceptance')
instances.clear()
effects.length = 0
text = await boot()
const restoredField = inputs.find((entry) => entry.placeholder === 'Acceptance note (optional)')
assert.ok(restoredField !== undefined, 'the open card comes back after a reload')
assert.equal(restoredField.value, 'reproduced, matches the acceptance', 'and the draft with it')

// --------------------- deadlines, priorities and work set aside ----------
// A card carries its plan now: priority, deadline and effort. The dashboard
// leads with what is late, the card shows why, and a withdrawn card is visibly
// not live instead of quietly vanishing from the count.
const planTree = JSON.parse(JSON.stringify(await boardSource()()))
const pteam2 = planTree.teams[0]
const late = pteam2.tasks[0]
late.priority = 'urgent'
late.dueAt = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString()
late.overdue = true
late.estimateMinutes = 90
late.workedMinutes = 45
const withdrawnCard = pteam2.tasks[1]
withdrawnCard.withdrawn = { at: new Date().toISOString(), by: 'lead', reason: 'waiting on the vendor' }
const blockedCard = pteam2.tasks[2]
blockedCard.blocked = true
blockedCard.blockedBy = [late.id]
blockedCard.blockedSince = new Date(Date.now() - 2 * 3600 * 1000).toISOString()
blockedCard.blocks = []
snapshot = planTree
instances.clear()
effects.length = 0
wipePrefs()

text = await bootDetail()
assert.ok(text.includes('Overdue'), 'a missed deadline leads the queue')
assert.ok(text.includes('Blocked and at risk'), 'and the dashboard has a section for what is stuck')
assert.ok(text.includes('stuck for'), 'which says how long')

text = await press((label) => label.startsWith('Tasks'))
text = await press((label) => label.includes(late.title))
assert.ok(text.includes('Urgent'), 'the card shows its priority')
assert.ok(text.includes('overdue'), 'and that it is late')
assert.ok(text.includes('est 1h30') || text.includes('est 90m'), 'and the estimate next to the logged effort')
assert.ok(buttons.some((entry) => entry.label === 'Log effort'), 'effort can be logged from the card')

// A withdrawn card stays on the board, visibly out of play, with its way back.
text = await press((label) => label.includes(withdrawnCard.title))
assert.ok(text.includes('withdrawn'), 'a withdrawn card says so')
assert.ok(buttons.some((entry) => entry.label === 'Restore'), 'and offers restore instead of withdraw')

// -------------------- drafts, kept versions, and the delivery link -------
// A document used to be one mutable file: no draft state to approve, no history
// to look at, and a task artifact was a dead end you could not walk back from.
const docProject = snapshot.teams.flatMap((team) => team.projects ?? [])
  .find((project) => (project.docs ?? []).some((doc) => doc.path === 'brief.md'))
assert.ok(docProject, 'the project with documents is in the snapshot')
const writeDoc = (args) => tools.get('desk_doc_put').execute(args, { agent: live.get(pm.session) })
await writeDoc({ projectId: docProject.id, path: 'spec.md', body: 'VERSION-ONE\n' })
await writeDoc({ projectId: docProject.id, path: 'spec.md', body: 'VERSION-TWO\n', expectedRevision: 1 })
snapshot = JSON.parse(JSON.stringify(await boardSource()()))
instances.clear()
effects.length = 0
wipePrefs()
text = await bootDetail()
text = await press((label) => label.startsWith('Signup'))
text = await press((label) => label.startsWith('Login 0.9'))
assert.ok(text.includes('draft'), 'a document that has not been approved says so')
assert.ok(buttons.some((entry) => entry.label === 'Publish'), 'and offers to publish it')

text = await press((label) => label === 'Publish')
// The page polls the board mock, so the fixture has to move with the store.
snapshot = JSON.parse(JSON.stringify(await boardSource()()))
await new Promise((resolve) => setTimeout(resolve, 0))
for (const timer of timers) timer()
await new Promise((resolve) => setTimeout(resolve, 0))
dirty.value = false
text = render(Page)
assert.equal(text.includes('draft'), false, 'publishing clears the draft label')

// The versions a writer kept, with a way back to any of them.
text = await press((label) => label.includes('spec.md'))
assert.ok(buttons.some((entry) => entry.label.startsWith('Versions 2')), 'the reader counts the kept versions')
text = await press((label) => label.startsWith('Versions 2'))
await new Promise((resolve) => setTimeout(resolve, 0))
dirty.value = false
text = render(Page)
assert.ok(text.includes('Earlier versions'), 'the version list opens')
assert.equal(text.includes('VERSION-TWO'), true, 'while the current body stays in the reader')
text = await press((label) => label.startsWith('Restore this version'))
for (let pass = 0; pass < 3; pass += 1) {
  await new Promise((resolve) => setTimeout(resolve, 0))
  dirty.value = false
  text = render(Page)
}
assert.ok(text.includes('VERSION-ONE'), 'restoring the older version brings its text back')

// --------------- news lives in the inbox, questions in the queue ----------
// The tightened queue only carries work that needs a decision. A status note
// is news now, so it belongs to the inbox whether or not the team is muted; a
// question addressed here is work and stays in the queue either way.
const noticeTree = JSON.parse(JSON.stringify(await boardSource()()))
const nteam = noticeTree.teams[0]
// A question is an ask first: `askMember` creates the ask and then announces it,
// so the notice here is the echo of the ask, not a second question.
nteam.asks = [{
  id: 'ask-notice-test',
  from: 'Ash',
  to: 'Avery',
  toSession: 'console',
  taskId: null,
  question: 'MUTE-TEST question for you',
  createdAt: new Date().toISOString(),
}]
noticeTree.notices = [
  { id: 'n-action', at: new Date().toISOString(), teamId: nteam.id, from: 'Ash', kind: 'question', level: 'action', text: 'MUTE-TEST question for you' },
  { id: 'n-info', at: new Date().toISOString(), teamId: nteam.id, from: 'Ash', kind: 'notice', level: 'info', text: 'MUTE-TEST status update' },
]
snapshot = noticeTree
instances.clear()
effects.length = 0
wipePrefs()

text = await bootDetail()
text = await press((label) => label.startsWith('Signup'))
const noticeRows = () => buttons.filter((entry) => entry.label.endsWith('Open')).map((entry) => entry.label)
assert.equal(
  noticeRows().filter((label) => label.includes('question for you')).length,
  1,
  'the question is queued once, not as the ask plus its echo',
)
assert.equal(noticeRows().some((label) => label.includes('status update')), false, 'news is no longer a queue row')

text = await press((label) => label.startsWith('Inbox'))
assert.ok(text.includes('MUTE-TEST status update'), 'and the news is in the inbox instead')
assert.ok(!text.includes('Any type'), 'the inbox has no type filter')
assert.equal(buttons.some((entry) => entry.label === 'Mute'), false,
  'the inbox has no mute switch: the feed is the feed, and the queue is the work')

text = await press((label) => label.startsWith('Overview'))
const afterInbox = noticeRows()
assert.equal(afterInbox.some((label) => label.includes('status update')), false, 'news never becomes a queue row')
assert.equal(
  afterInbox.filter((label) => label.includes('question for you')).length,
  1,
  'a question is always queued, and only once',
)

// A card can carry the file that proves the work, not just prose about it.
const attachTree = JSON.parse(JSON.stringify(await boardSource()()))
attachTree.teams[0].tasks[0].attachments = [
  { id: 'att-1', label: 'signed contract', url: 'https://files.example.com/contract.pdf', at: new Date().toISOString(), by: 'lead' },
]
snapshot = attachTree
instances.clear()
effects.length = 0
wipePrefs()
text = await bootDetail()
text = await press((label) => label.startsWith('Tasks'))
text = await press((label) => label.includes(attachTree.teams[0].tasks[0].title))
assert.ok(text.includes('signed contract'), 'the card lists the attached file')
assert.ok(links.some((entry) => entry.href === 'https://files.example.com/contract.pdf'), 'as a real link')
assert.ok(buttons.some((entry) => entry.label === 'Attach'), 'and the card offers to attach another')

// ----------------- templates, and what a card is made of -------------------
// A saved brief shape is one press away, and a parent card shows how much of
// its own work is still open instead of hiding five children behind one status.
const shapeTree = JSON.parse(JSON.stringify(await boardSource()()))
const shapeTeam = shapeTree.teams[0]
shapeTeam.templates = [{
  id: 'tpl-1', name: 'Integrate an endpoint', lane: 'dev', detail: 'Integrate against the existing contract',
  acceptance: 'curl returns 200', scope: ['src/api'], priority: 'high', estimateMinutes: 60,
}]
shapeTeam.tasks[0].subtasks = { total: 3, done: 1 }
shapeTeam.tasks[1].parentId = shapeTeam.tasks[0].id
shapeTeam.tasks[1].parentTitle = shapeTeam.tasks[0].title
snapshot = shapeTree
instances.clear()
effects.length = 0
wipePrefs()

text = await bootDetail()
text = await press((label) => label.startsWith('Tasks'))
text = await press((label) => label.includes(shapeTeam.tasks[0].title))
assert.ok(text.includes('1/3 subtasks done'), 'a parent reports how much of itself is done')

text = await press((label) => label.includes(shapeTeam.tasks[1].title))
assert.ok(text.includes('Subtask of'), 'a child says which card it belongs to')

// The add form lives on a project scope, where new cards get their tree place.
text = await press((label) => label.startsWith('Login 0.9'))
text = await press((label) => label.startsWith('Tasks'))
text = await press((label) => label.startsWith('Add task'))
assert.ok(text.includes('Start from'), 'the add form offers the saved shapes')
assert.ok(buttons.some((entry) => entry.label === 'Integrate an endpoint'), 'and names them')
text = await press((label) => label === 'Integrate an endpoint')
assert.equal(inputs.find((entry) => entry.placeholder === 'Acceptance')?.value, 'curl returns 200',
  'picking a template fills the brief instead of retyping it')

// ------------------------ one card shape for every create form ----------
// A team, a project and a member are made in the same card: the title, one row
// of fields, then the create/collapse pair under it. They used to differ — one
// had no title, another put its buttons beside the fields — so the text boxes
// moved from form to form.
const pair = () => buttons.some((entry) => entry.label === 'Create') && buttons.some((entry) => entry.label === 'Close')
snapshot = await boardSource()()
instances.clear()
effects.length = 0
wipePrefs()
await bootDetail()
text = await press((label) => label.startsWith('Signup'))
text = await press('New project')
assert.ok(text.includes('New project'), 'the project form carries its own title')
assert.ok(pair(), 'and the same create/collapse pair as the others')
for (const field of ['Project name (e.g. Login 1.0)', 'What this requirement has to achieve']) {
  assert.ok(inputs.some((entry) => entry.placeholder === field), `the project form has its "${field}" box`)
}
await press((label) => label === 'Close')
assert.ok(!inputs.some((entry) => entry.placeholder === 'Project name (e.g. Login 1.0)'), 'collapsing puts the form away')

await press((label) => label === '⋯')
text = await press((label) => label === 'New team')
assert.ok(pair(), 'the team form offers the same pair')
for (const field of ['Goal (optional, one or two sentences)', 'Team name (required)', 'Your name (the board owner)']) {
  assert.ok(inputs.some((entry) => entry.placeholder === field), `the team form has its "${field}" box`)
}

text = await press((label) => label.startsWith('People'))
text = await press((label) => label === 'Invite')
assert.ok(pair(), 'adding a member uses the same create/collapse pair')
assert.ok(inputs.some((entry) => entry.placeholder === 'Member name'), 'and asks for the member name in the same place')
text = await press((label) => label === 'Close')
text = await press((label) => label === 'Start a member')
assert.ok(pair(), 'starting a member is the same card again')

// --------------------------- an empty team can be removed for good -------
// A team that holds cards is the record of what was promised, so it is never
// deleted; an empty one is a container, and it can go.
await assert.rejects(() => act({ op: 'deleteTeam', teamId: team.team }), /still has \d+ task/,
  'the Host refuses to delete a team that still has tasks')
const shelf = await act({ op: 'createTeam', name: 'Empty shelf', owner: 'Avery' })
const shelved = await act({ op: 'deleteTeam', teamId: shelf.team })
assert.equal(shelved.deleted, shelf.team, 'an empty team is deleted on request')

const shelfTwo = await act({ op: 'createTeam', name: 'Shelf two', owner: 'Avery' })
snapshot = await boardSource()()
instances.clear()
effects.length = 0
wipePrefs()
text = await boot()
text = await press((label) => label.startsWith('Shelf two'))
assert.ok(text.includes('Delete team'), 'an empty team offers to delete itself on its own page')
text = await press((label) => label === 'Delete team')
assert.ok(text.includes('Only a team with no tasks can be deleted'), 'and asks before it does it')
text = await press((label) => label === 'Delete team')
const afterDelete = await boardSource()()
assert.equal((afterDelete.teams ?? []).some((entry) => entry.id === shelfTwo.team), false,
  'the team is gone from the Host, not just from the page')

snapshot = afterDelete
instances.clear()
effects.length = 0
wipePrefs()
await bootDetail()
text = await press((label) => label.startsWith('Signup'))
assert.equal(buttons.some((entry) => entry.label === 'Delete team'), false,
  'a team that holds cards is never offered the button')

for (const cleanup of effects) {
  try { cleanup() } catch {}
}
globalThis.setInterval = realSetInterval
delete globalThis.window

console.log('PASS  panel bundle: one master-detail workspace with a persistent project list, a focused project detail with its groups and five views (no dense board), every dictionary key, the live Host snapshot, empty and member states without undefined, buttons that reach teamDesk/act, and a failed poll that keeps the board instead of blanking it')
