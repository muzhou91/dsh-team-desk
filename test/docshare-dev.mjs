/**
 * Author self-check for the project document share (A+B). It prints the values
 * the delivery note quotes, so a reader can re-run it and see the same numbers,
 * and it runs as part of `npm test`. It asserts the contract's boundaries (path
 * shape, revision CAS, quotas, digest, notices, routes), not the document
 * prose.
 *
 * Run: node test/docshare-dev.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { boardSource } from '../bridge.js'
import { createHub, createMemberClient } from '../remote.js'

// A fixed port would collide with a leftover hub from an interrupted run: join
// would then answer "unknown invitation code" from the wrong process.
const PORT = 20000 + Math.floor(Math.random() * 20000)
const BASE = `http://127.0.0.1:${PORT}`
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-docs-'))
const measured = []

function note(label, value) {
  measured.push([label, value])
  console.log(`   ${label}: ${value}`)
}

function makeAgent(sessionId) {
  return { session: { id: sessionId, header: {} }, status: 'idle', inbox: [], followup(message) { this.inbox.push(message) } }
}

function boardContext() {
  const live = new Map()
  const registry = new Map()
  const ctx = {
    tools: { register(def) { registry.set(def.name, def) } },
    agents: { get: (id) => live.get(id) },
    effect(fn) { return fn() },
    inject() {},
  }
  return { ctx, live, registry }
}

async function waitFor(check, label, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const hubSide = boardContext()
hubSide.live.set('sess-lead', makeAgent('sess-lead'))
// claimRetryMs 0 makes a claimed card stale at once, so a second tick re-issues
// it — that is how the digest dedupe is observed without waiting five minutes.
await apply(hubSide.ctx, { root, mode: 'hub', port: PORT, listen: '127.0.0.1', intervalMs: 0, claimRetryMs: 0 })
await waitFor(async () => {
  try {
    return (await fetch(`${BASE}/team-desk/health`)).ok
  } catch {
    return false
  }
}, 'the hub to listen')

const call = (name, args, sessionId = 'sess-lead') => {
  const tool = hubSide.registry.get(name)
  assert.ok(tool, `tool ${name} is registered`)
  return tool.execute(args, { agent: hubSide.live.get(sessionId) })
}

const stateFile = path.join(root, 'state.json')
const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'))
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

const created = await call('desk_create', { goal: 'Share project documents', name: 'Docs team', role: 'lead', memberName: 'lead' })
const teamId = created.team
const pmInvite = await call('desk_invite', { teamId, role: 'pm', memberName: 'pm' })
const pmJoin = await createMemberClient({ hubUrl: BASE }).join(pmInvite.code, 'pm', 'pm')
const pm = createMemberClient({ hubUrl: BASE, token: pmJoin.token })
const devInvite = await call('desk_invite', { teamId, role: 'dev', memberName: 'dev' })
const devJoin = await createMemberClient({ hubUrl: BASE }).join(devInvite.code, 'dev', 'dev')
const dev = createMemberClient({ hubUrl: BASE, token: devJoin.token })

const p1 = (await call('desk_project_create', { teamId, name: 'Brief', goal: 'One brief everyone reads' })).project.id
const p2 = (await call('desk_project_create', { teamId, name: 'Plan', goal: 'A plan that moves' })).project.id
const p3 = (await call('desk_project_create', { teamId, name: 'Empty', goal: 'No documents here' })).project.id

// The dev seat owns a card in p1, so it is a recipient of Docs: notices.
const cardInP1 = (await call('desk_task_create', {
  title: 'Read the brief', project: p1, assignee: 'dev', acceptance: 'cat brief.md', scope: ['team-desk/'],
})).task.id

const UNIQUE = 'BRIEF-UNIQUE-9f3a'
const brief = Buffer.from(`# Brief\n\n${UNIQUE}\n\nOne paragraph.\n`, 'utf8')

console.log('\n[1] permission: dev refused, pm and lead accepted')

let denied = null
try {
  await dev.docPut({ projectId: p1, path: 'brief.md', body: 'nope' })
} catch (error) {
  denied = error.message
}
assert.match(denied ?? '', /not allowed/, 'a dev seat is refused')
note('dev desk_doc_put', `rejected: "${denied}"`)

const pmWrite = await pm.docPut({ projectId: p1, path: 'brief.md', body: brief.toString('utf8') })
assert.equal(pmWrite.revision, 1)
note('pm put rev/sha/bytes', `r${pmWrite.revision} ${pmWrite.sha256.slice(0, 8)} ${pmWrite.bytes}B`)

const leadWrite = await call('desk_doc_put', { projectId: p1, path: 'brief.md', body: `${brief.toString('utf8')}lead edit\n` })
assert.equal(leadWrite.revision, 2)
note('lead put (tool) rev', `r${leadWrite.revision}`)

console.log('\n[2] revision conflict leaves file and index untouched')
const third = await pm.docPut({ projectId: p1, path: 'brief.md', body: `${brief.toString('utf8')}third\n`, expectedRevision: 2 })
assert.equal(third.revision, 3)
const diskBefore = fs.readFileSync(path.join(root, 'docs', p1, 'brief.md'))
const revBefore = readState().teams[teamId].projects[p1].docs['brief.md'].revision
let conflict = null
try {
  await pm.docPut({ projectId: p1, path: 'brief.md', body: 'overwrite', expectedRevision: 1 })
} catch (error) {
  conflict = error.message
}
assert.match(conflict ?? '', /revision conflict/)
assert.match(conflict ?? '', /expected 1/)
assert.match(conflict ?? '', /current 3/)
const diskAfter = fs.readFileSync(path.join(root, 'docs', p1, 'brief.md'))
const revAfter = readState().teams[teamId].projects[p1].docs['brief.md'].revision
assert.equal(sha256(diskAfter), sha256(diskBefore), 'the file is byte-identical after a rejected write')
assert.equal(revAfter, revBefore, 'the index revision did not move')
note('conflict error', `"${conflict}"`)
note('sha256 before/after', `${sha256(diskBefore).slice(0, 12)} / ${sha256(diskAfter).slice(0, 12)}`)
note('index revision before/after', `${revBefore} / ${revAfter}`)

console.log('\n[3] path rules')
for (const bad of ['../x.md', '/etc/passwd', 'a/b.md', 'x.txt', 'A.md', '.md', '-.md', 'a.mdx']) {
  let message = null
  try {
    await call('desk_doc_put', { projectId: p1, path: bad, body: 'x' })
  } catch (error) {
    message = error.message
  }
  assert.match(message ?? '', /invalid doc path/, `${bad} must be refused`)
  note(`path ${bad}`, `refused: ${message}`)
}
const okPath = await call('desk_doc_put', { projectId: p1, path: 'a_b.md', body: 'underscore\n' })
assert.equal(okPath.path, 'a_b.md')
note('path a_b.md', `accepted r${okPath.revision}`)
const dotPath = await call('desk_doc_put', { projectId: p1, path: 'v1.2.md', body: 'dots\n' })
assert.equal(dotPath.path, 'v1.2.md')
note('path v1.2.md', `accepted r${dotPath.revision}`)

console.log('\n[4] quota and size')
const state1 = readState()
const docs1 = state1.teams[teamId].projects[p1].docs
for (let index = Object.keys(docs1).length; index < 20; index += 1) {
  await call('desk_doc_put', { projectId: p1, path: `filler-${String(index).padStart(2, '0')}.md`, body: `filler ${index}\n` })
}
const filled = Object.keys(readState().teams[teamId].projects[p1].docs).length
assert.equal(filled, 20)
note('documents after filling', filled)
let quota = null
try {
  await call('desk_doc_put', { projectId: p1, path: 'twenty-first.md', body: 'nope' })
} catch (error) {
  quota = error.message
}
assert.match(quota ?? '', /quota/)
note('21st document', `refused: ${quota}`)
let tooBig = null
try {
  await call('desk_doc_put', { projectId: p2, path: 'big.md', body: 'a'.repeat(65537) })
} catch (error) {
  tooBig = error.message
}
assert.match(tooBig ?? '', /too large/)
note('65537-byte body', `refused: ${tooBig}`)
const atLimit = await call('desk_doc_put', { projectId: p2, path: 'limit.md', body: 'b'.repeat(65536) })
note('65536-byte body', `accepted r${atLimit.revision} ${atLimit.bytes}B`)

console.log('\n[5] bytes on disk, metadata in state.json')
const briefOnDisk = fs.readFileSync(path.join(root, 'docs', p1, 'brief.md'), 'utf8')
const briefInState = readState().teams[teamId].projects[p1].docs['brief.md']
assert.ok(briefOnDisk.startsWith('# Brief'), 'the file starts with the submitted text')
assert.equal(briefInState.sha256, sha256(Buffer.from(briefOnDisk, 'utf8')))
const stateText = fs.readFileSync(stateFile, 'utf8')
const hits = stateText.split(UNIQUE).length - 1
assert.equal(hits, 0, 'no document body inside state.json')
note('state.json grep for body marker', hits)
note('bytes on disk', fs.statSync(path.join(root, 'docs', p1, 'brief.md')).size)

console.log('\n[5b] delete then recreate restarts at r1')
await call('desk_doc_put', { projectId: p2, path: 'scratch.md', body: 'one\n' })
const second = await call('desk_doc_put', { projectId: p2, path: 'scratch.md', body: 'two\n' })
const deleted = await call('desk_doc_delete', { projectId: p2, path: 'scratch.md' })
const recreated = await call('desk_doc_put', { projectId: p2, path: 'scratch.md', body: 'three\n' })
assert.equal(second.revision, 2)
assert.equal(deleted.deleted, true)
assert.equal(recreated.revision, 1, 'a deleted path starts over at revision 1')
assert.equal(fs.existsSync(path.join(root, 'docs', p2, 'scratch.md')), true)
note('scratch r1→r2→delete→r', `${second.revision} → deleted → ${recreated.revision}`)

console.log('\n[6] two accounts read the same version')
const pmRead = await pm.docGet(p1, 'brief.md')
const devRead = await dev.docGet(p1, 'brief.md')
assert.equal(pmRead.sha256, devRead.sha256)
assert.equal(pmRead.body, devRead.body)
note('pm/dev sha256', `${pmRead.sha256.slice(0, 12)} / ${devRead.sha256.slice(0, 12)}`)
note('pm/dev body equal', pmRead.body === devRead.body)

console.log('\n[7] work-order digest')
const planPath = path.join(root, 'docs', p2, 'plan.md')
// Published, because the story is "the team works from this plan": a draft is
// deliberately kept out of the work-order digest until somebody approves it.
await call('desk_doc_put', { projectId: p2, path: 'plan.md', body: 'plan r1\n', publish: true })
// A draft stays out of the work order: a seat must not build against a version
// nobody approved yet.
await call('desk_doc_put', { projectId: p2, path: 'secret.md', body: 'not approved\n' })
const planCard = (await call('desk_task_create', {
  title: 'Follow the plan', project: p2, assignee: 'dev', acceptance: 'cat plan.md', scope: ['team-desk/'],
})).task.id
// Orders are counted from the envelope, not from the prose: a superseded order
// is rewritten in place to kind "stale", and text matching would either miss
// the rewrite or double-count it.
const metaOf = (text) => JSON.parse(text.slice(text.indexOf('{'), text.indexOf('}\n') + 1))
const bodyOf = (text) => text.slice(text.indexOf('}\n') + 2)
const messagesFor = async (taskId, kind) => {
  const { messages } = await dev.poll(0, 0)
  return messages.filter((message) => {
    const meta = metaOf(message.text)
    return meta.task === taskId && meta.kind === kind
  })
}
await call('desk_tick', { teamId })
const offered = await messagesFor(planCard, 'work_order')
assert.equal(offered.length, 1, 'one offer after the first tick')
assert.ok(bodyOf(offered[0].text).startsWith(`Task ${planCard} is offered to you:`), 'the first order is an offer')
assert.ok(offered[0].text.includes('Project docs: plan.md r1 (sha '), 'the digest sits in the order')
assert.ok(offered[0].text.indexOf('Project docs:') < offered[0].text.indexOf('Acceptance:'), 'the digest sits before Acceptance')
assert.equal(offered[0].text.includes('secret.md'), false, 'a draft document is not pushed to the seat')
note('order #1', offered[0].text.split('\n').find((line) => line.startsWith('Project docs:')))

await dev.task({ taskId: planCard, action: 'claim', expectedRevision: 1 })
await call('desk_tick', { teamId })
// The superseded offer is rewritten in place to kind "stale"; the re-issue is a
// second, separate message that says the card is still held.
const stale = await messagesFor(planCard, 'stale')
assert.equal(stale.length, 1, 'the superseded offer is marked stale, not left to be acted on')
const resumed = (await messagesFor(planCard, 'work_order')).filter((message) => bodyOf(message.text).startsWith('You still hold task'))
assert.equal(resumed.length, 1, 'the stale claim is re-issued as a resume order')
assert.ok(!resumed[0].text.includes('Project docs:'), 'an unchanged digest is not repeated')
note('order #2 (unchanged)', resumed[0].text.includes('Project docs:') ? 'repeated' : 'no Project docs line')
note('stale rewrite', `${stale.length} stale marker for the same card`)

await call('desk_doc_put', { projectId: p2, path: 'plan.md', body: 'plan r2\n', expectedRevision: 1 })
await call('desk_tick', { teamId })
const resumedAgain = (await messagesFor(planCard, 'work_order')).filter((message) => bodyOf(message.text).startsWith('You still hold task'))
assert.equal(resumedAgain.length, 2)
assert.ok(resumedAgain[1].text.includes('Project docs: plan.md r2 (sha '), 'a changed document reappears at its new revision')
note('order #3 (changed)', resumedAgain[1].text.split('\n').find((line) => line.startsWith('Project docs:') && line.includes('plan.md')))

const plainCard = (await call('desk_task_create', {
  title: 'No documents here', project: p3, assignee: 'dev', acceptance: 'true', scope: ['team-desk/'],
})).task.id
await call('desk_tick', { teamId })
const plainOrders = await messagesFor(plainCard, 'work_order')
assert.equal(plainOrders.length, 1)
assert.ok(!plainOrders[0].text.includes('Project docs:'), 'a project without documents carries no digest')
note('order for doc-less project', plainOrders[0].text.includes('Project docs:') ? 'has digest' : 'no Project docs line')

console.log('\n[8] one Docs: notice per put')
const noticesOf = async (client) => (await client.poll(0, 0)).messages.filter((message) => bodyOf(message.text).startsWith('Docs:'))
const devNoticesBefore = (await noticesOf(dev)).length
const pmNoticesBefore = (await noticesOf(pm)).length
await pm.docPut({ projectId: p1, path: 'brief.md', body: `${briefOnDisk}notice\n` })
const devNotices = await noticesOf(dev)
const pmNotices = await noticesOf(pm)
assert.equal(devNotices.length - devNoticesBefore, 1, 'exactly one notice for the dev seat')
assert.equal(pmNotices.length - pmNoticesBefore, 0, 'a seat with no card in the project is not notified')
const last = bodyOf(devNotices[devNotices.length - 1].text)
assert.ok(Buffer.byteLength(last, 'utf8') < 400)
assert.ok(!last.includes(UNIQUE), 'the notice carries no body text')
note('notice', `"${last}"`)
note('notice bytes / body marker', `${Buffer.byteLength(last, 'utf8')} / ${last.includes(UNIQUE)}`)
note('pm notices (delta)', pmNotices.length - pmNoticesBefore)

console.log('\n[9] snapshot growth with a 60KB document')
const beforeBytes = Buffer.byteLength(JSON.stringify(boardSource()()), 'utf8')
await call('desk_doc_put', { projectId: p3, path: 'sixty.md', body: 'x'.repeat(61440) })
const afterBytes = Buffer.byteLength(JSON.stringify(boardSource()()), 'utf8')
assert.ok(afterBytes - beforeBytes < 2048, `snapshot grew ${afterBytes - beforeBytes} bytes`)
note('snapshot bytes before/after', `${beforeBytes} / ${afterBytes} (+${afterBytes - beforeBytes})`)

console.log('\n[9b] fixed status codes on the HTTP face')
const noToken = await fetch(`${BASE}/team-desk/doc?projectId=${p1}&path=brief.md`)
assert.equal(noToken.status, 401, 'no token is 401')
const unknownProject = await fetch(`${BASE}/team-desk/doc`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${pmJoin.token}` },
  body: JSON.stringify({ projectId: 'prj-nope', path: 'brief.md', body: 'x' }),
})
assert.equal(unknownProject.status, 404, 'unknown project is 404')
const oversized = await fetch(`${BASE}/team-desk/doc`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${pmJoin.token}` },
  body: JSON.stringify({ projectId: p3, path: 'big.md', body: 'x'.repeat(65537) }),
})
assert.equal(oversized.status, 413, 'an oversized body is 413')
note('401 / 404 / 413', `${noToken.status} / ${unknownProject.status} / ${oversized.status}`)

console.log('\n[9c] the doc bucket answers 429 after its window budget')
let limited = null
for (let attempt = 1; attempt <= 25; attempt += 1) {
  const response = await fetch(`${BASE}/team-desk/docs?projectId=${p3}`, { headers: { authorization: `Bearer ${pmJoin.token}` } })
  if (response.status === 429) {
    limited = { attempt, body: await response.json() }
    break
  }
}
assert.ok(limited !== null, 'the bucket refuses past its budget')
assert.match(limited.body.error, /too many requests: doc/)
note('429 at attempt', `${limited.attempt}, error "${limited.body.error}"`)

console.log('\n[10] trustProxy keys the bucket on the forwarded address')
function stubHub(trustProxy) {
  return createHub({
    listen: '127.0.0.1',
    port: 0,
    trustProxy,
    log: () => {},
    handlers: {
      join: () => ({}),
      authenticate: () => ({ member: { key: 'stub', name: 'stub', role: 'pm' } }),
      board: () => ({}),
      poll: () => ({ messages: [], cursor: 0 }),
      docPut: () => ({ ok: true }),
      docGet: () => ({}),
      docList: () => ({ docs: [] }),
      docDelete: () => ({ deleted: true }),
    },
  })
}
async function hitTwoProxies(hub) {
  await hub.start()
  const url = `http://127.0.0.1:${hub.port()}/team-desk/doc`
  for (const address of ['203.0.113.7', '198.51.100.9']) {
    await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: 'Bearer stub', 'x-forwarded-for': address },
      body: JSON.stringify({ projectId: 'p', path: 'a.md', body: 'x' }),
    })
  }
  const counters = hub.limitCounters('doc')
  await hub.stop()
  return counters
}
const trusted = await hitTwoProxies(stubHub(true))
assert.equal(Object.keys(trusted).length, 2, 'two forwarded addresses make two buckets')
assert.deepEqual(Object.values(trusted), [1, 1])
const ignored = await hitTwoProxies(stubHub(false))
assert.equal(Object.keys(ignored).length, 1, 'without trustProxy both requests land on the socket address')
assert.deepEqual(Object.values(ignored), [2])
note('trustProxy=true counters', JSON.stringify(trusted))
note('trustProxy=false counters', JSON.stringify(ignored))

console.log('\n[11] version')
const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
assert.match(version, /^\d+\.\d+\.\d+$/, 'the package version is semver')
note('package version', version)

console.log('\nPASS  project document share self-check')
for (const [label, value] of measured) console.log(`  ${label}: ${value}`)
console.log(`state file: ${stateFile}`)
// The hub this run started is still listening, and it is meant to stay up, so
// the event loop would never drain. Everything measured is printed: end here.
process.exit(0)
