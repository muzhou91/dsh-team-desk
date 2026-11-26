/**
 * Cross-account transport: one Host runs the hub, another DSH joins it over HTTP.
 *
 * This test uses two independent plugin instances in one process, which is the
 * same relationship two machines have: nothing is shared except the socket and
 * the token. The hub cannot see the member's Agents and the member cannot see
 * the hub's state file.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, parseEnvelope } from '../index.js'
import { boardAct, boardSource } from '../bridge.js'
import { createMemberClient } from '../remote.js'

const PORT = 28791
const BASE = `http://127.0.0.1:${PORT}`

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-hub-'))
const memberRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-member-'))

function makeAgent(sessionId) {
  return {
    session: { id: sessionId, header: {} },
    status: 'idle',
    inbox: [],
    followup(message) { this.inbox.push(message) },
  }
}

function boardContext() {
  const live = new Map()
  const registry = new Map()
  const disposers = []
  const ctx = {
    tools: { register(def) { registry.set(def.name, def) } },
    agents: { get: (id) => live.get(id) },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject() {},
  }
  return { ctx, live, registry, disposers }
}

// A stuck assertion must fail loudly instead of leaving a poll loop alive.
const watchdog = setTimeout(() => {
  console.error('TIMEOUT  the cross-account flow did not finish in 30s')
  process.exit(1)
}, 30000)
watchdog.unref()

function call(ctx, registry, name, args, sessionId) {
  const tool = registry.get(name)
  assert.ok(tool, `tool ${name} is registered`)
  return tool.execute(args, { agent: ctx.agents.get(sessionId) })
}

async function waitFor(check, label, timeoutMs = 4000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error(`timed out waiting for ${label}`)
}

// --- hub: one DSH hosting the board ---------------------------------------
const hubSide = boardContext()
const pm = makeAgent('sess-pm')
hubSide.live.set('sess-pm', pm)
await apply(hubSide.ctx, { root, mode: 'hub', port: PORT, listen: '127.0.0.1', intervalMs: 0 })

await waitFor(async () => {
  try {
    const response = await fetch(`${BASE}/team-desk/health`)
    return response.ok
  } catch {
    return false
  }
}, 'the hub to listen')

const created = await call(hubSide.ctx, hubSide.registry, 'desk_create', {
  goal: 'Ship the login page',
  name: 'Login team',
  role: 'pm',
  memberName: 'pm',
}, 'sess-pm')

const invite = await call(hubSide.ctx, hubSide.registry, 'desk_invite', {
  teamId: created.team,
  role: 'dev',
  memberName: 'Dana',
}, 'sess-pm')
assert.equal(invite.code.length, 6)
assert.match(invite.instructions, /Join a team/, 'the host is told how a remote DSH joins from its panel')
assert.match(invite.instructions, /hub http:\/\//, 'the invitation carries the hub URL the member must type')
assert.equal(invite.block.split('\n').length, 5, 'the copy-paste block is exactly the five facts a joiner needs')

// --- member: a different DSH, different account, no shared memory ----------
const joined = await createMemberClient({ hubUrl: BASE }).join(invite.code, 'Dana', 'dev')
assert.ok(joined.token.length > 20)
assert.equal(joined.teamId, created.team)
const dana = createMemberClient({ hubUrl: BASE, token: joined.token })

const board = await dana.board()
assert.equal(board.me.name, 'Dana')
assert.equal(board.team.goal, 'Ship the login page')
assert.equal(board.tasks.length, 0)

// --- work order travels: dispatch on the hub, wake the member's poll ------
const task = await call(hubSide.ctx, hubSide.registry, 'desk_task_create', {
  title: 'Implement the login form',
  detail: 'Email and password, visible validation messages.',
  acceptance: 'pnpm vitest run exits 0',
  assignee: 'Dana',
  scope: ['login-demo/src/'],
}, 'sess-pm')

const tick = await call(hubSide.ctx, hubSide.registry, 'desk_tick', {}, 'sess-pm')
assert.equal(tick.queued, 1, 'the pass queues the order for the remote owner')

const polled = await dana.poll(0, 5)
assert.equal(polled.messages.length, 1, 'the member receives the order exactly once')
assert.match(polled.messages[0].text, /Implement the login form/)
assert.match(polled.messages[0].text, /pnpm vitest run exits 0/)
// The first line is machine-readable, so the member Host knows what arrived
// without asking a model to classify a prose message.
const envelope = parseEnvelope(polled.messages[0].text)
assert.equal(envelope.kind, 'work_order', 'a dispatched task arrives as a work order')
assert.equal(envelope.meta.task, task.task.id)
assert.match(envelope.body, /Implement the login form/, 'the body is what the Agent reads')
const cursor = polled.cursor
assert.equal((await dana.poll(cursor, 0)).messages.length, 0, 'the cursor acknowledges what was served')
// The cursor also prunes: a served message leaves the durable inbox instead of
// sitting there forever. Without the prune the queue only grew, and the row cap
// then dropped the OLDEST row — which could be an unread message for a seat that
// had been away, so "exactly once" quietly became "at most once".
const prunedState = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
assert.deepEqual(
  prunedState.inbox[joined.memberId] ?? [],
  [],
  'acknowledged messages are gone from the durable inbox',
)

// --- the member acts on the shared board ----------------------------------
const claimed = await dana.task({ taskId: task.task.id, action: 'claim', expectedRevision: 1 })
assert.equal(claimed.task.status, 'claimed')
assert.equal(claimed.task.owner, 'Dana')
assert.equal(claimed.task.revision, 2)

const roster = await call(hubSide.ctx, hubSide.registry, 'desk_roster', {}, 'sess-pm')
const danaView = roster.members.find((member) => member.name === 'Dana')
assert.equal(danaView.remote, true, 'the roster marks a member that is not in this process')
assert.equal(danaView.role, 'dev')

// A stale revision from another machine is rejected, not applied.
await assert.rejects(
  () => dana.task({ taskId: task.task.id, action: 'complete', expectedRevision: 1, note: 'done' }),
  /stale revision/,
)

// --- a brief is answered across the account boundary ----------------------
// The order crosses the hub as an offer: the member can send it back with the
// change it needs, and the Lead answers on the far side of the boundary.
const offered = await call(hubSide.ctx, hubSide.registry, 'desk_task_create', {
  title: 'Split the login validation',
  assignee: 'Dana',
}, 'sess-pm')
await call(hubSide.ctx, hubSide.registry, 'desk_tick', {}, 'sess-pm')
const offeredNow = (await call(hubSide.ctx, hubSide.registry, 'desk_roster', {}, 'sess-pm'))
  .tasks.find((entry) => entry.id === offered.task.id)
assert.equal(offeredNow.status, 'proposed', 'work the hub hands out is an offer, not an order')
const countered = await dana.task({
  taskId: offered.task.id,
  action: 'counter',
  expectedRevision: offeredNow.revision,
  note: 'no scope and no way to prove it is done',
  scope: ['login-demo/src/'],
})
assert.equal(countered.task.status, 'proposed', 'the card stays at the intake gate until the Lead answers')
assert.equal(countered.task.proposal.by, 'Dana')
const quiet = await call(hubSide.ctx, hubSide.registry, 'desk_tick', {}, 'sess-pm')
assert.equal(quiet.queued, 0, 'a counter waiting on a person is not re-issued')
const adopted = await call(hubSide.ctx, hubSide.registry, 'desk_task_update', {
  taskId: offered.task.id,
  action: 'amend',
  scope: ['login-demo/src/'],
  acceptance: 'pnpm vitest run exits 0',
}, 'sess-pm')
assert.equal(adopted.task.proposal, null, 'amending answers the proposal and re-issues the brief')

// --- an order parked for an offline seat is revalidated when it returns ---
// The inbox is durable, not a time capsule: if the card moved while the member
// was away, the poll must say so instead of handing over the old snapshot.
const mark = cursor
await call(hubSide.ctx, hubSide.registry, 'desk_tick', {}, 'sess-pm')
const amendedAgain = await call(hubSide.ctx, hubSide.registry, 'desk_task_update', {
  taskId: offered.task.id,
  action: 'amend',
  title: 'Split the login validation, second pass',
}, 'sess-pm')
const served = await dana.poll(mark, 20)
const parkedMessage = served.messages.find((message) => message.text.includes(offered.task.id))
assert.ok(parkedMessage, 'the parked order is still served once')
const parkedEnvelope = parseEnvelope(parkedMessage.text)
assert.equal(parkedEnvelope.kind, 'stale', 'an order the board moved past is served as stale, not as work')
assert.match(parkedEnvelope.body, /Do not act/)
assert.match(parkedEnvelope.body, new RegExp(`revision ${amendedAgain.task.revision}`))

// --- messages cross both ways --------------------------------------------
await dana.send('pm', 'Form is in progress.')
await waitFor(() => pm.inbox.some((message) => /Form is in progress/.test(message.content[0].text)), 'the PM to receive the message')

const asked = await dana.ask('pm', 'Which port should the dev server use?')
await waitFor(() => pm.inbox.some((message) => /Which port/.test(message.content[0].text)), 'the PM to receive the question')
await call(hubSide.ctx, hubSide.registry, 'desk_answer', { askId: asked.ask, answer: '5173' }, 'sess-pm')

const answered = await dana.poll(cursor, 5)
const answerText = answered.messages.map((message) => message.text).join('\n')
assert.match(answerText, /5173/, 'the answer reaches the member as a message')

// --- the board rejects anyone without a valid token -----------------------
await assert.rejects(() => createMemberClient({ hubUrl: BASE, token: 'not-a-token' }).board(), /401|invalid token/)
await assert.rejects(() => createMemberClient({ hubUrl: BASE }).join(invite.code, 'Eve', 'dev'), /unknown invitation/)

// --- a member-mode DSH runs the work in its own Session -------------------
const memberSide = boardContext()
const createdSessions = []
const memberCtx = {
  ...memberSide.ctx,
  agents: {
    get: (id) => memberSide.live.get(id),
    async create(options) {
      createdSessions.push(options)
      const agent = makeAgent(options.sessionId)
      memberSide.live.set(options.sessionId, agent)
      return { agent, async dispose() {} }
    },
    async resume() { throw new Error('nothing to resume') },
  },
  get(service) {
    if (service !== 'agentPresets') return undefined
    return { async mount() { return { id: 'team-tester' } } }
  },
}
const testerInvite = await call(hubSide.ctx, hubSide.registry, 'desk_invite', {
  teamId: created.team,
  role: 'tester',
  memberName: 'Rui',
}, 'sess-pm')

await apply(memberCtx, {
  root: memberRoot,
  mode: 'member',
  hubUrl: BASE,
  invite: testerInvite.code,
  memberName: 'Rui',
  memberRole: 'tester',
  memberWorkdir: memberRoot,
  intervalMs: 0,
})

await waitFor(async () => {
  const current = await call(hubSide.ctx, hubSide.registry, 'desk_roster', {}, 'sess-pm')
  return current.members.some((member) => member.name === 'Rui')
}, 'the member Host to join by itself')

const gate = await call(hubSide.ctx, hubSide.registry, 'desk_task_create', {
  title: 'Accept the login page',
  acceptance: 'pnpm e2e exits 0',
  assignee: 'Rui',
}, 'sess-pm')
await call(hubSide.ctx, hubSide.registry, 'desk_tick', {}, 'sess-pm')

await waitFor(() => createdSessions.length === 1, 'the member Host to start a Session for the order')
const deliveredToRui = memberSide.live.get(createdSessions[0].sessionId)
assert.ok(deliveredToRui, 'the Session is live on the member Host')
assert.match(deliveredToRui.inbox[0].content[0].text, /Accept the login page/)
assert.equal(createdSessions[0].meta.agentPreset, 'team-tester', 'the member runs its role composition')

// The member's own tools refuse hub-only work instead of pretending it worked.
const refused = memberSide.registry.get('desk_staff')
await assert.rejects(
  async () => refused.execute({ role: 'dev', memberName: 'x' }, { agent: deliveredToRui }),
  /runs on the team host/,
)

// A member that disappears keeps its order: the inbox is the guarantee.
const gateCursor = await dana.poll(cursor, 0)
assert.ok(gateCursor.cursor >= cursor)

// --- leaving frees the seat and returns the work it held ------------------
const left = await dana.leave()
assert.equal(left.left, true)
assert.equal(left.name, 'Dana')
assert.deepEqual(
  [...left.released].sort(),
  [task.task.id, offered.task.id].sort(),
  'both the claimed task and the offer it had not answered go back to the board',
)

const afterLeave = await call(hubSide.ctx, hubSide.registry, 'desk_roster', {}, 'sess-pm')
assert.equal(afterLeave.members.some((member) => member.name === 'Dana'), false, 'the seat is gone')
assert.equal(
  afterLeave.tasks.find((entry) => entry.id === task.task.id).status,
  'open',
  'the released task can be picked up again',
)
await assert.rejects(() => dana.board(), /401|invalid token/, 'a left member can no longer read the board')

// --- a DSH with no member config joins from its own page ------------------
// This is the panel path: the person types hub + code, the Host redeems it,
// and the very same board starts reading the remote team. No profile edit.
const joinerRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-joiner-'))
const joinerSide = boardContext()
joinerSide.ctx.agents = {
  get: (id) => joinerSide.live.get(id),
  async create({ sessionId }) {
    const agent = makeAgent(sessionId)
    joinerSide.live.set(sessionId, agent)
    return { agent, async dispose() {} }
  },
  async resume() { throw new Error('nothing to resume') },
}
await apply(joinerSide.ctx, { root: joinerRoot, mode: 'local', memberWorkdir: joinerRoot, intervalMs: 0 })
const joinAct = boardAct()

const kimInvite = await call(hubSide.ctx, hubSide.registry, 'desk_invite', {
  teamId: created.team,
  role: 'dev',
  memberName: 'Kim',
}, 'sess-pm')
const joinedFromPage = await joinAct({ op: 'join', hubUrl: BASE, invite: kimInvite.code, memberName: 'Kim', role: 'dev' })
assert.equal(joinedFromPage.role, 'dev')
assert.equal(joinedFromPage.teamId, created.team)

const asMember = await boardSource()()
assert.equal(asMember.kind, 'member', 'after joining, the panel reads the hub, not an empty local store')
assert.equal(asMember.me.name, 'Kim')
assert.equal(asMember.teams[0].progress.total, asMember.teams[0].tasks.length, 'a member sees the same derived progress')

await waitFor(async () => {
  const current = await call(hubSide.ctx, hubSide.registry, 'desk_roster', {}, 'sess-pm')
  return current.members.some((member) => member.name === 'Kim')
}, 'the page-joined member to appear on the host roster')

// The member page takes an offer through the same gate. `confirm` has to
// survive the hop to the hub, or the person pressing "take it" would be told to
// confirm something the page cannot send.
const pageOffered = await call(hubSide.ctx, hubSide.registry, 'desk_task_create', {
  title: 'Write the login copy',
  assignee: 'Kim',
}, 'sess-pm')
await call(hubSide.ctx, hubSide.registry, 'desk_tick', {}, 'sess-pm')
const pageBoard = await joinAct({ op: 'refresh' })
const pageTask = pageBoard.teams[0].tasks.find((entry) => entry.id === pageOffered.task.id)
assert.equal(pageTask.status, 'proposed', 'the member page sees the offer before it is taken')
const pageClaim = await joinAct({
  op: 'taskUpdate',
  taskId: pageTask.id,
  action: 'claim',
  expectedRevision: pageTask.revision,
  confirm: true,
})
assert.equal(pageClaim.task.status, 'claimed', 'confirm crosses from the member page to the hub')

const kimLeft = await joinAct({ op: 'leave' })
assert.equal(kimLeft.left, true)
const afterKim = await call(hubSide.ctx, hubSide.registry, 'desk_roster', {}, 'sess-pm')
assert.equal(afterKim.members.some((member) => member.name === 'Kim'), false, 'leaving from the page frees the seat')

// --- an invitation seats the person it names, over HTTP too ----------------
// The seat belongs to the invited identity. Taking the name from the joiner let
// a forwarded code seat a stranger under a label the Lead never issued, which
// then reads on the roster as "the invitation did not work".
const rinInvite = await call(hubSide.ctx, hubSide.registry, 'desk_invite', {
  teamId: created.team,
  role: 'tester',
  memberName: 'Rin',
}, 'sess-pm')
await assert.rejects(
  () => createMemberClient({ hubUrl: BASE }).join(rinInvite.code, 'Mallory', 'tester'),
  /this invitation is for "Rin"/,
  'a code cannot be redeemed under a different name',
)
await assert.rejects(
  () => createMemberClient({ hubUrl: BASE }).join(rinInvite.code, 'Rin', 'dev'),
  /this invitation is for the tester role/,
  'a code cannot be redeemed for a different role',
)
const rin = await createMemberClient({ hubUrl: BASE }).join(rinInvite.code, 'rin', 'tester')
assert.equal(rin.name, 'Rin', 'the seat keeps the invited spelling of the name, whatever case the joiner types')

// --- an invitation ages out on the HTTP path as well ----------------------
// The local `desk_join` always checked the week. The hub's own join did not, so
// a code forwarded months ago still seated a member. The hub is reloaded from
// the same state file with that one invitation backdated, which is exactly the
// state a stale code leaves behind.
const staleInvite = await call(hubSide.ctx, hubSide.registry, 'desk_invite', {
  teamId: created.team,
  role: 'dev',
  memberName: 'Old Code',
}, 'sess-pm')
// A member that crashed mid-turn leaves `busy: true` behind. The flag is only
// as true as the last heartbeat, so this seat has to keep receiving work: before
// the fix it blocked its own lane forever and only a human could unlock it.
const parked = await call(hubSide.ctx, hubSide.registry, 'desk_task_create', {
  teamId: created.team,
  title: 'Rotate the session key',
  acceptance: 'the old key stops verifying and the new one signs a request',
  lane: 'tester',
  assignee: 'Rin',
}, 'sess-pm')
const parkedId = parked.task.id

const hubState = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
assert.ok(hubState.teams[created.team].invites[staleInvite.code], 'the code is in the invitation table')
hubState.teams[created.team].invites[staleInvite.code].createdAt = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString()
// Backdate the crash: still flagged busy, but the heartbeat stopped ten minutes
// ago. The card is put back in the open queue so dispatch has something to offer.
const crashed = Object.values(hubState.teams[created.team].members).find((member) => member.name === 'Rin')
assert.ok(crashed, 'the member record is in the state file')
crashed.busy = true
crashed.lastSeenAt = new Date(Date.now() - 10 * 60_000).toISOString()
const parkedCard = hubState.teams[created.team].tasks[parkedId]
parkedCard.status = 'open'
parkedCard.dispatchedAt = null
fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify(hubState, null, 2))

// Stop writing through the first hub before it can save over the backdated
// file, then bring a second hub up on the same state root.
for (const dispose of hubSide.disposers) {
  try {
    await dispose()
  } catch {}
}
const PORT2 = 28792
const BASE2 = `http://127.0.0.1:${PORT2}`
const agedSide = boardContext()
const agedPm = makeAgent('sess-pm')
agedSide.live.set('sess-pm', agedPm)
// The dev lane is deliberately left with no team preset: the seat then falls
// back to the built-in one, which is exactly the case where the join response
// and the stored seat used to disagree.
await apply(agedSide.ctx, { root, mode: 'hub', port: PORT2, listen: '127.0.0.1', intervalMs: 0, presets: { dev: '' } })
await waitFor(async () => {
  try {
    return (await fetch(`http://127.0.0.1:${PORT2}/team-desk/health`)).ok
  } catch {
    return false
  }
}, 'the reloaded hub to listen')

await assert.rejects(
  () => createMemberClient({ hubUrl: BASE2 }).join(staleInvite.code, 'Old Code', 'dev'),
  /invitation code expired/,
  'a code older than a week is refused over HTTP, not only in the local Session',
)

// --- the join response names the preset the seat was actually given -------
// With no team preset on the dev lane the seat falls back to `team-dev`. The
// response used to report the team default (null here) while the seat stored the
// fallback, so the member Session mounted a different composition than the board
// showed for the same seat.
const devInvite = await call(agedSide.ctx, agedSide.registry, 'desk_invite', {
  teamId: created.team,
  role: 'dev',
  memberName: 'Prem',
}, 'sess-pm')
const prem = await createMemberClient({ hubUrl: BASE2 }).join(devInvite.code, 'Prem', 'dev')
const premBoard = await createMemberClient({ hubUrl: BASE2, token: prem.token }).board()
assert.equal(prem.preset, premBoard.me.preset, 'the join response and the board name the same preset')
assert.equal(prem.preset, 'team-dev', 'which is the fallback the seat was created with, not the empty team default')
const agedBoard = await call(agedSide.ctx, agedSide.registry, 'desk_roster', {}, 'sess-pm')
assert.equal(agedBoard.members.some((member) => member.name === 'Old Code'), false, 'an expired code seats nobody')

// The crashed seat is offered its work again, because a heartbeat that stopped
// is not a member that is still working.
const revivedTick = await call(agedSide.ctx, agedSide.registry, 'desk_tick', {}, 'sess-pm')
assert.ok(revivedTick.queued >= 1, 'work is offered to a member whose busy flag outlived its heartbeat')
assert.ok(revivedTick.delivered >= 1, 'the order reaches the member instead of waiting for a flag that never clears')
const facing = await call(agedSide.ctx, agedSide.registry, 'desk_roster', {}, 'sess-pm')
const parkedView = (facing.tasks ?? []).find((task) => task.id === parkedId)
assert.ok(parkedView, 'the parked card is on the board')
assert.equal(parkedView.status, 'proposed', 'the card is offered rather than stuck behind a dead busy flag')
assert.equal(parkedView.owner, 'Rin', 'and it is offered to the seat that crashed')

for (const dispose of [...agedSide.disposers, ...memberSide.disposers]) {
  try {
    await dispose()
  } catch {}
}
console.log('PASS  cross-account hub: invite, join, work order, cursor, claim, CAS, messages, ask/answer, stale inbox revalidation, auth, member-side Session, page-driven join and leave, invited-name binding, expired-code refusal over HTTP, a join response that names the stored preset')
process.exit(0)
