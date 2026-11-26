/**
 * The demo hub: a real `dsh-team-desk` host, driven from outside by a queue file.
 *
 *   node test/sim/hub.mjs /path/to/site/.desk
 *
 * The Lead seat lives in this process (there is no DSH window here, so this is
 * the "console" the Lead's tools would otherwise run in). Every write the Lead
 * makes is appended as one JSON line to `<root>/in.ndjson`:
 *
 *   {"id":"1","tool":"desk_task_create","args":{...}}
 *
 * and the answer comes back on `<root>/out.ndjson`. A board snapshot is
 * rewritten to `<root>/board.json` every second so anything can watch, and the
 * dispatch timer runs on its own, the way it does in a real Host.
 */
import fs from 'node:fs'
import path from 'node:path'
import { apply } from '../../index.js'

const root = path.resolve(process.argv[2] ?? '.desk')
const port = Number(process.env.DESK_PORT ?? 28871)
const intervalMs = Number(process.env.DESK_TICK ?? 3000)
const goal = process.env.DESK_GOAL ?? 'Ship the site.'

fs.mkdirSync(root, { recursive: true })
for (const name of ['in.ndjson', 'out.ndjson', 'board.json']) {
  fs.writeFileSync(path.join(root, name), '')
}

const logFile = fs.createWriteStream(path.join(root, 'hub.log'), { flags: 'a' })
function log(line) {
  const stamped = `${new Date().toISOString().slice(11, 19)} ${line}`
  logFile.write(`${stamped}\n`)
  process.stdout.write(`${stamped}\n`)
}

function fakeAgent(id) {
  return { session: { id, header: { id } }, status: 'idle', inbox: [], followup() {} }
}

const agents = new Map()
const tools = new Map()
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool) } },
  agents: {
    get: (id) => agents.get(id),
    async create({ sessionId, setup }) {
      const agent = fakeAgent(sessionId)
      agents.set(sessionId, agent)
      await setup?.({}, agent)
      return { agent, dispose() { agents.delete(sessionId) } }
    },
    async resume() { throw new Error('nothing to resume') },
  },
  get: () => undefined,
  // A real Host hands the callback a scope that still resolves agents; the fake
  // one has to hand over the same services or the boot pass cannot see members.
  inject(deps, callback) { callback({ ...ctx, get: () => undefined, effect: (fn) => fn() }) },
  effect: (fn) => fn(),
  on() {},
}

apply(ctx, {
  root,
  mode: 'hub',
  listen: '127.0.0.1',
  port,
  intervalMs,
  memberApproval: 'never',
})

const url = `http://127.0.0.1:${port}`
for (let i = 0; i < 100; i += 1) {
  try {
    const response = await fetch(`${url}/team-desk/health`)
    if (response.ok) break
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 100))
}

const lead = fakeAgent('host-lead')
const call = (name, args = {}) => tools.get(name).execute(args, { agent: lead })

// A fresh root is a fresh team; a root that already has a store is the same
// team after a restart, and must not be opened twice.
const resume = fs.existsSync(path.join(root, 'state.json'))
let teamId
if (resume) {
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
  const existing = Object.values(saved.teams ?? {}).find((team) => team.members?.['host-lead'] !== undefined)
  if (existing === undefined) throw new Error(`${root}/state.json has no team owned by host-lead`)
  teamId = existing.id
  const tasks = Object.values(existing.tasks ?? {})
  log(`RESUMED ${teamId} members=${Object.keys(existing.members).length} tasks=${tasks.length} done=${tasks.filter((task) => task.status === 'done').length}`)
} else {
  const created = await call('desk_create', {
    name: 'Avery · Personal Site',
    goal,
    memberName: 'Avery',
  })
  teamId = created.team
  const seats = [
    { role: 'pm', memberName: 'Mira', note: 'Own the information architecture and every word on the page. src: docs/resume.txt' },
    { role: 'dev', memberName: 'Kai', note: 'Own the implementation: index.html, styles.css, main.js. No dependencies.' },
    { role: 'tester', memberName: 'Rui', note: 'Own verification: real checks in a real browser, then a report.' },
  ]
  const invites = {}
  for (const seat of seats) {
    const invite = await call('desk_invite', { teamId, ...seat })
    invites[seat.role] = { code: invite.code, name: seat.memberName, preset: invite.preset ?? null }
  }
  fs.writeFileSync(path.join(root, 'invites.json'), JSON.stringify({ hub: url, team: teamId, goal, invites }, null, 2))
  log(`READY ${JSON.stringify({ hub: url, team: teamId, codes: Object.fromEntries(Object.entries(invites).map(([role, entry]) => [role, entry.code])) })}`)
}

/** One board snapshot a second is enough for a human, and cheap for the hub. */
let snapshotting = false
async function snapshot() {
  if (snapshotting) return
  snapshotting = true
  try {
    const roster = await call('desk_roster')
    const list = await call('desk_task_list')
    const board = {
      at: new Date().toISOString(),
      team: roster.team ?? teamId,
      name: roster.name ?? null,
      members: roster.members.map((member) => ({ name: member.name, role: member.role, busy: member.busy ?? false, lastSeenAt: member.lastSeenAt ?? null })),
      tasks: list.tasks.map((task) => ({
        id: task.id,
        title: task.title,
        lane: task.lane,
        status: task.status,
        assignee: task.assigneeName ?? null,
        revision: task.revision,
        note: task.note ?? '',
        verifyNote: task.verifyNote ?? '',
        acceptNote: task.acceptNote ?? '',
        dependsOn: task.dependsOn ?? [],
      })),
      notices: (roster.notices ?? []).slice(-14),
    }
    fs.writeFileSync(path.join(root, 'board.json'), JSON.stringify(board, null, 2))
  } catch (error) {
    log(`SNAPSHOT_FAIL ${error.message}`)
  } finally {
    snapshotting = false
  }
}
setInterval(() => { void snapshot() }, 1000).unref()
await snapshot()

/** Execute Lead calls appended to the queue, one line per call. */
let offset = 0
let busy = false
async function drain() {
  if (busy) return
  busy = true
  try {
    const text = fs.readFileSync(path.join(root, 'in.ndjson'), 'utf8')
    if (text.length <= offset) return
    const chunk = text.slice(offset)
    const end = chunk.lastIndexOf('\n')
    if (end === -1) return
    offset += end + 1
    for (const line of chunk.slice(0, end).split('\n').filter(Boolean)) {
      let entry
      try {
        entry = JSON.parse(line)
      } catch {
        log(`QUEUE_BAD ${line.slice(0, 120)}`)
        continue
      }
      const started = Date.now()
      try {
        const result = await call(entry.tool, entry.args ?? {})
        fs.appendFileSync(path.join(root, 'out.ndjson'), `${JSON.stringify({ id: entry.id, ok: true, ms: Date.now() - started, result })}\n`)
        log(`CALL ${entry.id} ${entry.tool} ok ${Date.now() - started}ms`)
      } catch (error) {
        fs.appendFileSync(path.join(root, 'out.ndjson'), `${JSON.stringify({ id: entry.id, ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) })}\n`)
        log(`CALL ${entry.id} ${entry.tool} FAILED ${error instanceof Error ? error.message : String(error)}`)
      }
      await snapshot()
    }
  } finally {
    busy = false
  }
}
setInterval(() => { void drain() }, 250).unref()

process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
log(`LEAD seat ${teamId}; watching ${path.join(root, 'in.ndjson')}`)
