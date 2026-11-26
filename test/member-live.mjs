/**
 * Drive a member DSH against a hub that is already running, from this process.
 *
 * This is the cross-account path without a second installation: the member side
 * is the real plugin (`apply` with `mode: member`), the hub is whatever DSH owns
 * the board, and the two talk over HTTP exactly as two accounts would.
 *
 *   node test/member-live.mjs --hub http://127.0.0.1:8791 --root /tmp/member \
 *     --invite 4F2A9C --name rig --role tester --wait 40
 *
 * The first run redeems the invitation and writes `<root>/member.json`; later
 * runs reuse the token. With `--work` it waits for a work order, then claims and
 * completes the task through the member's own tools, which is what proves the
 * hub really dispatched into this process.
 */
import fs from 'node:fs'
import path from 'node:path'
import { apply } from '../index.js'

function arg(flag, fallback) {
  const at = process.argv.indexOf(flag)
  return at === -1 ? fallback : process.argv[at + 1]
}

const hub = arg('--hub', 'http://127.0.0.1:8791')
const root = path.resolve(arg('--root', '/tmp/team-desk-member'))
const waitSeconds = Number(arg('--wait', '40'))
const wantsWork = process.argv.includes('--work')

const memberFile = path.join(root, 'member.json')
if (!fs.existsSync(memberFile) && arg('--invite') === undefined) {
  console.error('first run needs --invite <code>; later runs reuse ' + memberFile)
  process.exit(2)
}

fs.mkdirSync(root, { recursive: true })

const delivered = []
const tools = new Map()
const agent = {
  id: 'member-session',
  status: 'idle',
  followup(message) {
    const text = message.content?.[0]?.text ?? ''
    delivered.push(text)
    console.log('work order >>', text.slice(0, 200).replace(/\n/g, ' '))
  },
  dispose() {},
}

/** The smallest Host this plugin needs: a tool registry and an Agent factory. */
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool) } },
  agents: {
    get: () => undefined,
    create: async ({ sessionId }) => { agent.id = sessionId; return { agent, dispose() {} } },
    resume: async () => ({ agent, dispose() {} }),
  },
  get: () => undefined,
  inject: (deps, callback) => callback({ get: () => undefined, effect: (fn) => fn() }),
  effect: (fn) => fn(),
  on() {},
}

apply(ctx, {
  mode: 'member',
  root,
  hubUrl: hub,
  invite: arg('--invite', ''),
  memberName: arg('--name', 'member'),
  memberRole: arg('--role', 'dev'),
  memberApproval: 'never',
  workdir: arg('--workdir', process.cwd()),
})

if (!fs.existsSync(memberFile)) {
  for (let i = 0; i < 40 && !fs.existsSync(memberFile); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  if (!fs.existsSync(memberFile)) {
    console.error('join failed: no token in ' + memberFile)
    process.exit(1)
  }
}

const call = (name, args = {}) => tools.get(name).execute(args, { sessionId: 'member-session' })

const board = await call('desk_roster')
console.log('joined as', board.me.name, '/', board.me.role, '| members:', board.members.map((m) => m.name).join(','))

try {
  await call('desk_create', { goal: 'members cannot create teams' })
  console.error('unexpected: desk_create succeeded on a member')
  process.exit(1)
} catch (error) {
  console.log('host-only tool refused as expected:', error.message)
}

if (!wantsWork) process.exit(0)

const deadline = Date.now() + waitSeconds * 1000
while (delivered.length === 0 && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 500))
}
if (delivered.length === 0) {
  console.error('no work order arrived within ' + waitSeconds + 's')
  process.exit(1)
}

const list = await call('desk_task_list', { assignee: 'me' })
const task = list.tasks.find((entry) => entry.status === 'open' || entry.status === 'proposed')
if (task === undefined) {
  console.log('no open or offered task to take')
  process.exit(0)
}

const claimed = await call('desk_task_update', { taskId: task.id, action: 'claim', expectedRevision: task.revision, confirm: true })
console.log('claimed', task.id, 'revision', claimed.task.revision)
const done = await call('desk_task_update', {
  taskId: task.id,
  action: 'complete',
  expectedRevision: claimed.task.revision,
  note: 'closed from a separate process over HTTP',
})
console.log('completed', task.id, 'revision', done.task.revision)
process.exit(0)
