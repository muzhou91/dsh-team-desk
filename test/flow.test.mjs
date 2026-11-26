import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, staleReason, staleHasLiveReader } from '../index.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-'))
const registry = new Map()
const live = new Map()
const staffed = []
const mounted = []
const handles = new Map()
const policies = new Map()
const titles = new Map()

function agent(id, header) {
  const a = {
    session: { id, header: header ?? { id } },
    status: 'idle',
    inbox: [],
    followup(message) {
      // Mirrors the persisted inbox invariant: every pending message needs a
      // unique id, so a queue that reuses one id (or omits it) is rejected.
      if (message.id === undefined) throw new Error('message "undefined" is already pending')
      if (this.inbox.some((seen) => seen.id === message.id)) {
        throw new Error(`message "${message.id}" is already pending`)
      }
      // A restored Session validates every stored `user/message` event, so a
      // followup missing its role corrupts the log on reload.
      if (message.role !== 'user') throw new Error('followup message must have role "user"')
      this.inbox.push(message)
    },
  }
  live.set(id, a)
  return a
}

const ctx = {
  tools: { register(def) { registry.set(def.name, def) } },
  agents: {
    get(id) { return live.get(id) },
    async create(options) {
      staffed.push(options)
      const a = agent(options.sessionId, options.meta)
      await options.setup?.({}, a)
      handles.set(options.sessionId, { agent: a, async dispose() { live.delete(options.sessionId) } })
      return handles.get(options.sessionId)
    },
  },
  get(service) {
    if (service === 'approval') {
      return { setPolicy(a, policy) { policies.set(a.session.id, policy) } }
    }
    if (service === 'sessionTitle') {
      return { rename(session, title) { titles.set(session.id, title); return { title, eventSeq: 0 } } }
    }
    if (service !== 'agentPresets') return undefined
    return { async mount(_agentCtx, id) { mounted.push(id); return { id } } }
  },
  effect(fn) { return fn() },
  inject(_deps, callback) { callback(this) },
}

apply(ctx, { root, intervalMs: 0 })
const names = [...registry.keys()]
// 20 board tools, the four document tools added with project documents, the
// three that make documents versioned (history, restore, publish), and templates.
assert.equal(names.length, 27)

const call = async (name, args, sessionId) => {
  const tool = registry.get(name)
  assert.ok(tool, `missing tool ${name}`)
  return await tool.execute(args, { agent: live.get(sessionId) })
}

const taskById = async (id) => {
  const board = await call('desk_roster', {}, 'sess-lead')
  return board.tasks.find((task) => task.id === id)
}

// --- 1. The Lead takes the requirement and creates the team ----------------
agent('sess-lead')
const created = await call('desk_create', { goal: 'Ship the login page with tests' }, 'sess-lead')
assert.match(created.team, /^team-/)
assert.equal(created.role, 'lead', 'the Session that holds the requirement is the Lead')
assert.deepEqual(created.lanePresets, {
  lead: 'team-lead', pm: 'team-pm', dev: 'team-dev', tester: 'team-tester',
}, 'the team freezes the lane → preset map it routes by')

// --- 2. Invite a PM, a dev and a tester ------------------------------------
const pmInvite = await call('desk_invite', { teamId: created.team, role: 'pm', memberName: 'Mia' }, 'sess-lead')
const devInvite = await call('desk_invite', { teamId: created.team, role: 'dev', memberName: 'Dana', note: 'Own src/login' }, 'sess-lead')
const testInvite = await call('desk_invite', { teamId: created.team, role: 'tester', memberName: 'Rui' }, 'sess-lead')
assert.equal(devInvite.preset, 'team-dev', 'an invitation carries the preset that will compose the seat')

// --- 3. Members join from their own Sessions -------------------------------
agent('sess-pm')
agent('sess-dev')
agent('sess-tester')
assert.equal((await call('desk_join', { code: pmInvite.code }, 'sess-pm')).member, 'Mia')
assert.equal((await call('desk_join', { code: devInvite.code }, 'sess-dev')).member, 'Dana')
assert.equal((await call('desk_join', { code: testInvite.code }, 'sess-tester')).member, 'Rui')

// a code cannot be redeemed twice
agent('sess-x')
await assert.rejects(() => call('desk_join', { code: devInvite.code }, 'sess-x'), /unknown or already redeemed/)

// --- 3b. The PM staffs a second tester seat without anyone opening a Session ---
const staffedMember = await call('desk_staff', {
  role: 'tester',
  memberName: 'Ash',
  note: 'Own the regression suite.',
}, 'sess-pm')
assert.equal(staffedMember.preset, 'team-tester')
assert.match(staffedMember.session, /^session-/, 'the id follows the Session id convention')
assert.deepEqual(mounted, ['team-tester'], 'the role preset is composed before the member starts')
assert.equal(staffed.length, 1)
assert.equal(staffed[0].meta.agentPreset, 'team-tester')
assert.equal(policies.get(staffedMember.session), 'never', 'a staffed member does not wait for a human approval')
const ash = live.get(staffedMember.session)
assert.match(ash.inbox[0].content[0].text, /started by the team/)
assert.match(ash.inbox[0].content[0].text, /regression suite/)
assert.equal(
  titles.get(staffedMember.session),
  'Ship the login page with tests · Tester',
  'a Session the team starts is named after its team and seat, never an auto-title',
)

// only a manager may invite or staff, and names stay unique
await assert.rejects(
  () => call('desk_invite', { teamId: created.team, role: 'dev', memberName: 'Bo' }, 'sess-dev'),
  /only the Lead, the PM, or the team creator can invite/,
)
await assert.rejects(
  () => call('desk_staff', { role: 'dev', memberName: 'Bo' }, 'sess-dev'),
  /only the Lead, the PM, or the team creator can staff/,
)
await assert.rejects(
  () => call('desk_staff', { role: 'dev', memberName: 'Ash' }, 'sess-pm'),
  /already used/,
)

let roster0 = await call('desk_roster', {}, 'sess-lead')
assert.equal(roster0.members.length, 5, 'lead + pm + dev + two tester seats')
assert.deepEqual(
  roster0.members.find((member) => member.name === 'Ash'),
  { name: 'Ash', role: 'tester', lane: 'tester', preset: 'team-tester', origin: 'staffed', remote: false, online: true, needsSession: false },
)

// --- 4. The Lead splits the work by lane, not by name ----------------------
const task = await call('desk_task_create', {
  title: 'Implement the login form',
  acceptance: 'pnpm test login passes and empty password is rejected',
  lane: 'dev',
  scope: ['src/login'],
}, 'sess-lead')
assert.equal(task.ready, true)
assert.equal(task.task.owner, 'Dana', 'a lane with no named owner routes to the dev seat')
assert.equal(task.task.preset, 'team-dev')
const taskId = task.task.id

const reviewTask = await call('desk_task_create', {
  title: 'Review the login page',
  lane: 'tester',
  assignee: 'Rui',
  dependsOn: [taskId],
}, 'sess-lead')
assert.equal(reviewTask.ready, false)
assert.equal(reviewTask.task.preset, 'team-tester')

// an unknown lane fails loudly instead of silently dropping the routing
await assert.rejects(
  () => call('desk_task_create', { title: 'Nope', lane: 'ops' }, 'sess-lead'),
  /unknown lane/,
)

// --- 5. Dispatch wakes the live, idle owner -------------------------------
let tick = await call('desk_tick', {}, 'sess-lead')
assert.equal(tick.queued, 1)
assert.equal(live.get('sess-dev').inbox.length, 2, 'join notice + work order')
assert.match(live.get('sess-dev').inbox.at(-1).content[0].text, /task-/)
assert.match(live.get('sess-dev').inbox.at(-1).content[0].text, /Lane: dev/, 'the order names the lane it was routed by')
assert.equal(live.get('sess-tester').inbox.length, 1, 'dependent task must not dispatch')
assert.equal(titles.has('sess-dev'), false, 'a Session a person joined keeps the name its owner gave it')

// a repeated tick does not spam the same work order
tick = await call('desk_tick', {}, 'sess-lead')
assert.equal(tick.queued, 0)

// --- 5b. The brief is answered before it is worked ------------------------
// Dispatch does not hand out work, it makes an offer. A brief with no scope and
// no acceptance check cannot be taken on the agent's own judgment: the person
// behind the seat confirms it, and the claim records that a person did.
const vague = await call('desk_task_create', { title: 'Polish the empty state', lane: 'dev' }, 'sess-lead')
await call('desk_tick', {}, 'sess-lead')
let vagueNow = await taskById(vague.task.id)
assert.equal(vagueNow.status, 'proposed', 'a dispatched brief waits for the member to take it')
await assert.rejects(
  () => call('desk_task_update', { taskId: vague.task.id, action: 'claim' }, 'sess-dev'),
  /no acceptance check and write scope/,
  'an underspecified brief is not claimed without a person confirming it',
)

const countered = await call('desk_task_update', {
  taskId: vague.task.id,
  action: 'counter',
  expectedRevision: vagueNow.revision,
  note: 'one turn cannot cover both the empty state and its error path',
  scope: ['src/empty'],
}, 'sess-dev')
assert.equal(countered.task.status, 'proposed', 'a counter leaves the card where it was: the next move is the Lead\'s')
assert.equal(countered.task.proposal.by, 'Dana')
assert.match(live.get('sess-lead').inbox.at(-1).content[0].text, /sent back/, 'the Lead hears the counter, not a queue')
tick = await call('desk_tick', {}, 'sess-lead')
assert.equal(tick.queued, 0, 'a brief waiting on a person is not issued again')

const adopted = await call('desk_task_update', {
  taskId: vague.task.id,
  action: 'amend',
  expectedRevision: countered.task.revision,
  scope: ['src/empty'],
  acceptance: 'the empty state renders and logs nothing',
}, 'sess-lead')
assert.equal(adopted.task.proposal, null, 'amending is how a counter is answered')
tick = await call('desk_tick', {}, 'sess-lead')
assert.equal(tick.queued, 1, 'the amended brief goes back out to the same seat')

const declined = await call('desk_task_update', {
  taskId: vague.task.id,
  action: 'decline',
  expectedRevision: adopted.task.revision,
  note: 'this is design work, not implementation',
}, 'sess-dev')
assert.equal(declined.task.status, 'open', 'a declined brief goes back to the board')
assert.equal(declined.task.owner, null)
assert.match(live.get('sess-lead').inbox.at(-1).content[0].text, /declined/)
tick = await call('desk_tick', {}, 'sess-lead')
assert.equal(tick.queued, 0, 'the board does not offer a brief to the member that refused it')

// The other path through the same gate: a person says yes, and the claim says
// so, so the board can tell a confirmed start from an assumed one.
const taken = await call('desk_task_create', { title: 'Copy pass on the empty state', lane: 'pm' }, 'sess-lead')
await call('desk_tick', {}, 'sess-lead')
const confirmed = await call('desk_task_update', { taskId: taken.task.id, action: 'claim', confirm: true }, 'sess-pm')
assert.equal(confirmed.task.status, 'claimed')
assert.equal(confirmed.task.intake.confirmed, true, 'the claim records that a person confirmed an underspecified brief')

// --- 6. Dev submits, the tester verifies, the Lead accepts ------------------------
const claimed = await call('desk_task_update', { taskId, action: 'claim', expectedRevision: 1 }, 'sess-dev')
assert.equal(claimed.task.status, 'claimed')
assert.equal(claimed.task.revision, 2)

// stale revision is rejected
await assert.rejects(
  () => call('desk_task_update', { taskId, action: 'complete', expectedRevision: 1 }, 'sess-dev'),
  /stale revision/,
)

const submitted = await call('desk_task_update', { taskId, action: 'complete', note: 'pnpm test login: 12 passed' }, 'sess-dev')
assert.equal(submitted.task.status, 'review', 'work goes to verification, not straight to done')
assert.match(live.get('sess-tester').inbox.at(-1).content[0].text, /ready for verification/, 'the tester seat is woken by the submission')
assert.match(live.get('sess-lead').inbox.at(-1).content[0].text, /ready for verification/, 'the Lead sees the submission too')

// the chain is enforced: verification cannot be skipped, and the author cannot
await assert.rejects(
  () => call('desk_task_update', { taskId, action: 'accept', note: 'just take it' }, 'sess-lead'),
  /the Tester has not verified this task yet/,
)
await assert.rejects(
  () => call('desk_task_update', { taskId, action: 'verify' }, 'sess-dev'),
  /cannot be verified by the member who did it/,
)
await assert.rejects(
  () => call('desk_task_update', { taskId, action: 'verify' }, 'sess-dev'),
  /cannot be verified/,
)

const verified = await call('desk_task_update', { taskId, action: 'verify', note: 'ran pnpm test login: 12 passed' }, 'sess-tester')
assert.equal(verified.task.status, 'verified', 'the tester passing moves it to the final gate')
assert.match(live.get('sess-lead').inbox.at(-1).content[0].text, /passed verification/, 'the Lead is asked to accept')

// a dependent task waits for acceptance, not for submission or verification
tick = await call('desk_tick', {}, 'sess-lead')
assert.equal(tick.queued, 0, 'a verified but unaccepted dependency still blocks the dependent task')

const accepted = await call('desk_task_update', { taskId, action: 'accept', note: 'reproduced, matches acceptance' }, 'sess-lead')
assert.equal(accepted.task.status, 'done')
assert.match(live.get('sess-dev').inbox.at(-1).content[0].text, /Accepted:/, 'the author hears the final decision')

// --- 6c. An author who is also the only manager must not deadlock at the gate
// The rule blocks self-certification, not authorship. Verify already refuses
// the author, so once someone else has signed off, the Lead has to be able to
// run the bookkeeping step — otherwise the card can never leave "verified".
const leadOwned = await call('desk_task_create', {
  title: 'Collect the daily brief',
  acceptance: 'the brief has five sections and every item carries a source and a date',
  lane: 'pm',
  assignee: 'lead',
}, 'sess-lead')
await call('desk_task_update', { taskId: leadOwned.task.id, action: 'claim', confirm: true }, 'sess-lead')
await call('desk_task_update', { taskId: leadOwned.task.id, action: 'complete', note: 'five sections, fifteen sourced items' }, 'sess-lead')

await assert.rejects(
  () => call('desk_task_update', { taskId: leadOwned.task.id, action: 'accept' }, 'sess-lead'),
  /the Tester has not verified this task yet/,
  'the author still cannot accept before the tester has signed off',
)

const leadVerified = await call('desk_task_update', { taskId: leadOwned.task.id, action: 'verify', note: 'counts match' }, 'sess-tester')
assert.equal(leadVerified.task.status, 'verified')

// Same call, same identity, opposite outcome: only independent verification
// changed. That pair is what proves the gate reads review history rather than
// waving the author through.
const leadAccepted = await call('desk_task_update', { taskId: leadOwned.task.id, action: 'accept', note: 'accepted' }, 'sess-lead')
assert.equal(leadAccepted.task.status, 'done', 'the author-manager closes it once the tester verified it')

// the dependent task becomes dispatchable once its dependency is accepted
tick = await call('desk_tick', {}, 'sess-lead')
assert.equal(tick.queued, 1)
assert.equal(live.get('sess-tester').inbox.at(-1).content[0].text.includes('Review the login page'), true,
  'the tester lane picks up the verification task')

// --- 6b. A message can be filed with the task it is about -----------------
const threaded = await call('desk_send', { to: 'Dana', message: 'Please add the empty-password case.', taskId }, 'sess-lead')
assert.equal(threaded.task, taskId)
const withThread = await taskById(taskId)
assert.equal(withThread.thread.length, 1)
assert.match(withThread.thread[0].text, /empty-password/)
await assert.rejects(
  () => call('desk_send', { to: 'Dana', message: 'x', taskId: 'task-nope' }, 'sess-lead'),
  /unknown task/,
)

// --- 7. The tester reopens with evidence, and so does the Lead --------------------
const reopened = await call('desk_task_update', { taskId, action: 'reopen', note: 'empty password accepted' }, 'sess-tester')
assert.equal(reopened.task.status, 'open')

await assert.rejects(
  () => call('desk_task_update', { taskId, action: 'reopen', note: 'no' }, 'sess-dev'),
  /only the Tester, the Lead, the PM, or the team creator/,
)

// A second cycle, this time rejected at the final gate: the claim survives,
// because the work exists and only the last mile does not.
const reclaim = await call('desk_task_update', { taskId, action: 'claim' }, 'sess-dev')
assert.equal(reclaim.task.status, 'claimed')
await call('desk_task_update', { taskId, action: 'complete', note: 'fixed' }, 'sess-dev')
await call('desk_task_update', { taskId, action: 'verify', note: 're-ran the check' }, 'sess-tester')
const rejected = await call('desk_task_update', { taskId, action: 'reopen', note: 'copy is wrong' }, 'sess-lead')
assert.equal(rejected.task.status, 'claimed', 'a failure at the final gate returns to its owner, still claimed')
await call('desk_task_update', { taskId, action: 'complete', note: 'copy fixed' }, 'sess-dev')
await call('desk_task_update', { taskId, action: 'verify', note: 'copy reads right' }, 'sess-tester')
const finalAccept = await call('desk_task_update', { taskId, action: 'accept' }, 'sess-lead')
assert.equal(finalAccept.task.status, 'done')

// --- 7b. A PM who owns the task hears its submission once -----------------
// The PM lane is also a lead seat, so an owning PM matches both the "assignee"
// and the "lead seats" fan-out of a submission notice. It must still arrive once.
const pmTask = await call('desk_task_create', { title: 'Write the release note', lane: 'pm' }, 'sess-lead')
await call('desk_task_update', { taskId: pmTask.task.id, action: 'claim', expectedRevision: 1, confirm: true }, 'sess-pm')
await call('desk_task_update', { taskId: pmTask.task.id, action: 'complete', note: 'release note draft attached' }, 'sess-pm')
const beforePm = live.get('sess-pm').inbox.length
await call('desk_task_update', { taskId: pmTask.task.id, action: 'verify', note: 'read it against the changelog' }, 'sess-tester')
const pmNotices = live.get('sess-pm').inbox.slice(beforePm).filter((item) => item.content[0].text.includes('passed verification'))
assert.equal(pmNotices.length, 1, 'an owning PM is both the assignee and a lead seat: one notice, not two')

// --- 8. Decision request travels between Sessions -------------------------
const asked = await call('desk_ask', { to: 'Dana', question: 'Password reset in scope?' }, 'sess-lead')
assert.equal(asked.delivered, true)
assert.match(live.get('sess-dev').inbox.at(-1).content[0].text, /needs a decision/)

// only the addressed member may answer
await assert.rejects(() => call('desk_answer', { askId: asked.ask, answer: 'x' }, 'sess-tester'), /another member/)
const answered = await call('desk_answer', { askId: asked.ask, answer: 'Out of scope.' }, 'sess-dev')
assert.equal(answered.answered, true)
assert.match(live.get('sess-lead').inbox.at(-1).content[0].text, /Out of scope/)

// --- 9. Offline member: queue then deliver --------------------------------
live.delete('sess-tester')
await call('desk_send', { to: 'Rui', message: 'Please re-run the suite.' }, 'sess-lead')
let roster = await call('desk_roster', {}, 'sess-lead')
assert.equal(roster.outbox, 1)

agent('sess-tester')
tick = await call('desk_tick', {}, 'sess-lead')
assert.equal(tick.delivered, 1, 'the queued message reaches the member when it comes back')
roster = await call('desk_roster', {}, 'sess-lead')
assert.equal(roster.outbox, 0)

// --- 10. A requirement change is amended in place -------------------------
const before = await taskById(reviewTask.task.id)
const amended = await call('desk_task_update', {
  taskId: reviewTask.task.id,
  action: 'amend',
  expectedRevision: before.revision,
  acceptance: 'pnpm test && pnpm e2e',
  note: 'stakeholder added end-to-end coverage',
}, 'sess-pm')
assert.equal(amended.task.acceptance, 'pnpm test && pnpm e2e')
assert.equal(amended.task.revision, before.revision + 1)
assert.match(amended.note, /end-to-end/)

await assert.rejects(
  () => call('desk_task_update', { taskId: reviewTask.task.id, action: 'amend', acceptance: 'weaker check' }, 'sess-dev'),
  /only the Lead, the PM, or the team creator/,
)
await assert.rejects(
  () => call('desk_task_update', { taskId: reviewTask.task.id, action: 'amend', expectedRevision: 1, acceptance: 'x' }, 'sess-pm'),
  /stale revision/,
)
// A refused compare-and-swap has to say how to recover: the caller that read an
// old revision is told to read again and repeat against the current one.
await assert.rejects(
  () => call('desk_task_update', { taskId: reviewTask.task.id, action: 'amend', expectedRevision: 1, acceptance: 'x' }, 'sess-pm'),
  /Read it again with desk_task_list/,
)

// --- 11. State is durable -------------------------------------------------
const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
assert.ok(onDisk.teams[created.team].tasks[taskId])
// Roster changes leave a durable trail: who invited whom, who joined, who left.
const trail = onDisk.teams[created.team].events ?? []
assert.ok(trail.some((event) => event.kind === 'invite'), 'the invitation is on the trail')
assert.ok(trail.some((event) => event.kind === 'join'), 'and so is the join it produced')
assert.ok(trail.every((event) => typeof event.actor === 'string' && event.actor !== ''), 'every entry names who did it')
assert.deepEqual(
  onDisk.teams[created.team].presets,
  { lead: 'team-lead', pm: 'team-pm', dev: 'team-dev', tester: 'team-tester' },
  'the lane map is part of the team, not of the running process',
)
assert.equal(Object.keys(onDisk.asks).length, 1)

// --- 12. A restart resumes staffed members, not hand-joined ones -----------
const probeCreated = await call('desk_task_create', { title: 'Probe the regression suite', assignee: 'Ash' }, 'sess-lead')
const probeTask = probeCreated.task

const resumed = []
const remounted = []
const disposed = []
const registry2 = new Map()
const ctx2 = {
  tools: { register(def) { registry2.set(def.name, def) } },
  agents: {
    get() { return undefined },
    async create() { throw new Error('revival must resume, not create') },
    async resume(options) {
      resumed.push(options.resumeSessionId)
      await options.setup?.({})
      const a = agent(options.resumeSessionId, { id: options.resumeSessionId })
      return {
        agent: a,
        async dispose() {
          disposed.push(options.resumeSessionId)
          live.delete(options.resumeSessionId)
        },
      }
    },
  },
  get(service) {
    if (service === 'approval') {
      return { setPolicy(a, policy) { policies.set(a.session.id, policy) } }
    }
    if (service === 'sessionTitle') {
      return { rename(session, title) { titles.set(session.id, title); return { title, eventSeq: 0 } } }
    }
    if (service !== 'agentPresets') return undefined
    return { async mount(_agentCtx, id) { remounted.push(id); return { id } } }
  },
  effect(fn) { return fn() },
  inject(_deps, callback) { callback(this) },
}
apply(ctx2, { root, intervalMs: 0, claimRetryMs: 0 })
await new Promise((resolve) => setTimeout(resolve, 20))

assert.deepEqual(resumed, [staffedMember.session], 'a joined member waits for its owner; a staffed one comes back')
assert.deepEqual(remounted, ['team-tester'], 'the role preset is re-mounted on resume')
assert.equal(policies.get(staffedMember.session), 'never', 'a resumed member keeps the unattended policy')

const afterRestart = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
const nudges = afterRestart.outbox.filter((item) => item.to === staffedMember.session)
assert.equal(nudges.length, 1, 'a member who still owes work is told the process restarted')
assert.match(nudges[0].text, /restarted/)

// --- 12b. A member whose Agent died comes back on the next pass ------------
ctx2.agents.get = (id) => live.get(id)
live.delete(staffedMember.session)
const beforeRepair = resumed.length
const ticked = await registry2.get('desk_tick').execute({}, { agent: live.get('sess-lead') })
assert.equal(resumed.length, beforeRepair + 1, 'the pass resumes a member whose Agent is gone')
assert.ok(live.get(staffedMember.session), 'the member is live again')
assert.ok(ticked.queued >= 1, 'the same pass hands it the work it owes')
assert.equal(
  titles.get(staffedMember.session),
  'Probe the regression suite · Tester',
  'a work order renames the Session after the card it now holds, role last',
)

// --- 12c. A claim whose turn ended is issued again, not stranded -----------
const ashAgent = live.get(staffedMember.session)
const claimedByAsh = await registry2.get('desk_task_update').execute(
  { taskId: probeTask.id, action: 'claim', expectedRevision: probeTask.revision, confirm: true },
  { agent: ashAgent },
)
assert.equal(claimedByAsh.task.status, 'claimed')
const retried = await registry2.get('desk_tick').execute({}, { agent: live.get('sess-lead') })
assert.ok(retried.queued >= 1, 'an idle owner still holding a claim is issued the work again')
const reissued = ashAgent.inbox.at(-1).content[0].text
assert.match(reissued, /still hold task/, 'the re-issue names the claim it is asking about')
assert.ok(ticked.delivered >= 1, 'the queued restart notice reaches it')

// --- 12d. A seat can be revived on request; reading needs no seat ---------
// A record written before the `staffed` flag existed looks exactly like a
// hand-joined seat, so revival is an explicit act, not a boot-time guess.
const visitor = agent('sess-visitor')
const visible = await registry2.get('desk_roster').execute({ teamId: created.team }, { agent: visitor })
assert.ok(visible.members.some((member) => member.name === 'Ash'), 'a window with no seat may read the board it dispatches into')
assert.throws(
  () => registry2.get('desk_roster').execute({ teamId: 'team-nope' }, { agent: visitor }),
  /unknown team/,
)
// Reading a named board is open; changing one is a seat's right. A window that
// belongs to no team must not staff or repair a seat by naming the team id.
await assert.rejects(
  () => registry2.get('desk_seat_revive').execute({ teamId: created.team, name: 'Ash' }, { agent: visitor }),
  /has no seat in/,
  'a seatless window cannot revive a seat it would then hold',
)
const revived = await registry2.get('desk_seat_revive').execute({ teamId: created.team, name: 'Ash' }, { agent: live.get('sess-lead') })
assert.equal(revived.online, true)
assert.equal(revived.repaired, false, 'a seat that is already up is only marked staffed, never duplicated')
await assert.rejects(
  () => registry2.get('desk_seat_revive').execute({ teamId: created.team, name: 'Nobody' }, { agent: live.get('sess-lead') }),
  /no seat named/,
)

// --- 13. The Lead dismisses a staffed member ------------------------------
const call2 = async (name, args, sessionId) => {
  const tool = registry2.get(name)
  assert.ok(tool, `missing tool ${name} on the reloaded plugin`)
  return await tool.execute(args, { agent: live.get(sessionId) })
}

await assert.rejects(
  () => call2('desk_dismiss', { to: 'Ash' }, 'sess-dev'),
  /only the Lead, the PM, or the team creator can dismiss/,
)
const dismissed = await call2('desk_dismiss', { to: 'Ash' }, 'sess-lead')
assert.equal(dismissed.origin, 'staffed')
assert.equal(dismissed.stopped, true, 'a staffed Session is stopped on dismissal')
assert.deepEqual(disposed, [staffedMember.session])
assert.equal(dismissed.released.length, 1, 'the unfinished task returns to the board')
assert.equal(live.get(staffedMember.session), undefined)

const final = await call2('desk_roster', {}, 'sess-lead')
assert.equal(final.members.length, 4, 'lead, pm, dev, and the remaining tester seat')
assert.equal(final.members.some((member) => member.name === 'Ash'), false)
assert.equal(final.tasks.find((task) => task.title === 'Probe the regression suite').owner, null)

// --- 14. A request that waited for an offline member is delivered as stale --
// The revision is what lets a returning member tell "this is my order" from
// "this was already handled while I was away".
const staleItem = (revision, extra = {}) => ({
  id: 'msg-probe',
  teamId: 't1',
  to: 'sess-qa',
  text: `[team-desk:v1] ${JSON.stringify({ team: 't1', kind: 'notice', to: 'qa', task: 'task-1', revision, ...extra })}\nTask task-1 is ready for verification`,
  createdAt: new Date().toISOString(),
})
const staleState = {
  teams: {
    t1: {
      id: 't1',
      members: { 'sess-qa': { sessionId: 'sess-qa', name: 'qa', role: 'tester' } },
      tasks: { 'task-1': { id: 'task-1', status: 'review', revision: 4 } },
    },
  },
}
assert.equal(staleReason(staleState, staleItem(4)), null, 'a request at the current revision is delivered as written')
assert.match(staleReason(staleState, staleItem(3)), /revision 4/)
assert.match(staleReason(staleState, staleItem(9)), /revision 4/)
staleState.teams.t1.tasks['task-1'].status = 'done'
assert.match(staleReason(staleState, staleItem(9)), /already done/)
assert.equal(
  staleReason(staleState, staleItem(9, { informational: true })),
  null,
  'a closure notice is information, not an order, so it is delivered even after the task is done',
)

// A stale copy is only written for a reader who never saw the original order.
// A live local Agent reads the board itself, so rewriting stale notices into
// "Do not act" followups would wake a reply turn per notice — a feedback loop.
const readerCtx = { agents: { get: (id) => (id === 'sess-present' ? { id } : undefined) } }
assert.equal(staleHasLiveReader(staleState, readerCtx, 'sess-present'), true, 'a live local Agent has the board, so drop the stale copy')
assert.equal(staleHasLiveReader(staleState, readerCtx, 'sess-away'), false, 'an offline Member still needs the stale rewrite on return')
assert.equal(staleHasLiveReader(staleState, readerCtx, 'console'), false, 'the console feed records the stale notice for a person')
const remoteState = JSON.parse(JSON.stringify(staleState))
remoteState.teams.t1.members['sess-remote'] = { sessionId: 'sess-remote', name: 'remote', role: 'dev', remote: true }
assert.equal(staleHasLiveReader(remoteState, { agents: { get: () => ({}) } }, 'sess-remote'), false, 'a remote Member is offline here, so keep the stale rewrite for its durable inbox')

// --- 15. One card, one pending notice per recipient -----------------------
// A member that is away while its card moves is not owed a stack of
// snapshots: each supersedes the one before it, so only the newest is kept.
const coalesceTask = await call2('desk_task_create', { title: 'Ship the pricing page', lane: 'dev' }, 'sess-lead')
const coalesceId = coalesceTask.task.id
const outboxBefore = (await call2('desk_roster', {}, 'sess-dev')).outbox
live.delete('sess-lead')
await call2('desk_task_update', { taskId: coalesceId, action: 'claim', expectedRevision: coalesceTask.task.revision, confirm: true }, 'sess-dev')
await call2('desk_task_update', { taskId: coalesceId, action: 'complete', note: 'page is up' }, 'sess-dev')
const outboxSubmitted = (await call2('desk_roster', {}, 'sess-dev')).outbox
assert.equal(outboxSubmitted, outboxBefore + 1, 'the submission leaves one notice waiting for the away Lead')
await call2('desk_task_update', { taskId: coalesceId, action: 'verify', note: 'checked against the spec' }, 'sess-tester')
const outboxVerified = (await call2('desk_roster', {}, 'sess-dev')).outbox
assert.equal(outboxVerified, outboxSubmitted, 'the verdict replaces the submission notice instead of stacking a second one')
agent('sess-lead')
const afterReturn = await call2('desk_tick', {}, 'sess-dev')
assert.ok(afterReturn.delivered >= 1, 'the surviving notice reaches the Lead when it comes back')
const carried = live.get('sess-lead').inbox.at(-1).content[0].text
assert.match(carried, /passed verification/, 'the surviving notice is the newest one, not the one it superseded')
assert.match(carried, new RegExp(`Task ${coalesceId} passed verification`))

// --- 16. A message about a card records the revision it was written at -----
// Without the revision, a nudge written at rev 3 still wakes a seat that closed
// the card at rev 5, and the answer becomes the next stale turn.
const msgTask = await call2('desk_task_create', { title: 'Audit the pricing copy', lane: 'dev' }, 'sess-lead')
const msgId = msgTask.task.id
live.delete('sess-dev')
const sent = await call2('desk_send', { to: 'Dana', taskId: msgId, message: 'Please start with the headline.' }, 'sess-lead')
assert.equal(sent.delivered, false, 'a message to a closed Session waits instead of being lost')
// A question is a request for a decision, so "delivered" has to mean THIS
// question reached somebody. It used to report the whole flush: with the
// recipient offline, another member's message leaving the outbox made the ask
// look answered-for, and the asker went on assuming a decision it never got.
const askedOffline = await call2('desk_ask', { to: 'Dana', question: 'Is the headline change in scope?' }, 'sess-lead')
assert.equal(askedOffline.delivered, false, 'a question to a closed Session reports itself waiting, not delivered')
assert.equal(askedOffline.to, 'Dana')
assert.equal(typeof askedOffline.ask, 'string', 'the question is still filed, so it can be answered later')
assert.match(sent.hint, /open that Session|re-staff/, 'the sender is told what to do about a closed joined seat')
const saved = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
const waiting = saved.outbox.find((item) => item.to === 'sess-dev' && item.text.includes('start with the headline'))
assert.ok(waiting, 'the message is in the outbox')
const waitingMeta = JSON.parse(waiting.text.slice('[team-desk:v1] '.length).split('\n')[0])
assert.equal(waitingMeta.revision, msgTask.task.revision, 'the message carries the revision it was written against')
await call2('desk_task_update', { taskId: msgId, action: 'amend', title: 'Audit the pricing copy, second pass' }, 'sess-lead')
agent('sess-dev')
await call2('desk_tick', {}, 'sess-lead')
const devTexts = live.get('sess-dev').inbox.map((message) => message.content[0].text)
assert.equal(devTexts.some((text) => text.includes('Please start with the headline')), false,
  'a nudge the board moved past is dropped, not handed to the seat as new work')

// --- 17. Closing a card ends its conversation -----------------------------
// Every seat that spoke on the thread hears the terminal state once, so a late
// report knows the card is over instead of sending the same snapshot again.
const closeTask = await call2('desk_task_create', { title: 'Rewrite the pricing table', lane: 'dev' }, 'sess-lead')
const closeId = closeTask.task.id
await call2('desk_task_update', { taskId: closeId, action: 'claim', expectedRevision: closeTask.task.revision, confirm: true }, 'sess-dev')
await call2('desk_task_update', { taskId: closeId, action: 'complete', note: 'table rewritten' }, 'sess-dev')
await call2('desk_send', { to: 'Mia', taskId: closeId, message: 'Reviewed the numbers twice.' }, 'sess-tester')
await call2('desk_task_update', { taskId: closeId, action: 'verify', note: 'diffed against copy.md' }, 'sess-tester')
await call2('desk_task_update', { taskId: closeId, action: 'accept', note: 'ship it' }, 'sess-lead')
const testerTexts = live.get('sess-tester').inbox.map((message) => message.content[0].text)
assert.ok(testerTexts.some((text) => text.includes('Closed:') && text.includes(closeId)),
  'the seat that spoke on the card hears it is closed, once')

// --- 17. A card carries its own plan: deadline, priority, effort ----------
// These used to live in a message somebody might send. On the card they can be
// sorted, counted and reported late.
const planTask = await call('desk_task_create', {
  title: 'Rotate the signing key',
  acceptance: 'the old key no longer verifies',
  lane: 'dev',
  priority: 'urgent',
  dueAt: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
  estimateMinutes: 90,
}, 'sess-lead')
const planned = await taskById(planTask.task.id)
assert.equal(planned.priority, 'urgent', 'the priority is stored on the card')
assert.equal(planned.estimateMinutes, 90, 'so is the estimate')
assert.equal(planned.overdue, true, 'a deadline in the past reads as overdue')
assert.equal(planned.workedMinutes, 0, 'and the logged effort starts at zero')

// A bad value is refused instead of stored as a number that sorts nowhere.
await assert.rejects(
  () => call('desk_task_create', { title: 'Bad priority', lane: 'dev', priority: 'sometime' }, 'sess-lead'),
  /unknown priority/,
)
await assert.rejects(
  () => call('desk_task_create', { title: 'Bad date', lane: 'dev', dueAt: 'next tuesday' }, 'sess-lead'),
  /dueAt is not a date/,
)

// Effort is a running total with its own line in the discussion.
await call('desk_task_update', { taskId: planTask.task.id, action: 'claim', confirm: true }, 'sess-dev')
const logged = await call('desk_task_update', { taskId: planTask.task.id, action: 'log', minutes: 45, note: 'wrote the rotation script' }, 'sess-dev')
assert.equal(logged.task.workedMinutes, 45, 'effort accumulates on the card')
const loggedAgain = await call('desk_task_update', { taskId: planTask.task.id, action: 'log', minutes: 30 }, 'sess-dev')
assert.equal(loggedAgain.task.workedMinutes, 75)
const loggedCard = await taskById(planTask.task.id)
assert.ok(loggedCard.thread.some((line) => /Logged \+45 min/.test(line.text)), 'the log entry is part of the card history')

// --- 18. Withdrawing sets work aside without deleting it -------------------
const liveCount = async () => (await call('desk_roster', {}, 'sess-lead')).tasks
  .filter((task) => task.withdrawn === null || task.withdrawn === undefined).length
const beforeWithdraw = await liveCount()
const digestBefore = await call('desk_workbench', {}, 'sess-lead')
const withdrawn = await call('desk_task_update', { taskId: planTask.task.id, action: 'withdraw', note: 'waiting on the vendor' }, 'sess-lead')
assert.equal(withdrawn.task.withdrawn.reason, 'waiting on the vendor', 'the reason is kept with the card')
const afterWithdraw = await call('desk_roster', {}, 'sess-lead')
assert.equal(
  afterWithdraw.tasks.filter((task) => task.withdrawn === null || task.withdrawn === undefined).length,
  beforeWithdraw - 1,
  'a withdrawn card stops counting towards progress',
)
assert.equal(afterWithdraw.tasks.some((task) => task.id === planTask.task.id), true, 'but it is still on the board')
const digestAfter = await call('desk_workbench', {}, 'sess-lead')
// Dispatch skips it too: `readyToDispatch` refuses a withdrawn card, so a tick
// can never offer it. That is asserted through the digest rather than a tick
// here, because a tick at this point would also try to repair a staffed seat
// whose Session this test already closed.
assert.equal(
  digestAfter.counts.claimed,
  digestBefore.counts.claimed - 1,
  'the live rollup drops the withdrawn card (it was claimed)',
)
assert.equal(digestAfter.counts.tasks, digestBefore.counts.tasks, 'while the card itself is still on the board')
await assert.rejects(
  () => call('desk_task_update', { taskId: planTask.task.id, action: 'withdraw' }, 'sess-lead'),
  /already withdrawn/,
)
const restored = await call('desk_task_update', { taskId: planTask.task.id, action: 'restore' }, 'sess-lead')
assert.equal(restored.task.withdrawn, null, 'restoring clears the flag')
const afterRestore = await call('desk_roster', {}, 'sess-lead')
assert.equal(await liveCount(), beforeWithdraw, 'and the card counts again')

// --- 19. The board knows what a blocked card is holding up -----------------
const blockedBy = await call('desk_task_create', {
  title: 'Ship the rotation',
  acceptance: 'the deploy runs with the new key',
  lane: 'dev',
  dependsOn: [planTask.task.id],
}, 'sess-lead')
const upstream = await taskById(planTask.task.id)
const downstream = await taskById(blockedBy.task.id)
assert.ok(upstream.blocks.includes(blockedBy.task.id), 'the blocker lists the card it is holding up')
assert.ok(downstream.blockedBy.includes(planTask.task.id), 'and the blocked card names its blocker')
assert.equal(typeof downstream.blockedSince, 'string', 'the board can say how long it has been stuck')

// --- 20. Supporting material travels with the card ------------------------
// A signed contract or a log bundle is not Markdown, so the board references it
// instead of storing it — but the reference is part of the card, not a message
// somebody has to remember.
const attachTask = await call('desk_task_create', {
  title: 'Sign the vendor contract',
  acceptance: 'the signed pdf is in the shared folder',
  lane: 'pm',
}, 'sess-lead')
await call('desk_task_update', { taskId: attachTask.task.id, action: 'claim', confirm: true }, 'sess-pm')
const attached = await call('desk_task_update', {
  taskId: attachTask.task.id,
  action: 'attach',
  label: 'signed contract',
  url: 'https://files.example.com/contract.pdf',
}, 'sess-pm')
assert.equal(attached.task.attachments.length, 1, 'the link lands on the card')
assert.equal(attached.task.attachments[0].label, 'signed contract')
assert.equal(attached.task.attachments[0].by, 'Mia', 'and remembers who handed it over')
assert.ok((await taskById(attachTask.task.id)).thread.some((line) => /Attachment: signed contract/.test(line.text)),
  'the hand-over is in the card history')
await assert.rejects(
  () => call('desk_task_update', { taskId: attachTask.task.id, action: 'attach', label: 'x', url: 'javascript:alert(1)' }, 'sess-pm'),
  /http\(s\)/,
  'a javascript: link is refused at the door',
)
const detached = await call('desk_task_update', {
  taskId: attachTask.task.id,
  action: 'detach',
  attachmentId: attached.task.attachments[0].id,
}, 'sess-pm')
assert.equal(detached.task.attachments.length, 0, 'and can be taken back off')

// --- 21. A saved brief shape is reused, not retyped ----------------------
const templateSaved = await call('desk_template_save', {
  name: 'Integrate an endpoint',
  lane: 'dev',
  detail: 'Integrate against the existing contract',
  acceptance: 'curl returns 200',
  scope: ['src/api'],
  priority: 'high',
  estimateMinutes: 60,
}, 'sess-lead')
assert.equal(templateSaved.updated, false, 'a new template is a new template')
const fromTemplate = await call('desk_task_create', { title: 'Integrate the refund endpoint', template: 'Integrate an endpoint' }, 'sess-lead')
const templated = await taskById(fromTemplate.task.id)
assert.equal(templated.acceptance, 'curl returns 200', 'the acceptance wording comes from the template')
assert.equal(templated.priority, 'high', 'so does the priority')
assert.equal(templated.estimateMinutes, 60, 'and the estimate')
assert.deepEqual(templated.scope, ['src/api'], 'and the write scope')
const overridden = await call('desk_task_create', { title: 'Integrate the invoice endpoint', template: 'Integrate an endpoint', priority: 'low' }, 'sess-lead')
assert.equal((await taskById(overridden.task.id)).priority, 'low', 'an explicit argument still wins over the template')
await assert.rejects(
  () => call('desk_task_create', { title: 'x', template: 'nope' }, 'sess-lead'),
  /unknown template/,
)
const resaved = await call('desk_template_save', { name: 'Integrate an endpoint', estimateMinutes: 90 }, 'sess-lead')
assert.equal(resaved.updated, true, 'saving the same name updates it instead of duplicating')

// --- 22. Subtasks roll up, and a parent cannot close over them -----------
const parentCard = await call('desk_task_create', {
  title: 'Ship the billing page',
  acceptance: 'the page loads',
  lane: 'dev',
}, 'sess-lead')
const childA = await call('desk_task_create', {
  title: 'Wire the form',
  acceptance: 'the form submits',
  lane: 'dev',
  parent: parentCard.task.id,
}, 'sess-lead')
await call('desk_task_create', {
  title: 'Add the totals',
  acceptance: 'the totals match',
  lane: 'dev',
  parent: parentCard.task.id,
}, 'sess-lead')
assert.deepEqual((await taskById(parentCard.task.id)).subtasks, { total: 2, done: 0 }, 'the parent counts its children')
const childView = await taskById(childA.task.id)
assert.equal(childView.parentId, parentCard.task.id, 'a child names its parent')
assert.equal(childView.parentTitle, 'Ship the billing page', 'and shows its title')
await assert.rejects(
  () => call('desk_task_create', { title: 'orphan', acceptance: 'x', parent: 'task-nope' }, 'sess-lead'),
  /unknown parent task/,
)
await call('desk_task_update', { taskId: parentCard.task.id, action: 'claim', confirm: true }, 'sess-dev')
await call('desk_task_update', { taskId: parentCard.task.id, action: 'complete', note: 'page shipped' }, 'sess-dev')
await call('desk_task_update', { taskId: parentCard.task.id, action: 'verify', note: 'it loads' }, 'sess-tester')
await assert.rejects(
  () => call('desk_task_update', { taskId: parentCard.task.id, action: 'accept' }, 'sess-lead'),
  /open subtask/,
  'a parent cannot be accepted while a subtask is still open',
)

// --- 23. A blocker cannot be withdrawn out from under its dependents -----
// `depsDone` only accepts a done dependency, so a withdrawn one would block its
// dependents for ever with no explanation on the board.
const blockerCard = await call('desk_task_create', { title: 'Freeze the API shape', acceptance: 'the schema file is committed', lane: 'dev' }, 'sess-lead')
const dependent = await call('desk_task_create', {
  title: 'Build the client against it',
  acceptance: 'the client compiles',
  lane: 'dev',
  dependsOn: [blockerCard.task.id],
}, 'sess-lead')
await assert.rejects(
  () => call('desk_task_update', { taskId: blockerCard.task.id, action: 'withdraw' }, 'sess-lead'),
  new RegExp(`card\\(s\\) wait on it \\(${dependent.task.id}\\)`),
  'withdrawing a blocker names the cards it would strand',
)
assert.equal((await taskById(blockerCard.task.id)).withdrawn, null, 'and leaves it on the board')

// --- 24. Setting aside submitted work drops its verdict -------------------
const verdictCard = await call('desk_task_create', { title: 'Poll the metrics', acceptance: 'the poll runs hourly', lane: 'dev' }, 'sess-lead')
await call('desk_task_update', { taskId: verdictCard.task.id, action: 'claim', confirm: true }, 'sess-dev')
await call('desk_task_update', { taskId: verdictCard.task.id, action: 'complete', note: 'poller deployed' }, 'sess-dev')
await call('desk_task_update', { taskId: verdictCard.task.id, action: 'verify', note: 'ran twice' }, 'sess-tester')
const beforeWithdraw2 = await taskById(verdictCard.task.id)
assert.equal(beforeWithdraw2.status, 'verified')
const withdrawn2 = await call('desk_task_update', { taskId: verdictCard.task.id, action: 'withdraw', note: 'vendor dropped it' }, 'sess-lead')
assert.equal(withdrawn2.task.status, 'claimed', 'a verified card goes back to its owner, not to the Lead')
const afterWithdraw2 = await taskById(verdictCard.task.id)
assert.equal(afterWithdraw2.verifyNote, '', 'the verdict is cleared on the card')
assert.equal(afterWithdraw2.status, 'claimed')
await call('desk_task_update', { taskId: verdictCard.task.id, action: 'restore' }, 'sess-lead')
await assert.rejects(
  () => call('desk_task_update', { taskId: verdictCard.task.id, action: 'accept' }, 'sess-lead'),
  /cannot accept a task in state|QA has not verified/,
  'a restored card cannot be accepted on the old verdict',
)

// --- 25. Deleting is not a way to erase a delivery -----------------------
const doneCard = await call('desk_task_create', { title: 'Publish the changelog', acceptance: 'the file is in the project', lane: 'pm' }, 'sess-lead')
await call('desk_task_update', { taskId: doneCard.task.id, action: 'claim', confirm: true }, 'sess-pm')
await call('desk_task_update', { taskId: doneCard.task.id, action: 'complete', note: 'written' }, 'sess-pm')
await call('desk_task_update', { taskId: doneCard.task.id, action: 'verify', note: 'read it' }, 'sess-tester')
await call('desk_task_update', { taskId: doneCard.task.id, action: 'accept' }, 'sess-lead')
await assert.rejects(
  () => call('desk_task_update', { taskId: doneCard.task.id, action: 'delete' }, 'sess-lead'),
  /its delivery artifact is evidence/,
  'a done card is not deletable: its artifact would point at nothing',
)

// --- 26. Deleting a parent leaves its subtasks standing -------------------
const doomedParent = await call('desk_task_create', { title: 'Rewrite the billing copy', acceptance: 'the pages read right', lane: 'pm' }, 'sess-lead')
const orphan = await call('desk_task_create', { title: 'Rewrite the pricing page', acceptance: 'pricing reads right', lane: 'pm', parent: doomedParent.task.id }, 'sess-lead')
await call('desk_task_update', { taskId: doomedParent.task.id, action: 'delete' }, 'sess-lead')
const orphanAfter = await taskById(orphan.task.id)
assert.equal(orphanAfter.parentId, null, 'the subtask becomes a card of its own')
assert.ok(orphanAfter.thread.some((line) => /Parent card .* deleted/.test(line.text)), 'and the card records why')

// --- 27. A template cannot swallow a typo in the lane --------------------
await assert.rejects(
  () => call('desk_template_save', { name: 'Wrong lane', lane: 'ops', acceptance: 'x' }, 'sess-lead'),
  /unknown lane/,
  'an unknown lane is a typo, not a null',
)

// --- 28. Bulk filing carries the plan, and the digest reports it ---------
const bulk = await call('desk_dispatch', {
  tasks: [
    {
      key: 'one',
      title: 'Rotate the CDN certificate',
      acceptance: 'the new cert is served',
      lane: 'dev',
      priority: 'urgent',
      dueAt: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
      estimateMinutes: 30,
    },
    { key: 'two', title: 'Update the runbook', acceptance: 'the runbook names the new cert', lane: 'dev', dependsOn: ['one'] },
  ],
}, 'sess-lead')
assert.equal(bulk.created.length, 2, 'the batch is filed in one call')
const bulkFirst = await taskById(bulk.created[0].id)
assert.equal(bulkFirst.priority, 'urgent', 'a bulk card keeps its priority')
assert.equal(bulkFirst.overdue, true, 'and its deadline is real')
assert.equal(bulkFirst.estimateMinutes, 30)
const bulkSecond = await taskById(bulk.created[1].id)
assert.ok(bulkSecond.blockedBy.includes(bulk.created[0].id), 'and the order it was filed with')

// The engine forwards whole items, so what used to block a bulk plan was the
// tool schema itself (`additionalProperties: false`). Assert the declared
// surface, since a harness call bypasses argument validation.
for (const toolName of ['desk_dispatch', 'desk_plan']) {
  const tool = registry.get(toolName)
  const itemSchema = toolName === 'desk_dispatch'
    ? tool.parameters.properties.tasks.items
    : tool.parameters.properties.tasks.items
  for (const field of ['priority', 'dueAt', 'estimateMinutes', 'template', 'parent']) {
    assert.ok(itemSchema.properties[field] !== undefined, `${toolName} accepts ${field} on a task item`)
  }
}

const digestNow = await call('desk_workbench', {}, 'sess-lead')
const digested = digestNow.teams.flatMap((entry) => entry.tasks).find((task) => task.id === bulk.created[0].id)
assert.equal(digested.priority, 'urgent', 'the digest reports the priority')
assert.equal(digested.overdue, true, 'and that it is late')
assert.equal(digested.blocks, 1, 'and that it is holding a card up')
const digestChild = digestNow.teams.flatMap((entry) => entry.tasks).find((task) => task.id === orphan.task.id)
assert.equal(digestChild.parent, undefined, 'a detached card has no parent in the digest')

console.log('PASS  27 tools, lead/pm/dev/tester seats, lane routing by preset, intake gate (counter/decline/confirm), claim→complete→verify→accept chain, the tester gate, final-gate reopen, task threads, preset-composed staffing, task-named member Sessions, restart revival, claim re-issue, seat revival, dismissal, dispatch gating, cross-session ask, stale delivery, notice coalescing, message revision guard, closed-card notice, durable state')
console.log('state file:', path.join(root, 'state.json'))
