/**
 * The panel's write face: everything a person can do on the board without
 * opening a Session, driven through the same `boardAct` the browser calls.
 *
 * The point of this test is that the console is a real identity: it creates a
 * team, staffs a member, hands out work, receives a report, answers a decision
 * and dismisses the member — with no Session of its own anywhere.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { boardAct, boardSource } from '../bridge.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-act-'))
const live = new Map()
const mounted = []
const policies = new Map()
const handles = new Map()
const tools = new Map()

function agent(id) {
  return {
    session: { id, header: { id } },
    status: 'idle',
    inbox: [],
    followup(message) {
      if (this.inbox.some((seen) => seen.id === message.id)) throw new Error(`message "${message.id}" is already pending`)
      if (message.role !== 'user') throw new Error('followup message must have role "user"')
      this.inbox.push(message)
    },
  }
}

const ctx = {
  tools: { register(def) { tools.set(def.name, def) } },
  agents: {
    get: (id) => live.get(id),
    async create(options) {
      const a = agent(options.sessionId)
      live.set(options.sessionId, a)
      await options.setup?.({}, a)
      handles.set(options.sessionId, { agent: a, async dispose() { live.delete(options.sessionId) } })
      return handles.get(options.sessionId)
    },
    async resume() { throw new Error('nothing to resume') },
  },
  get(service) {
    if (service === 'approval') return { setPolicy(a, policy) { policies.set(a.session.id, policy) } }
    if (service !== 'agentPresets') return undefined
    return { async mount(_agentCtx, id) { mounted.push(id); return { id } } }
  },
  effect(fn) { return fn() },
  inject() {},
}

apply(ctx, { root, intervalMs: 0, memberApproval: 'never' })

const act = boardAct()
assert.equal(typeof act, 'function', 'the panel mutation face is installed next to the read face')
const read = boardSource()
assert.equal(typeof read, 'function')

// --- 1. A person creates a team without a Session -------------------------
const created = await act({ op: 'createTeam', goal: 'Ship the signup page with tests', name: 'Signup', owner: 'Avery' })
assert.match(created.team, /^team-/)
assert.equal(created.name, 'Signup')
assert.equal(created.view.owner, 'Avery')
assert.equal(created.view.members.length, 0, 'the owner looks at the board; they are not a Session')

// --- 2. Invitation issued from the page is copy-paste complete ------------
const invite = await act({ op: 'invite', teamId: created.team, role: 'dev', memberName: 'Dana', note: 'Own src/signup' })
assert.equal(invite.code.length, 6)
assert.equal(invite.role, 'dev')
assert.match(invite.block, /^Team: Signup$/m)
assert.match(invite.block, /^Hub: http:\/\//m, 'the block names the hub URL the other DSH must type')
assert.match(invite.block, new RegExp(`^Code: ${invite.code}$`, 'm'))
assert.match(invite.block, /^Join as: Dana \(dev\)$/m)

const withInvite = await read()
assert.equal(withInvite.teams[0].pendingInvites, 1, 'a pending invitation is visible until it is used')
assert.equal(withInvite.teams[0].invites[0].memberName, 'Dana')

// --- 3. A member is started from the page, preset composed ----------------
const staffed = await act({ op: 'staff', teamId: created.team, role: 'tester', memberName: 'Ash', note: 'Own the e2e suite' })
assert.match(staffed.session, /^session-/)
assert.equal(staffed.preset, 'team-tester')
assert.deepEqual(mounted, ['team-tester'])
assert.equal(policies.get(staffed.session), 'never', 'a member started from the page does not wait for an approval')
const ash = live.get(staffed.session)
assert.match(ash.inbox[0].content[0].text, /\[team-desk:v1\]/, 'the kickoff carries the parseable header')
assert.match(ash.inbox[0].content[0].text, /Own the e2e suite/)

// names stay unique, and the role must be one of the three
await assert.rejects(() => act({ op: 'staff', teamId: created.team, role: 'tester', memberName: 'Ash' }), /already used/)
await assert.rejects(() => act({ op: 'invite', teamId: created.team, role: 'ops', memberName: 'Kim' }), /unknown role/)

// --- 4. Work is handed out from the page and dispatched now ---------------
const task = await act({
  op: 'taskCreate',
  teamId: created.team,
  title: 'Build the signup form',
  acceptance: 'pnpm test signup exits 0',
  assignee: 'Ash',
  scope: ['src/signup'],
})
const taskId = task.task.id
assert.equal(task.task.owner, 'Ash')
assert.equal(task.task.status, 'open')

const tick = await act({ op: 'dispatch', teamId: created.team })
assert.equal(tick.queued, 1, 'the page can run the dispatch pass itself')
assert.match(ash.inbox.at(-1).content[0].text, /Task .* is offered to you/)

// the console assigns work, it does not claim it
await assert.rejects(
  () => act({ op: 'taskUpdate', taskId, action: 'claim' }),
  /the console assigns work/,
)

// --- 5. The page can act as the manager on a member's behalf --------------
ash.status = 'working'
const rosterMidTurn = await read()
assert.equal(
  rosterMidTurn.teams[0].members.find((member) => member.name === 'Ash').status,
  'working',
  'the page sees a member mid-turn, not just "online"',
)
ash.status = 'idle'

// The member claims and submits through its own tools, exactly as its Session would.
const claimed = await tools.get('desk_task_update').execute({ taskId, action: 'claim' }, { agent: ash })
assert.equal(claimed.task.status, 'claimed')
const claimedView = (await read()).teams[0].tasks.find((entry) => entry.id === taskId)
assert.equal(claimedView.owner, 'Ash')
assert.equal(claimedView.lane, 'tester', 'a task with no lane records the lane of the member it was assigned to')
assert.equal(claimedView.revision, claimed.task.revision)
const submitted = await tools.get('desk_task_update').execute({ taskId, action: 'complete', note: 'acceptance met' }, { agent: ash })
assert.equal(submitted.task.status, 'review', 'submitting is not acceptance, even when the manager is the one watching')

// The board rolls the list up, so the page can show progress without guessing.
const afterSubmit = (await read()).teams[0].progress
assert.deepEqual(afterSubmit, { total: 1, open: 0, proposed: 0, claimed: 0, review: 1, verified: 0, done: 0, blocked: 0, unassigned: 0, percent: 0 })

// The tester passes it from the page: this task is the tester's own work, so
// the owner of the board stands in for the second run the chain would need.
const verifiedFromPage = await act({ op: 'taskUpdate', taskId, action: 'verify', note: 'ran the check from the page' })
assert.equal(verifiedFromPage.task.status, 'verified')
const afterVerify = (await read()).teams[0].progress
assert.deepEqual(afterVerify, { total: 1, open: 0, proposed: 0, claimed: 0, review: 0, verified: 1, done: 0, blocked: 0, unassigned: 0, percent: 0 })

const doneFromPage = await act({ op: 'taskUpdate', taskId, action: 'accept', note: 'checked the failing case' })
assert.equal(doneFromPage.task.status, 'done', 'acceptance is its own step on the page')
const afterDone = (await read()).teams[0].progress
assert.deepEqual(afterDone, { total: 1, open: 0, proposed: 0, claimed: 0, review: 0, verified: 0, done: 1, blocked: 0, unassigned: 0, percent: 100 })

// --- 6. A member reports to the owner and the page sees it ----------------
await act({ op: 'taskUpdate', taskId, action: 'reopen', note: 'empty password accepted' })
const report = await act({ op: 'send', teamId: created.team, to: 'Ash', message: 'Re-run the suite, then report back.' })
assert.equal(report.delivered, true)

// Ash answers as a member would: to the owner, by name.
const roster = await read()
const team = roster.teams[0]
assert.equal(team.tasks.find((entry) => entry.id === taskId).status, 'open')

// Reopened work is not progress: the number goes back down, and a task that
// waits on it is both blocked and unassigned until someone takes it.
const reopened = await act({
  op: 'taskCreate',
  teamId: created.team,
  title: 'Ship the regression suite',
  dependsOn: [taskId],
})
assert.equal(reopened.task.status, 'open')
const gated = (await read()).teams[0].progress
assert.equal(gated.percent, 0, 'a reopened task counts as unfinished again')
assert.equal(gated.total, 2)
assert.equal(gated.blocked, 1, 'a dependency that is not done makes the dependant blocked')
assert.equal(gated.unassigned, 1, 'and it is visibly waiting for a person too')

const notice = await act({ op: 'send', teamId: created.team, to: 'owner', message: 'Suite is green again.' })
assert.equal(notice.to, 'Avery', 'the owner is addressable by the name the team was created with')
const withNotice = await read()
assert.ok(
  withNotice.notices.some((entry) => /Suite is green again/.test(entry.text)),
  'a message to the owner lands in the panel notice feed instead of being dropped',
)

// --- 7. A decision travels both ways, with the page on one end ------------
const asked = await act({ op: 'ask', teamId: created.team, to: 'Ash', question: 'Should the form debounce validation?' })
assert.equal(asked.delivered, true)
assert.match(ash.inbox.at(-1).content[0].text, /\[team-desk:v1\].*"kind":"question"/)

// The member asks its own question of the owner; the page answers it.
const askedBack = await tools.get('desk_ask').execute(
  { to: 'owner', question: 'Is 300ms debounce acceptable?' },
  { agent: ash },
)
assert.equal(askedBack.delivered, true)
const openAsk = (await read()).teams[0].asks.find((entry) => entry.id === askedBack.ask)
assert.equal(openAsk.question, 'Is 300ms debounce acceptable?', 'the page can see a member asking for a decision')
assert.equal(openAsk.to, 'Avery')

const answered = await act({ op: 'answer', askId: askedBack.ask, answer: 'Yes, 300ms.' })
assert.equal(answered.answered, true)
assert.equal(answered.askerNotified, true)
assert.match(ash.inbox.at(-1).content[0].text, /300ms/, 'the answer reaches the member as a message')

// --- 8. Dismissal from the page frees the work ----------------------------
const dismissed = await act({ op: 'dismiss', teamId: created.team, to: 'Ash' })
assert.equal(dismissed.stopped, true, 'a member started from the page is stopped from the page')
assert.deepEqual(dismissed.released, [taskId], 'its unfinished task returns to the board')
assert.equal(live.get(staffed.session), undefined)
assert.equal((await read()).teams[0].members.length, 0)

// --- 9. Unknown verbs fail loudly, not silently ---------------------------
await assert.rejects(() => act({ op: 'teleport' }), /unknown board action/)
// The name is required: the panel opens a team from a name alone, and refuses
// to open one without it.
const blank = await act({ op: 'createTeam', name: 'Empty start' })
assert.equal(blank.name, 'Empty start')
const teamsBeforeRefusal = (await read()).teams.length
await assert.rejects(() => act({ op: 'createTeam' }), /a team needs a name/)
await assert.rejects(() => act({ op: 'createTeam', name: '   ', goal: 'a goal is not a name' }), /a team needs a name/)
const teamsAfterRefusal = (await read()).teams
assert.equal(teamsAfterRefusal.length, teamsBeforeRefusal, 'a refused create leaves no half-made team behind')
assert.equal(teamsAfterRefusal.some((entry) => entry.goal === 'a goal is not a name'), false,
  'and does not file the goal under a made-up name')

const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
assert.equal(Object.keys(onDisk.teams).length, 2)
assert.equal(onDisk.notices.length, 3, 'notices are durable, so a reload does not lose the report, the question, or the submission')
assert.ok(onDisk.notices.some((entry) => /Suite is green again/.test(entry.text)))
assert.ok(onDisk.notices.some((entry) => /300ms debounce acceptable/.test(entry.text)))
assert.ok(onDisk.notices.some((entry) => /ready for verification/.test(entry.text)), 'a submission puts a verification request in the owner feed')

console.log('PASS  panel act face: create without a Session, invite block, page-started member, dispatch, manager assign/complete/reopen, owner notices, ask/answer, dismiss, durable notices')
