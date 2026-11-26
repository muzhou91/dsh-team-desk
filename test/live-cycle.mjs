/**
 * A whole requirement, across two DSH processes, over HTTP.
 *
 * The host process owns the board as the Lead; the member process is a
 * *different* plugin instance that joined with an invitation, receives a work
 * order as a parsed message, does the work on disk, reports back, and submits
 * it. The host then sends it back once, the member fixes it, and the board
 * closes.
 *
 * This team has no tester seat, so the acceptance chain collapses to one gate
 * and the Lead accepts straight from `review`. With a tester seat the same call is
 * refused until that seat runs `verify`; the unit suites cover that case.
 *
 *   node test/live-cycle.mjs          # orchestrates both roles
 *   node test/live-cycle.mjs host     # what the orchestrator spawns
 *   node test/live-cycle.mjs member
 *
 * This is the manual counterpart to the unit suites: it exercises the same code
 * two real accounts would run, with an actual file written per attempt.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { boardSource } from '../bridge.js'

const role = process.argv[2] ?? 'run'
const PORT = Number(process.env.DESK_DEMO_PORT ?? 28796)

function log(line) {
  process.stdout.write(`${line}\n`)
}

function fakeAgent(id) {
  return { session: { id, header: { id } }, status: 'idle', inbox: [], followup() {} }
}

function hostContext(agents, tools) {
  return {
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
    inject(deps, callback) { callback({ get: () => undefined, effect: (fn) => fn() }) },
    effect: (fn) => fn(),
    on() {},
  }
}

async function health(url) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const response = await fetch(`${url}/team-desk/health`)
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`hub never answered at ${url}`)
}

async function hostRole() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-live-host-'))
  const agents = new Map()
  const tools = new Map()
  apply(hostContext(agents, tools), {
    root,
    mode: 'hub',
    listen: '127.0.0.1',
    port: PORT,
    intervalMs: 0,
    memberApproval: 'never',
  })

  const url = `http://127.0.0.1:${PORT}`
  await health(url)

  const lead = fakeAgent('host-lead')
  const call = (name, args = {}) => tools.get(name).execute(args, { agent: lead })

  const created = await call('desk_create', {
    name: 'Signup',
    goal: 'Ship the signup page: one form, one validation rule, one test.',
  })
  const invite = await call('desk_invite', { teamId: created.team, role: 'dev', memberName: 'Dana', note: 'Own src/signup.js' })
  log(`READY ${JSON.stringify({ team: created.team, code: invite.code, hub: url })}`)

  // Wait for the other process to redeem the code and appear on the roster.
  let dana
  for (let i = 0; i < 200 && dana === undefined; i += 1) {
    const roster = await call('desk_roster')
    dana = roster.members.find((member) => member.name === 'Dana')
    if (dana === undefined) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  if (dana === undefined) throw new Error('Dana never joined')

  const task = await call('desk_task_create', {
    teamId: created.team,
    title: 'Build the signup form',
    detail: 'A single email + password form. Keep it dependency-free.',
    acceptance: 'src/signup.js exports validate and rejects an empty password',
    assignee: 'Dana',
    scope: ['src/signup.js'],
  })
  const taskId = task.task.id

  const asked = await call('desk_tick')
  log(`DISPATCH ${JSON.stringify(asked)}`)

  /** Poll one task until it reaches a state, and report what it holds. */
  async function waitStatus(status, label) {
    for (let i = 0; i < 600; i += 1) {
      const list = await call('desk_task_list', { teamId: created.team })
      const current = list.tasks.find((entry) => entry.id === taskId)
      if (current !== undefined && current.status === status) return current
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error(`task never reached ${status} (${label})`)
  }

  const read = boardSource()
  const first = await waitStatus('review', 'first pass')
  const afterFirst = await read()
  const firstTeam = afterFirst.teams.find((team) => team.id === created.team)
  log(`SUBMITTED ${JSON.stringify({ note: first.note, progress: firstTeam.progress })}`)

  // Acceptance is the Lead's step; the member cannot close its own work. No tester
  // seat exists here, so this single gate is the whole chain for this team.
  const firstAccepted = await call('desk_task_update', {
    taskId,
    action: 'accept',
    note: 'checked the rendered form and the empty-password case',
  })
  log(`ACCEPTED ${JSON.stringify({ revision: firstAccepted.task.revision })}`)

  // The member reported to the owner; the panel feed is where that lands.
  const notice = afterFirst.notices.find((entry) => /wrote src\/signup/.test(entry.text)) ?? afterFirst.notices.find((entry) => /Dana/.test(entry.from ?? ''))
  if (notice === undefined) throw new Error('no member report reached the owner feed')
  log(`REPORT ${JSON.stringify({ from: notice.from, kind: notice.kind, text: notice.text.split('\n')[0] })}`)

  // Reject once, with the same failure a person would type.
  await call('desk_task_update', {
    taskId,
    action: 'reopen',
    note: 'empty password is still accepted; add the guard',
  })
  const reopened = (await read()).teams.find((team) => team.id === created.team).progress
  log(`REOPENED ${JSON.stringify(reopened)}`)
  const second = await call('desk_tick')
  log(`REDISPATCH ${JSON.stringify(second)}`)

  const fixed = await waitStatus('review', 'second pass')
  const final = await call('desk_task_update', { taskId, action: 'accept', note: 'guard verified' })
  const finalBoard = (await read()).teams.find((team) => team.id === created.team)
  log(`DONE ${JSON.stringify({ note: fixed.note, revision: final.task.revision, progress: finalBoard.progress })}`)

  // The member's work is on disk, in its own working directory.
  const workdir = process.env.DESK_DEMO_WORKDIR
  const file = path.join(workdir, 'src', 'signup.js')
  if (!fs.existsSync(file)) throw new Error(`the member never wrote ${file}`)
  const source = fs.readFileSync(file, 'utf8')
  if (!/validate/.test(source)) throw new Error('the file does not export validate')
  if (!/guard/.test(source)) throw new Error('the second pass did not add the guard')
  log(`EVIDENCE ${JSON.stringify({
    task: taskId,
    attempts: [first.revision, fixed.revision],
    file,
    bytes: source.length,
    percent: finalBoard.progress.percent,
    note: fixed.note,
  })}`)
  process.exit(0)
}

async function memberRole() {
  const hub = process.env.DESK_DEMO_HUB
  const code = process.env.DESK_DEMO_CODE
  const workdir = process.env.DESK_DEMO_WORKDIR
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-live-member-'))
  const agents = new Map()
  const tools = new Map()
  let busy = false
  let passes = 0

  const ctx = hostContext(agents, tools)
  // The runtime creates the Session on the first delivered message and calls
  // followup; this is the scripted developer on the other account. Patch the
  // factory before `apply` starts polling, so the kickoff cannot slip past it.
  const create = ctx.agents.create
  ctx.agents.create = async (options) => {
    const handle = await create(options)
    handle.agent.followup = (message) => {
      const text = message.content?.[0]?.text ?? ''
      log(`INBOX ${JSON.stringify({ head: text.split('\n')[0] })}`)
      void work(text).catch((error) => {
        console.error('work failed:', error instanceof Error ? error.message : error)
        process.exit(1)
      })
    }
    return handle
  }
  apply(ctx, {
    root,
    mode: 'member',
    hubUrl: hub,
    invite: code,
    memberName: 'Dana',
    memberRole: 'dev',
    memberApproval: 'never',
    workdir,
  })

  const call = async (name, args = {}) => {
    const agent = [...agents.values()][0]
    if (agent === undefined) throw new Error('no member Session yet')
    return await tools.get(name).execute(args, { agent })
  }

  /** What a developer does with a work order: read it, claim it, ship it. */
  async function work(order) {
    if (busy) return
    busy = true
    try {
      const board = await call('desk_roster')
      const list = await call('desk_task_list')
      // A dispatched brief is an offer: it waits in `proposed` until the member takes it.
      const task = list.tasks.find((entry) => entry.status === 'open' || entry.status === 'proposed' || entry.status === 'claimed')
      if (task === undefined) return
      let revision = task.revision
      if (task.status === 'open' || task.status === 'proposed') {
        const claimed = await call('desk_task_update', {
          taskId: task.id,
          action: 'claim',
          expectedRevision: revision,
          confirm: true,
        })
        revision = claimed.task.revision
      }

      passes += 1
      const file = path.join(workdir, 'src', 'signup.js')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const guard = passes > 1
      fs.writeFileSync(
        file,
        guard
          ? 'export function validate(input) {\n  if (!input.password) throw new Error("password is required") // guard\n  return true\n}\n'
          : 'export function validate() {\n  return true\n}\n',
      )
      const note = guard
        ? `added the guard in ${path.relative(workdir, file)}; empty password now throws`
        : `wrote ${path.relative(workdir, file)}`

      await call('desk_send', { to: 'owner', message: `${note} (attempt ${passes})\n${order.split('\n')[0]}` })
      const done = await call('desk_task_update', {
        taskId: task.id,
        action: 'complete',
        expectedRevision: revision,
        note,
      })
      log(`WORK ${JSON.stringify({ task: task.id, pass: passes, revision: done.task.revision })}`)
      // The roster read is what proves the member's tools really reached the hub.
      log(`BOARD ${JSON.stringify({ team: board.team ?? board.teams?.[0]?.id, me: board.me?.name })}`)
    } finally {
      busy = false
    }
  }

  // Give the join and the first order time to arrive, then let the parent decide.
  setTimeout(() => {
    log(`MEMBER_IDLE passes=${passes}`)
    process.exit(0)
  }, Number(process.env.DESK_DEMO_MEMBER_MS ?? 60000)).unref()
}

if (role === 'host') {
  await hostRole()
} else if (role === 'member') {
  await memberRole()
} else {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-live-work-'))
  const host = spawn(process.execPath, [process.argv[1], 'host'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DESK_DEMO_WORKDIR: workdir },
  })
  let invite
  host.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      process.stdout.write(`host  ${line}\n`)
      if (line.startsWith('READY ')) invite = JSON.parse(line.slice(6))
      if (line.startsWith('EVIDENCE ')) invite = { ...invite, evidence: JSON.parse(line.slice(9)) }
    }
  })
  host.stderr.on('data', (chunk) => process.stderr.write(`host! ${chunk}`))

  // Wait for the invitation, then start the member on the other side.
  while (invite === undefined && host.exitCode === null) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (invite === undefined) {
    console.error('host never produced an invitation')
    process.exit(1)
  }
  const member = spawn(process.execPath, [process.argv[1], 'member'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      DESK_DEMO_HUB: invite.hub,
      DESK_DEMO_CODE: invite.code,
      DESK_DEMO_WORKDIR: workdir,
    },
  })
  member.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n').filter(Boolean)) process.stdout.write(`member ${line}\n`)
  })
  member.stderr.on('data', (chunk) => process.stderr.write(`member! ${chunk}`))
  member.on('exit', (codeNumber) => {
    // Killed by the orchestrator once the host is done; that is a clean stop.
    if (codeNumber !== 0 && codeNumber !== null) console.error(`member exited with ${codeNumber}`)
  })

  const code = await new Promise((resolve) => host.on('exit', resolve))
  member.kill()
  if (code !== 0) process.exit(code ?? 1)
  log(`PASS ${JSON.stringify(invite.evidence ?? {})}`)
}
