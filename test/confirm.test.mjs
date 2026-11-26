/**
 * The human intake gate: a brief addressed to a lane is not a licence for the
 * member's agent to start. The board asks the person at the panel in the Inbox,
 * holds the claim until that person answers, and expires a forgotten ask.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { boardAct, boardSource } from '../bridge.js'

function harness(config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-confirm-'))
  const tools = new Map()
  const live = new Map()
  const mounted = []
  const policies = new Map()
  const handles = new Map()
  function agent(id) {
    const a = {
      session: { id, header: { id } },
      status: 'idle',
      inbox: [],
      followup(message) {
        if (message.id === undefined) throw new Error('message without id is already pending')
        if (this.inbox.some((seen) => seen.id === message.id)) throw new Error('duplicate message id')
        if (message.role !== 'user') throw new Error('followup message must have role "user"')
        this.inbox.push(message)
      },
    }
    live.set(id, a)
    return a
  }
  const ctx = {
    tools: { register(def) { tools.set(def.name, def) } },
    agents: {
      get: (id) => live.get(id),
      async create(options) {
        const a = agent(options.sessionId)
        await options.setup?.({}, a)
        handles.set(options.sessionId, { agent: a, async dispose() { live.delete(options.sessionId) } })
        return handles.get(options.sessionId)
      },
      async resume() { throw new Error('nothing to resume') },
    },
    get(service) {
      if (service === 'approval') return { setPolicy(a, policy) { policies.set(a.session.id, policy) } }
      if (service !== 'agentPresets') return undefined
      return { async mount(_ctx, id) { mounted.push(id); return { id } } }
    },
    effect(fn) { return fn() },
    inject() {},
  }
  apply(ctx, { root, intervalMs: 0, memberApproval: 'never', ...config })
  return { root, tools, live, mounted, policies, handles, act: boardAct(), read: boardSource() }
}

// --- 1. approval blocks the claim, answer unlocks it -----------------------
{
  const h = harness()
  const team = await h.act({ op: 'createTeam', name: 'Confirm', owner: 'Avery' })
  const pm = await h.act({ op: 'staff', teamId: team.team, role: 'pm', memberName: 'Dana' })
  const dana = h.live.get(pm.session)

  const made = await h.act({
    op: 'taskCreate', teamId: team.team, title: 'Draft the signup copy', lane: 'pm',
    assignee: 'Dana', scope: ['copy.md'], acceptance: 'copy.md has three sections', needConfirm: true,
  })
  const id = made.task.id
  assert.equal(made.task.needConfirm, true)
  assert.equal(made.task.confirmState, 'none', 'a new card has not asked anyone yet')

  const tick = await h.act({ op: 'dispatch', teamId: team.team })
  assert.equal(tick.queued, 1)
  const snap = await h.read()
  const gate = snap.teams[0].asks.find((ask) => ask.kind === 'intake-confirm')
  assert.ok(gate, 'the gate is a decision in the Inbox')
  assert.equal(gate.to, 'Avery', 'it is addressed to the person at the panel, not to the agent')
  assert.equal(gate.taskId, id)
  assert.match(gate.question, /Draft the signup copy/, 'the person sees the brief they are approving')
  const card = snap.teams[0].tasks.find((task) => task.id === id)
  assert.equal(card.confirmState, 'pending')

  const order = dana.inbox.at(-1).content[0].text
  assert.match(order, /Do NOT claim this brief yet/, 'the member is told to wait')
  await assert.rejects(
    async () => h.tools.get('desk_task_update').execute({ taskId: id, action: 'claim' }, { agent: dana }),
    /waiting for human confirmation/,
    'an unconfirmed claim is refused even though the member is the assignee',
  )

  await h.act({ op: 'answer', askId: gate.id, answer: 'approve' })
  const approved = (await h.read()).teams[0].tasks.find((task) => task.id === id)
  assert.equal(approved.confirmState, 'approved')
  assert.equal(approved.confirmedBy, 'Avery')
  assert.match(dana.inbox.at(-1).content[0].text, /confirmed by a person/, 'the member is woken with the decision')

  const claimed = await h.tools.get('desk_task_update').execute({ taskId: id, action: 'claim' }, { agent: dana })
  assert.equal(claimed.task.status, 'claimed', 'the answer is the unlock, not the claim itself')
  assert.equal(claimed.task.confirmAskId, gate.id, 'the gate stays on the card as its audit trail')
}

// --- 2. a refusal returns the card to triage -------------------------------
{
  const h = harness()
  const team = await h.act({ op: 'createTeam', name: 'Reject', owner: 'Avery' })
  const pm = await h.act({ op: 'staff', teamId: team.team, role: 'pm', memberName: 'Dana' })
  const dana = h.live.get(pm.session)
  const made = await h.act({
    op: 'taskCreate', teamId: team.team, title: 'Add an email field', lane: 'pm',
    assignee: 'Dana', scope: ['form.tsx'], acceptance: 'form has an email input', needConfirm: true,
  })
  const id = made.task.id
  await h.act({ op: 'dispatch', teamId: team.team })
  const gate = (await h.read()).teams[0].asks.find((ask) => ask.kind === 'intake-confirm')
  assert.ok(gate)

  await h.act({ op: 'answer', askId: gate.id, answer: 'reject: out of scope' })
  const returned = (await h.read()).teams[0].tasks.find((task) => task.id === id)
  assert.equal(returned.confirmState, 'rejected')
  assert.equal(returned.status, 'open', 'a refused brief leaves the member\'s hand')
  assert.equal(returned.owner, null)
  assert.match(dana.inbox.at(-1).content[0].text, /was rejected/)
  await assert.rejects(
    async () => h.tools.get('desk_task_update').execute({ taskId: id, action: 'claim' }, { agent: dana }),
    /waiting for human confirmation/,
  )
}

// --- 3. a forgotten gate expires instead of blocking the lane forever -----
{
  const h = harness({ confirmTimeoutMs: 1 })
  const team = await h.act({ op: 'createTeam', name: 'Expire', owner: 'Avery' })
  await h.act({ op: 'staff', teamId: team.team, role: 'pm', memberName: 'Dana' })
  const made = await h.act({
    op: 'taskCreate', teamId: team.team, title: 'Write the changelog', lane: 'pm',
    scope: ['CHANGELOG.md'], acceptance: 'top section lists 1.0', needConfirm: true,
  })
  const id = made.task.id
  await h.act({ op: 'dispatch', teamId: team.team })
  assert.equal((await h.read()).teams[0].tasks.find((task) => task.id === id).confirmState, 'pending')

  await new Promise((resolve) => setTimeout(resolve, 12))
  await h.act({ op: 'dispatch', teamId: team.team })
  const snap = await h.read()
  const expired = snap.teams[0].tasks.find((task) => task.id === id)
  assert.equal(expired.confirmState, 'expired')
  assert.equal(expired.status, 'open')
  assert.equal(expired.owner, null)
  assert.equal(snap.teams[0].asks.filter((ask) => ask.kind === 'intake-confirm').length, 0, 'the stale card is gone from the Inbox')
  assert.match(snap.notices[0].text, /timed out/)
}

// --- 4. a counter withdraws the gate so the amended brief can be re-asked ---
{
  const h = harness()
  const team = await h.act({ op: 'createTeam', name: 'Counter', owner: 'Avery' })
  const pm = await h.act({ op: 'staff', teamId: team.team, role: 'pm', memberName: 'Dana' })
  const dana = h.live.get(pm.session)
  const made = await h.act({
    op: 'taskCreate', teamId: team.team, title: 'Draft the release notes', lane: 'pm',
    assignee: 'Dana', scope: ['notes.md'], acceptance: 'notes cover 1.0', needConfirm: true,
  })
  const id = made.task.id
  await h.act({ op: 'dispatch', teamId: team.team })
  const first = (await h.read()).teams[0].asks.find((ask) => ask.kind === 'intake-confirm')
  assert.ok(first)

  await h.tools.get('desk_task_update').execute({ taskId: id, action: 'counter', note: 'scope is too narrow' }, { agent: dana })
  const afterCounter = (await h.read()).teams[0]
  assert.equal(afterCounter.asks.filter((ask) => ask.kind === 'intake-confirm').length, 0, 'the stale decision leaves the Inbox')
  assert.equal(afterCounter.tasks.find((task) => task.id === id).confirmState, 'none')

  await h.act({ op: 'taskUpdate', taskId: id, action: 'amend', scope: ['notes.md', 'CHANGELOG.md'] })
  await h.act({ op: 'dispatch', teamId: team.team })
  const again = (await h.read()).teams[0].asks.find((ask) => ask.kind === 'intake-confirm')
  assert.ok(again, 'the corrected brief is asked again')
  assert.notEqual(again.id, first.id, 'a fresh decision, not the withdrawn one')
}

console.log('confirm gate: approval, refusal, expiry, counter — all passed')
