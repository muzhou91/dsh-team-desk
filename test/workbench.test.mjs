/**
 * The Lead's window into the workbench: read the board from any Session, then
 * file recognised tasks into it in one call. The rules are the board's rules —
 * these tests check the interface, not a second implementation of them.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { messageAction } from '../bridge.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-wb-'))
const registry = new Map()
const live = new Map()
// The chat buttons read the message through the optional sessionQuery service.
const messages = new Map()

function agent(id) {
  const a = {
    session: { id, header: { id } },
    status: 'idle',
    inbox: [],
    followup(message) { this.inbox.push(message) },
  }
  live.set(id, a)
  return a
}

const ctx = {
  tools: { register(def) { registry.set(def.name, def) } },
  agents: {
    get(id) { return live.get(id) },
    async create(options) {
      const a = agent(options.sessionId)
      await options.setup?.({}, a)
      return { agent: a, async dispose() { live.delete(options.sessionId) } }
    },
  },
  get(service) {
    if (service === 'approval') return { setPolicy() {} }
    if (service === 'sessionQuery') {
      return {
        async inspectSession(sessionId, read) {
          return read({ deriveMessages: () => messages.get(sessionId) ?? [] })
        },
      }
    }
    return undefined
  },
  effect(fn) { return fn() },
  inject(_deps, callback) { callback(this) },
}

apply(ctx, { root, intervalMs: 0 })
const call = async (name, args, sessionId) => {
  const tool = registry.get(name)
  assert.ok(tool, `missing tool ${name}`)
  return await tool.execute(args, { agent: live.get(sessionId) })
}

// A Lead holds the requirement in its own Session; the workbench is reachable
// before it has filed anything.
agent('lead')
const created = await call('desk_create', { goal: 'Ship the workbench intake path' }, 'lead')
const teamId = created.team

// --- desk_workbench: read from a Session with no seat at all ----------------
agent('outside')
const empty = await call('desk_workbench', {}, 'outside')
assert.equal(empty.kind, 'workbench')
assert.equal(empty.counts.teams, 1)
assert.equal(empty.counts.tasks, 0)
assert.match(empty.next, /desk_dispatch/)
const scope = await call('desk_workbench', { teamId, project: 'missing' }, 'outside')
assert.equal(scope.teams.length, 1, 'scoping to a team keeps it')
assert.equal(scope.teams[0].projects.length, 0, 'an unknown project narrows to nothing')

// --- desk_dispatch: file recognised tasks with key-based dependencies ------
const filed = await call('desk_dispatch', {
  tasks: [
    { key: 'brief', title: 'Write the signup brief', lane: 'pm', acceptance: 'brief.md names the scope' },
    { key: 'form', title: 'Build the signup form', lane: 'dev', dependsOn: ['brief'], scope: ['src/signup'], acceptance: 'pnpm test signup exits 0' },
  ],
}, 'lead')
assert.equal(filed.created.length, 2)
const [brief, form] = filed.created
assert.match(brief.id, /^task-/)
assert.deepEqual(form.deps, [brief.id], 'a batch key resolves to the generated task id')
assert.equal(filed.workbench.teams[0].tasks.length, 2, 'the return carries the follow-up state')

const readBack = await call('desk_workbench', {}, 'outside')
assert.equal(readBack.counts.tasks, 2)
assert.deepEqual(
  readBack.teams[0].tasks.find((task) => task.id === form.id).deps,
  [brief.id],
  'dependencies survive into the read face',
)
assert.equal(
  readBack.teams[0].tasks.find((task) => task.id === form.id).acceptance.includes('pnpm'),
  true,
  'the acceptance check survives into the read face',
)

// --- a failed batch leaves the board untouched -----------------------------
await assert.rejects(
  () => call('desk_dispatch', {
    tasks: [
      { title: 'A card that would be filed first' },
      { title: 'A card with a bad dependency', dependsOn: ['nowhere'] },
    ],
  }, 'lead'),
  /depends on unknown task "nowhere"/,
)
assert.equal((await call('desk_workbench', {}, 'outside')).counts.tasks, 2, 'no partial commit')
await assert.rejects(
  () => call('desk_dispatch', { tasks: [{ key: 'x', title: 'a' }, { key: 'x', title: 'b' }] }, 'lead'),
  /duplicate task key "x"/,
)

// --- group inheritance and immediate dispatch ------------------------------
await call('desk_project_create', { name: 'Login 1.0', goal: 'Only the login page' }, 'lead')
await call('desk_group_create', { project: 'Login 1.0', kind: 'frontend' }, 'lead')
const grouped = await call('desk_dispatch', {
  tasks: [{ title: 'Style the login form', group: 'frontend', acceptance: 'screenshot matches the spec' }],
  dispatch: true,
}, 'lead')
assert.equal(grouped.created[0].lane, 'dev', 'a card inherits its group lane')
assert.ok(grouped.created[0].group, 'and is filed in the group')
assert.ok(grouped.dispatch && typeof grouped.dispatch.queued === 'number', 'an immediate pass ran')

const scoped = await call('desk_workbench', { project: 'Login 1.0' }, 'outside')
assert.equal(scoped.teams[0].projects.length, 1)
assert.equal(scoped.teams[0].tasks.length, 1, 'the project filter narrows the cards too')
assert.equal(scoped.teams[0].projects[0].groups[0].lane, 'dev')

// --- a seated member cannot add work ---------------------------------------
const invite = await call('desk_invite', { teamId, role: 'dev', memberName: 'Dana' }, 'lead')
agent('dev')
await call('desk_join', { code: invite.code }, 'dev')
await assert.rejects(
  () => call('desk_dispatch', { tasks: [{ title: 'Self-assigned work' }] }, 'dev'),
  /only the Lead, the PM, or the team creator/,
)
// A window that belongs to no team may read the board, but not write to it:
// without a seat there is nobody the board could hold responsible for the card.
await assert.rejects(
  () => call('desk_dispatch', {
    teamId,
    tasks: [{ title: 'File from the lead window', lane: 'tester', acceptance: 'the e2e run passes' }],
  }, 'outside'),
  /has no seat in/,
  'a seatless window cannot file work into a team it does not belong to',
)

// --- chat-message actions: context + one-click decompose --------------------
const runMessageAction = messageAction()
assert.ok(typeof runMessageAction === `function`, `message action handler is installed`)
const before = (await call('desk_workbench', {}, 'outside')).counts.tasks
const context = await runMessageAction({ op: `context`, sessionId: `lead` })
assert.equal(context.ok, true)
assert.equal(context.workbench.counts.tasks, before, `context reads the same board`)
const contextOutside = await runMessageAction({ op: `context`, sessionId: `outside` })
assert.equal(contextOutside.ok, true, `context is read-only from any Session`)

messages.set(`lead`, [{
  id: `m-plan`,
  content: [{ type: `text`, text: `Here is the plan:\n- [ ] Write the intake brief\n- [ ] Build the intake form\n- [ ] Verify the intake flow` }],
}])
const decomposed = await runMessageAction({ op: `decompose`, sessionId: `lead`, messageId: `m-plan`, teamId })
assert.equal(decomposed.ok, true)
assert.equal(decomposed.created.length, 3, `each checklist item becomes a card`)
assert.match(decomposed.created[0].title, /Write the intake brief/)
assert.equal((await call('desk_workbench', {}, 'outside')).counts.tasks, before + 3, `the cards are on the board`)

// A free-form message falls back to one card carrying the whole text.
messages.set(`lead`, [{ id: `m-free`, content: [{ type: `text`, text: `Ship the intake page with a brief, a form and a verification step.` }] }])
const free = await runMessageAction({ op: `decompose`, sessionId: `lead`, messageId: `m-free`, teamId })
assert.equal(free.created.length, 1, `a free-form message files one card`)
assert.match(free.created[0].title, /Ship the intake page/)

// A seated non-manager cannot file work through the button either.
messages.set(`dev`, [{ id: `m-dev`, content: [{ type: `text`, text: `- [ ] My own work` }] }])
await assert.rejects(
  () => runMessageAction({ op: `decompose`, sessionId: `dev`, messageId: `m-dev`, teamId }),
  /only the Lead, the PM, or the team creator/,
)
await assert.rejects(
  () => runMessageAction({ op: `decompose`, sessionId: `lead`, messageId: `m-missing`, teamId }),
  /no text to decompose/,
)
await assert.rejects(
  () => runMessageAction({ op: `unknown`, sessionId: `lead` }),
  /unknown message action/,
)

console.log('PASS  workbench interface: read from any Session, atomic bulk dispatch with key dependencies, group inheritance, immediate dispatch, manager authorization, and chat-message context/decompose actions')
