/**
 * Independent acceptance probe for the project document share (A+B).
 *
 * Written by the tester seat, not by the implementation's author. It
 * imports nothing from test/docshare-dev.mjs and never runs it: every value is
 * produced here by driving the public surfaces — the hub HTTP API, the panel
 * snapshot source — and by reading the files the hub claims to have written.
 *
 * Run: cd team-desk && node test/docshare-verify.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { boardSource } from '../bridge.js'
import { createMemberClient } from '../remote.js'

const measured = []
const note = (label, value) => {
  measured.push([label, value])
  console.log(`   ${label}: ${value}`)
}

function makeAgent(sessionId) {
  return {
    session: { id: sessionId, header: {} },
    status: 'idle',
    inbox: [],
    followup(message) { this.inbox.push(message) },
  }
}

async function waitFor(check, label, timeoutMs = 8000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')
const bodyOf = (text) => text.slice(text.indexOf('}\n') + 2)

/** One HTTP call, returning the status instead of throwing it away. */
async function hit(base, route, { method = 'GET', token, body, headers = {} } = {}) {
  const response = await fetch(`${base}/team-desk/${route}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token === undefined || token === '' ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let payload = null
  try { payload = JSON.parse(text) } catch {}
  return { status: response.status, payload }
}

/**
 * Boot one hub on an ephemeral port and return what a caller needs: the base
 * URL, the tool caller, and two remote seats (pm writes, dev reads).
 */
async function bootHub({ trustProxy = false } = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-docshare-verify-'))
  const root = path.join(parent, 'state')
  fs.mkdirSync(root)
  const live = new Map()
  const registry = new Map()
  const ctx = {
    tools: { register(def) { registry.set(def.name, def) } },
    agents: { get: (id) => live.get(id) },
    effect(fn) { return fn() },
    inject() {},
  }
  live.set('sess-lead', makeAgent('sess-lead'))
  await apply(ctx, { root, mode: 'hub', port: 0, listen: '127.0.0.1', intervalMs: 0, claimRetryMs: 0, trustProxy })
  await waitFor(() => {
    const port = boardSource()?.()?.host?.port
    return typeof port === 'number' && port > 0
  }, 'the hub to listen and publish its port')
  const port = boardSource()().host.port
  const base = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try { return (await fetch(`${base}/team-desk/health`)).ok } catch { return false }
  }, 'the health route')

  const call = (name, args, sessionId = 'sess-lead') => {
    const tool = registry.get(name)
    assert.ok(tool, `tool ${name} is registered`)
    return tool.execute(args, { agent: live.get(sessionId) })
  }

  const created = await call('desk_create', { goal: 'Verify the document share', name: 'Docs check', role: 'lead', memberName: 'lead' })
  const teamId = created.team
  const pmInvite = await call('desk_invite', { teamId, role: 'pm', memberName: 'pm' })
  const pmJoin = await createMemberClient({ hubUrl: base }).join(pmInvite.code, 'pm', 'pm')
  const devInvite = await call('desk_invite', { teamId, role: 'dev', memberName: 'dev' })
  const devJoin = await createMemberClient({ hubUrl: base }).join(devInvite.code, 'dev', 'dev')
  const project = (await call('desk_project_create', { teamId, name: 'Brief', goal: 'One brief everyone reads' })).project.id

  return {
    parent,
    root,
    base,
    teamId,
    project,
    call,
    pmToken: pmJoin.token,
    devToken: devJoin.token,
    devMemberId: devJoin.memberId,
    pm: createMemberClient({ hubUrl: base, token: pmJoin.token }),
    dev: createMemberClient({ hubUrl: base, token: devJoin.token }),
    readState: () => JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')),
  }
}

/** Every path under `dir`, with `exclude` and everything inside it left out. */
function listOutside(dir, exclude) {
  const rows = []
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (full === exclude) { rows.push(`${path.relative(dir, full)}/`); continue }
      rows.push(path.relative(dir, full))
      if (entry.isDirectory()) walk(full)
    }
  }
  walk(dir)
  return rows.sort()
}

function findNamed(dir, name) {
  const hits = []
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.name === name) hits.push(full)
      if (entry.isDirectory()) walk(full)
    }
  }
  walk(dir)
  return hits
}

const UNIQUE = 'BRIEF-UNIQUE-7c11'
const BRIEF_V1 = Buffer.from(`# Brief\n\n${UNIQUE}\n\nVersion one.\n`, 'utf8')
const BRIEF_V2 = Buffer.from(`# Brief\n\nVersion two, longer than the first.\n`, 'utf8')

// ---------------------------------------------------------------------------
console.log('\n[1] no token is 401')
const hub = await bootHub()
const anonymous = await hit(hub.base, `doc?projectId=${hub.project}&path=brief.md`)
assert.equal(anonymous.status, 401, 'an anonymous read is 401')
note('GET /team-desk/doc without token', `HTTP ${anonymous.status} "${anonymous.payload?.error}"`)

// ---------------------------------------------------------------------------
console.log('\n[2] dev is refused, pm writes rev1')
// The dev seat owns a card in this project, so it is a notice recipient too.
await hub.call('desk_task_create', {
  title: 'Read the brief', project: hub.project, assignee: 'dev', acceptance: 'cat brief.md', scope: ['team-desk/'],
})

const devPut = await hit(hub.base, 'doc', {
  method: 'PUT',
  token: hub.devToken,
  body: { projectId: hub.project, path: 'brief.md', body: 'nope' },
})
assert.ok(devPut.status >= 300 && devPut.status < 500, `a dev write is not 2xx (got ${devPut.status})`)
assert.match(devPut.payload?.error ?? '', /not allowed/, 'the refusal names the permission, not a parse error')
note('dev PUT', `HTTP ${devPut.status} "${devPut.payload?.error}"`)

const pmPut1 = await hit(hub.base, 'doc', {
  method: 'PUT',
  token: hub.pmToken,
  body: { projectId: hub.project, path: 'brief.md', body: BRIEF_V1.toString('utf8') },
})
assert.equal(pmPut1.status, 200, 'the pm write is accepted')
assert.equal(pmPut1.payload.data.revision, 1)
assert.equal(pmPut1.payload.data.sha256, sha256(BRIEF_V1), 'the hub hashes the submitted bytes')
note('pm PUT brief.md', `HTTP ${pmPut1.status} r${pmPut1.payload.data.revision} sha ${pmPut1.payload.data.sha256.slice(0, 12)} ${pmPut1.payload.data.bytes}B`)

// ---------------------------------------------------------------------------
console.log('\n[3] a second account reads the same version')
const devRead = await hit(hub.base, `doc?projectId=${hub.project}&path=brief.md`, { token: hub.devToken })
assert.equal(devRead.status, 200)
assert.equal(devRead.payload.data.sha256, pmPut1.payload.data.sha256, 'both accounts see one sha256')
assert.equal(devRead.payload.data.body, BRIEF_V1.toString('utf8'), 'both accounts see the same text')
note('dev GET', `HTTP ${devRead.status} sha ${devRead.payload.data.sha256.slice(0, 12)} body-bytes ${Buffer.byteLength(devRead.payload.data.body)}`)

// ---------------------------------------------------------------------------
console.log('\n[4] expectedRevision: rev2 succeeds, a stale rev1 is refused and touches nothing')
const pmPut2 = await hit(hub.base, 'doc', {
  method: 'PUT',
  token: hub.pmToken,
  body: { projectId: hub.project, path: 'brief.md', body: BRIEF_V2.toString('utf8'), expectedRevision: 1 },
})
assert.equal(pmPut2.status, 200)
assert.equal(pmPut2.payload.data.revision, 2)
const rev2Sha = pmPut2.payload.data.sha256
const diskSha = sha256(fs.readFileSync(path.join(hub.root, 'docs', hub.project, 'brief.md')))
assert.equal(diskSha, rev2Sha, 'the file on disk is the version the hub reported')
note('PUT expectedRevision=1 (2nd write)', `HTTP ${pmPut2.status} r${pmPut2.payload.data.revision} sha ${rev2Sha.slice(0, 12)}`)

const stale = await hit(hub.base, 'doc', {
  method: 'PUT',
  token: hub.pmToken,
  body: { projectId: hub.project, path: 'brief.md', body: 'overwrite', expectedRevision: 1 },
})
assert.equal(stale.status, 409, 'a stale expectedRevision is a 409')
assert.match(stale.payload?.error ?? '', /revision conflict/)
assert.match(stale.payload?.error ?? '', /expected 1/)
assert.match(stale.payload?.error ?? '', /current 2/)
const afterReject = sha256(fs.readFileSync(path.join(hub.root, 'docs', hub.project, 'brief.md')))
assert.equal(afterReject, rev2Sha, 'a refused write leaves the file byte-identical')
assert.equal(hub.readState().teams[hub.teamId].projects[hub.project].docs['brief.md'].revision, 2, 'the index did not move')
note('PUT expectedRevision=1 (3rd write)', `HTTP ${stale.status} "${stale.payload?.error}"`)
note('disk sha256 before/after refusal', `${rev2Sha.slice(0, 12)} / ${afterReject.slice(0, 12)}`)

// ---------------------------------------------------------------------------
console.log('\n[5] a path that climbs out is refused and writes nothing')
const outsideBefore = listOutside(hub.parent, hub.root)
const escape = await hit(hub.base, 'doc', {
  method: 'PUT',
  token: hub.pmToken,
  body: { projectId: hub.project, path: '../evil.md', body: 'x' },
})
assert.ok(escape.status >= 300 && escape.status < 500, `../evil.md is not accepted (got ${escape.status})`)
assert.match(escape.payload?.error ?? '', /invalid doc path/)
const outsideAfter = listOutside(hub.parent, hub.root)
assert.deepEqual(outsideAfter, outsideBefore, 'no new file appeared outside the state root')
assert.deepEqual(findNamed(hub.root, 'evil.md'), [], 'no evil.md anywhere under the root')
note('PUT ../evil.md', `HTTP ${escape.status} "${escape.payload?.error}"`)
note('entries outside stateRoot before/after', `${outsideBefore.length} / ${outsideAfter.length} (diff 0, evil.md files 0)`)

// ---------------------------------------------------------------------------
console.log('\n[6] a 60KB document does not travel in board() or the panel snapshot')
const boardBefore = Buffer.byteLength(JSON.stringify(await hub.pm.board()), 'utf8')
const snapBefore = Buffer.byteLength(JSON.stringify(boardSource()()), 'utf8')
const bigPut = await hit(hub.base, 'doc', {
  method: 'PUT',
  token: hub.pmToken,
  body: { projectId: hub.project, path: 'sixty.md', body: 'x'.repeat(61440) },
})
assert.equal(bigPut.status, 200)
const boardAfter = Buffer.byteLength(JSON.stringify(await hub.pm.board()), 'utf8')
const snap = boardSource()()
const snapAfter = Buffer.byteLength(JSON.stringify(snap), 'utf8')
assert.ok(boardAfter - boardBefore < 2048, `board() grew ${boardAfter - boardBefore} bytes, expected < 2048`)
assert.ok(snapAfter - snapBefore < 2048, `the snapshot grew ${snapAfter - snapBefore} bytes, expected < 2048`)
note('board() bytes before/after 60KB', `${boardBefore} / ${boardAfter} (+${boardAfter - boardBefore})`)
note('snapshot bytes before/after 60KB', `${snapBefore} / ${snapAfter} (+${snapAfter - snapBefore})`)

// ---------------------------------------------------------------------------
console.log('\n[7] one put leaves exactly one short Docs: notice')
const marker = 'NOTICE-ONLY-4b2e'
const docsNotices = async (client) => (await client.poll(0, 0)).messages
  .filter((message) => bodyOf(message.text).startsWith('Docs:'))
  .map((message) => bodyOf(message.text))
const devBefore = await docsNotices(hub.dev)
const pmBeforeCount = (await docsNotices(hub.pm)).length
const deliveryBefore = (() => {
  const current = hub.readState()
  return {
    outbox: current.outbox.filter((item) => bodyOf(item.text ?? '').startsWith('Docs:')).length,
    inbox: (current.inbox[hub.devMemberId] ?? []).filter((item) => bodyOf(item.text ?? '').startsWith('Docs:')).length,
  }
})()
const noticePut = await hit(hub.base, 'doc', {
  method: 'PUT',
  token: hub.pmToken,
  body: { projectId: hub.project, path: 'notice.md', body: `# Notice\n\n${marker}\n` },
})
assert.equal(noticePut.status, 200)
const devAfter = await docsNotices(hub.dev)
const pmAfterCount = (await docsNotices(hub.pm)).length
assert.equal(devAfter.length - devBefore.length, 1, 'the dev seat gets exactly one notice')
assert.equal(pmAfterCount - pmBeforeCount, 0, 'a seat with no card in the project gets none')
const latest = devAfter[devAfter.length - 1]
assert.ok(Buffer.byteLength(latest, 'utf8') < 400, `the notice is short (${Buffer.byteLength(latest, 'utf8')} bytes)`)
assert.ok(!latest.includes(marker), 'the notice carries no document text')
const state = hub.readState()
const outboxDocs = state.outbox.filter((item) => bodyOf(item.text ?? '').startsWith('Docs:')).length
const inboxDocs = (state.inbox[hub.devMemberId] ?? []).filter((item) => bodyOf(item.text ?? '').startsWith('Docs:')).length
assert.equal(
  (outboxDocs - deliveryBefore.outbox) + (inboxDocs - deliveryBefore.inbox),
  1,
  'one put adds exactly one notice to the delivery state',
)
note('Docs: notices for dev (delta)', devAfter.length - devBefore.length)
note('Docs: in outbox / delivered inbox (delta)', `${outboxDocs - deliveryBefore.outbox} / ${inboxDocs - deliveryBefore.inbox}`)
note('notice', `"${latest}" (${Buffer.byteLength(latest, 'utf8')}B, body marker present: ${latest.includes(marker)})`)

// ---------------------------------------------------------------------------
console.log('\n[8] the panel snapshot lists brief.md with its revision and sha prefix')
const projectView = snap.teams.find((team) => team.id === hub.teamId)?.projects?.find((project) => project.id === hub.project)
assert.ok(projectView, 'the project is in the snapshot')
const briefRow = (projectView.docs ?? []).find((row) => row.path === 'brief.md')
assert.ok(briefRow, 'the snapshot carries a row for brief.md')
assert.equal(briefRow.revision, 2, 'the row reports the current revision')
assert.equal(briefRow.sha256.slice(0, 8), rev2Sha.slice(0, 8), 'the row carries the hash the panel shortens to 8 hex')
assert.equal(briefRow.body, undefined, 'the snapshot row carries no document text')
note('snapshot row brief.md', `r${briefRow.revision} sha ${briefRow.sha256.slice(0, 8)} bytes ${briefRow.bytes} by ${briefRow.updatedBy}`)

const client = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const docPage = client.includes('function DocPage')
const revFormat = client.includes('`r${doc.revision}`')
const shaPrefix = client.includes('String(doc.sha256 ?? ``).slice(0, 8)')
const heading = client.includes('docsTitle: `Documents`')
assert.ok(docPage && revFormat && shaPrefix && heading, 'the panel draws a Documents section with r<rev> and an 8-hex sha prefix')
note('panel DocPage / r{rev} / sha8 / 「Documents」', `${docPage} / ${revFormat} / ${shaPrefix} / ${heading}`)

// ---------------------------------------------------------------------------
console.log('\n[9] trustProxy decides whose address the doc bucket counts')
/** Spend one address's budget and report which attempt first answers 429. */
async function probeBucket(hubUrl, token, projectId, headersFor) {
  let limitedAt = null
  for (let attempt = 1; attempt <= 21; attempt += 1) {
    const response = await hit(hubUrl, `docs?projectId=${projectId}`, { token, headers: headersFor(attempt) })
    if (response.status === 429 && limitedAt === null) limitedAt = attempt
  }
  return limitedAt
}

const proxied = await bootHub({ trustProxy: true })
const sameAddress = await probeBucket(proxied.base, proxied.pmToken, proxied.project, () => ({ 'x-forwarded-for': '203.0.113.7' }))
assert.equal(sameAddress, 21, 'the 21st request from one forwarded address is refused')
const otherAddress = await hit(proxied.base, `docs?projectId=${proxied.project}`, {
  token: proxied.pmToken, headers: { 'x-forwarded-for': '198.51.100.9' },
})
assert.equal(otherAddress.status, 200, 'a different forwarded address still has its own budget')
note('trustProxy=true, 21× XFF 203.0.113.7 then one XFF 198.51.100.9', `429 at #${sameAddress}, other address HTTP ${otherAddress.status}`)

const plain = await bootHub({ trustProxy: false })
const spoofed = await probeBucket(plain.base, plain.pmToken, plain.project, (attempt) => ({ 'x-forwarded-for': `198.18.0.${attempt}` }))
assert.equal(spoofed, 21, 'with trustProxy off, distinct headers share the socket address bucket')
note('trustProxy=false, 21 distinct XFF headers', `429 at #${spoofed}`)

// ---------------------------------------------------------------------------
console.log('\n[10] scope: the AGENTS.md route was not built (C is out of scope)')
const sources = ['index.js', 'remote.js', 'client.js'].map((name) => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'))
const agentsHits = sources.reduce((sum, text) => sum + (text.split('AGENTS.md').length - 1), 0)
assert.equal(agentsHits, 0, 'no AGENTS.md handler in the three files')
note('AGENTS.md occurrences in index.js+remote.js+client.js', agentsHits)

// ---------------------------------------------------------------------------
console.log('\nPASS  independent acceptance of the project document share (A+B)')
for (const [label, value] of measured) console.log(`  ${label}: ${value}`)
console.log('suite count is not asserted here: `npm test` runs the six board suites plus the author self-check, and the tester runs it separately so this probe is not used as its own evidence.')
process.exit(0)
