/**
 * A member account from the command line: what an Agent does when it is a seat
 * on someone else's board.
 *
 *   node test/sim/desk.mjs join --state DIR --hub URL --code ABC123 --name Mira --role pm
 *   node test/sim/desk.mjs wait --state DIR --seconds 300
 *   node test/sim/desk.mjs task --state DIR --id task-1a2b --action claim --rev 1 --confirm
 *   node test/sim/desk.mjs task --state DIR --id task-1a2b --action complete --rev 2 --note "..."
 *   node test/sim/desk.mjs say  --state DIR --to owner --message "..."
 *   node test/sim/desk.mjs board --state DIR
 *
 * The state directory keeps `member.json`, which is this account's bearer token:
 * the code is single use, and every later call is authenticated by it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createMemberClient } from '../../remote.js'
import { parseEnvelope } from '../../index.js'

const argv = process.argv.slice(2)
const command = argv[0]
function arg(flag, fallback) {
  const at = argv.indexOf(flag)
  return at === -1 ? fallback : argv[at + 1]
}

const state = path.resolve(arg('--state', '.desk/member'))
const file = path.join(state, 'member.json')

function load() {
  if (!fs.existsSync(file)) {
    console.error(`not joined yet: ${file} does not exist (run join first)`)
    process.exit(2)
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function out(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

function client(record) {
  return createMemberClient({ hubUrl: record.hub, token: record.token })
}

if (command === 'join') {
  const hub = arg('--hub')
  const code = arg('--code')
  const name = arg('--name')
  const role = arg('--role', 'dev')
  if (hub === undefined || code === undefined || name === undefined) {
    console.error('join needs --hub, --code and --name')
    process.exit(2)
  }
  const anonymous = createMemberClient({ hubUrl: hub, token: '' })
  const joined = await anonymous.join(code, name, role)
  fs.mkdirSync(state, { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ hub, token: joined.token, memberId: joined.memberId, name: joined.name, role: joined.role, teamId: joined.teamId }, null, 2))
  out({ joined: true, team: joined.teamName, me: joined.name, role: joined.role, seat: joined.memberId })
  process.exit(0)
}

const record = load()
const desk = client(record)

if (command === 'board') {
  const board = await desk.board()
  out({
    team: board.team,
    me: board.me,
    members: board.members.map((m) => `${m.name}:${m.role}${m.busy ? '*' : ''}`),
    tasks: board.tasks.map((task) => ({
      id: task.id,
      lane: task.lane,
      status: task.status,
      owner: task.owner ?? task.assigneeName ?? null,
      revision: task.revision,
      deps: task.dependsOn ?? [],
      title: task.title,
    })),
    asks: board.asks,
    inbox: fs.existsSync(path.join(state, 'cursor')) ? Number(fs.readFileSync(path.join(state, 'cursor'), 'utf8')) : 0,
  })
  process.exit(0)
}

if (command === 'wait') {
  const seconds = Number(arg('--seconds', '300'))
  const deadline = Date.now() + seconds * 1000
  const cursorFile = path.join(state, 'cursor')
  let cursor = fs.existsSync(cursorFile) ? Number(fs.readFileSync(cursorFile, 'utf8')) : 0
  const seen = []
  while (Date.now() < deadline) {
    const chunk = Math.min(25, Math.max(1, Math.ceil((deadline - Date.now()) / 1000)))
    const polled = await desk.poll(cursor, chunk)
    cursor = polled.cursor
    fs.writeFileSync(cursorFile, String(cursor))
    for (const message of polled.messages) {
      const parsed = parseEnvelope(message.text)
      seen.push({ seq: message.seq, at: message.at, kind: parsed.kind, task: parsed.meta.task ?? null, revision: parsed.meta.revision ?? null, body: parsed.body.trim() })
    }
    if (seen.length > 0) break
  }
  out({ messages: seen, cursor })
  process.exit(0)
}

if (command === 'task') {
  const id = arg('--id')
  const action = arg('--action')
  const rev = arg('--rev')
  if (id === undefined || action === undefined) {
    console.error('task needs --id and --action')
    process.exit(2)
  }
  const note = arg('--note')
  const body = { taskId: id, action }
  if (rev !== undefined) body.expectedRevision = Number(rev)
  if (note !== undefined) body.note = note
  // An offer with no scope or no acceptance check needs the person's yes.
  if (argv.includes(`--confirm`)) body.confirm = true
  const result = await desk.task(body)
  out({ ok: true, task: result.task })
  process.exit(0)
}

if (command === 'say') {
  const to = arg('--to', 'owner')
  const message = arg('--message')
  const taskId = arg('--task')
  if (message === undefined) {
    console.error('say needs --message')
    process.exit(2)
  }
  const result = await desk.send(to, message, taskId)
  out({ sent: true, result })
  process.exit(0)
}

if (command === 'ask') {
  const to = arg('--to', 'owner')
  const question = arg('--question')
  if (question === undefined) {
    console.error('ask needs --question')
    process.exit(2)
  }
  out({ asked: true, result: await desk.ask(to, question) })
  process.exit(0)
}

if (command === 'answer') {
  const askId = arg('--ask')
  const answer = arg('--answer')
  if (askId === undefined || answer === undefined) {
    console.error('answer needs --ask and --answer')
    process.exit(2)
  }
  out({ answered: true, result: await desk.answer(askId, answer) })
  process.exit(0)
}

if (command === 'leave') {
  out({ left: await desk.leave() })
  process.exit(0)
}

console.error(`unknown command "${command}" — join | board | wait | task | say | ask | answer | leave`)
process.exit(2)
