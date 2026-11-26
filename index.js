/**
 * Team desk: durable teams of DSH Sessions with roles, a shared task board,
 * cross-session messaging, and an optional dispatch loop.
 *
 * A member is an ordinary DSH Session that joined with an invitation code, or a
 * DSH on another account that joined this board over the network (`mode: hub` on
 * the host, `mode: member` on their machine). The plugin never owns an Agent; it
 * wakes a local member through the live `ctx.agents` registry, and a remote one
 * through a durable inbox the member polls.
 *
 * The same board is driven from two directions: the `desk_*` tools a Session
 * calls, and the browser panel, which reads `boardSnapshot()` and sends one
 * intent at a time to `boardAct()`. Both land on the functions below, so the
 * page cannot reach a state a tool would refuse.
 * @module dsh-team-desk
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHub, createMemberClient, hashToken, mintToken, tokenMatches } from './remote.js'
import { setBoardAct, setBoardSource, setMessageAction } from './bridge.js'

/** Cordis plugin name. */
export const name = 'team-desk'

/** Services used by the tools. `agentPresets` is read lazily with `ctx.get()`. */
export const inject = ['tools', 'agents']

const ROLES = ['lead', 'pm', 'dev', 'tester']

/** Lane → human label, used in messages and in the panel. */
const ROLE_LABEL = { lead: 'Lead', pm: 'PM', dev: 'Dev', tester: 'Tester' }

/**
 * One project is one requirement the team delivers. Inside it, work is grouped
 * by kind — the four a software requirement keeps producing — so the board can
 * say "front end is done, back end is blocked" instead of showing a flat list
 * of fifteen cards. `other` exists for work that does not fit (docs, ops).
 */
const GROUP_KINDS = ['clarify', 'frontend', 'backend', 'test', 'other']
const GROUP_KIND_LABEL = {
  clarify: 'Clarification',
  frontend: 'Front end',
  backend: 'Back end',
  test: 'Tests',
  other: 'Other',
}
/** The lane a group's tasks fall into unless the group or the task names one. */
const KIND_LANE = { clarify: 'pm', frontend: 'dev', backend: 'dev', test: 'tester', other: null }

/**
 * The page's own identity. The board panel is the team owner's console rather
 * than a Session: it may manage the board the way the creator may, and it has
 * no Agent, so anything addressed to it lands in `state.notices`.
 */
const CONSOLE = 'console'

/** Preset declared by this bundle for each role. */
const ROLE_PRESET = {
  lead: 'team-lead',
  pm: 'team-pm',
  dev: 'team-dev',
  tester: 'team-tester',
}

/**
 * Preset id → lane, for the presets this bundle ships. A profile that remaps a
 * role to its own preset is handled by `presetFor(team, role)`, which reads the
 * mapping frozen into the team when it was created.
 */
const PRESET_ROLE = Object.fromEntries(
  Object.entries(ROLE_PRESET).map(([role, preset]) => [preset, role]),
)

/**
 * Every member Session is started without a human watching it, and this
 * deployment's approval policy is `never`: any tool call that asks for an
 * approval is decided "rejected" in the same millisecond and the turn is
 * aborted. Bridged `workbuddy:` tools always ask, so a member that reaches for
 * one loses its whole turn. The harness tools (`read`, `grep`, `glob`, `bash`)
 * only ask when they want a sandbox escalation, which is exactly the case a
 * member should refuse anyway.
 */
const TOOL_RULE =
  'Use this Session\'s harness tools — read, grep, glob, bash — and the desk_* tools. Never call a tool whose name starts with "workbuddy:": every one of them asks for an approval that nobody will answer, the call is refused, and your whole turn is cancelled before the next step.'

const ROLE_BRIEF = {
  lead: [
    'You are the Lead of a DSH team: the person who holds the requirement, and the only member who can close a task.',
    'Take the whole project, not one ticket. Read the document or instruction you were given, restate the goal with its constraints and its out-of-scope list, then decompose it into ordered tasks with desk_task_create.',
    'When you recognise work in a conversation or a document, call desk_workbench first to see what is already on the board; then use desk_dispatch to file the new cards in one call, with key + dependsOn for their order. Do not retype a task that is already there.',
    'Once cards are on the workbench, follow-up happens there: members claim and complete them, the tester verifies, and you accept. Use desk_workbench to watch progress; only step in when a member counters a brief, declines it, or asks you a decision.',
    'Give every task a lane — lead, pm, dev, or tester — so the board routes it to the member composed with that preset, and list the dependencies that fix the sequence. A member is woken when its task is ready; you do not have to ping it.',
    'Two subagents are yours: intake reads a requirement document and returns the goal, the constraints, and what is out of scope; decompose turns that into a task graph with lanes, dependencies, and acceptance checks.',
    'You are the final acceptance. A task comes to you as "verified" only after the tester ran the check; accept it with action "accept", or reopen it with the exact gap. You never implement work yourself.',
    'A task you handed out can come back unanswered: a member counters a brief that is too wide, has no pass condition, or holds more than one turn of work, or declines it with a reason. That is the intake gate doing its job — amend the brief or route it to someone else; do not ask the member to take it anyway.',
    'Members message you when they are blocked or when a task changes shape. Answer with a decision and the constraint it implies. When only the requester can decide, use desk_ask to the owner.',
  ].join(' '),
  pm: [
    'You are the PM member of a DSH team. You plan; the Lead owns the goal and the final acceptance.',
    'Turn the Lead\'s requirements into tasks a single member can finish in one turn, each with a write scope and an acceptance command, and keep dependencies honest.',
    'A task that comes back as a counter-proposal is a task you specified badly: fix the scope or the acceptance check, do not argue with the member.',
    'Two subagents are yours: clarify runs the requirement interview when a goal is still ambiguous, plan_work turns an agreed goal into tasks.',
    'Create work with desk_task_create and set the lane so the right preset picks it up. Do not implement the work yourself.',
    'When a member needs a decision, use desk_ask; when the decision belongs to the requester, escalate to the Lead instead of guessing.',
  ].join(' '),
  dev: [
    'You are the Dev member of a DSH team.',
    'Claim a ready task with desk_task_update, implement it inside the declared scope, and run the acceptance command before submitting it.',
    'A task arrives as an offer, not an order. Read the brief before you take it: if the scope is wrong, there is no acceptance check, or it is more than one turn of work, counter it with the change you need or decline it with the reason. Taking a brief you cannot finish is worse than sending it back.',
    'Two subagents are yours: frontend builds and fixes the UI, unit_test writes and runs the tests the acceptance check names.',
    'Complete a task only with evidence in the note; that puts it in front of the tester, who verifies it in its own run. When the acceptance check fails because the task is wrong rather than the code, release it and report why through desk_send to the Lead or PM.',
  ].join(' '),
  tester: [
    'You are the Tester member of a DSH team: the independent run between the author and the Lead.',
    'Verify a task in review with action "verify": run the acceptance command yourself and read the diff, never the author claim alone.',
    'probe is your subagent for reproducing a failure and writing the missing check.',
    'Pass it with desk_task_update action "verify" and the command you ran; reject it with action "reopen" and a note that names the exact failing command and output. The Lead accepts only what you passed.',
  ].join(' '),
}

function nowIso() {
  return new Date().toISOString()
}

/**
 * Ids that end up in a durable index are 48-bit, not the 24-bit an earlier
 * build used: a team that files a few thousand cards reaches a coin-flip
 * birthday collision at 24 bits, and a collision silently overwrites an
 * existing task. `uniqueId` still retries, so the length is a backstop rather
 * than the only defence.
 */
function entityId(prefix) {
  return `${prefix}-${randomBytes(6).toString('hex')}`
}

function uniqueId(prefix, taken) {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const id = entityId(prefix)
    if (taken === undefined || !taken(id)) return id
  }
  return `${prefix}-${randomBytes(12).toString('hex')}`
}

/** Short ids for transient transport rows (never persisted as an index key). */
function shortId(prefix) {
  return `${prefix}-${randomBytes(3).toString('hex')}`
}

function inviteCode(taken) {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const code = randomBytes(3).toString('hex').toUpperCase()
    if (taken === undefined || !taken(code)) return code
  }
  return randomBytes(8).toString('hex').toUpperCase()
}

function emptyState() {
  return { version: 1, teams: {}, asks: {}, outbox: [], inbox: {}, notices: [], events: [], seq: 0 }
}

/**
 * The lifecycle a card can be in. `rejected` used to be listed here but no code
 * ever wrote it: a rejection keeps the card claimed and carries the verification
 * note, and the list offered a filter that could only ever return nothing.
 */
const TASK_STATUSES = ['open', 'proposed', 'claimed', 'review', 'verified', 'done']

/** Durable JSON state under one root directory, published atomically. */
class Store {
  constructor(root) {
    this.root = root
    this.file = path.join(root, 'state.json')
    this.loadError = null
    this.state = this.load()
  }

  load() {
    let raw
    try {
      raw = fs.readFileSync(this.file, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') this.loadError = error?.message ?? String(error)
      return emptyState()
    }
    try {
      const parsed = JSON.parse(raw)
      if (parsed && parsed.version === 1 && parsed.teams && parsed.asks && parsed.outbox) {
        // Files written before the network transport have no inbox; files
        // written before the panel could act have no notices.
        parsed.inbox ??= {}
        parsed.notices ??= []
        parsed.events ??= []
        parsed.seq ??= 0
        // Workspaces written before projects existed keep working: the team
        // gains an empty project map and every task simply has no group.
        for (const team of Object.values(parsed.teams)) {
          team.projects ??= {}
          for (const task of Object.values(team.tasks ?? {})) {
            task.projectId ??= null
            task.groupId ??= null
            task.declinedBy ??= []
          }
        }
        return parsed
      }
      this.loadError = 'state.json does not match the board schema'
    } catch (error) {
      this.loadError = error instanceof Error ? error.message : String(error)
    }
    // A damaged board must not be replaced by an empty one on the next save:
    // keep the bytes beside the file and say so, so a person can repair it.
    try {
      const backup = `${this.file}.corrupt-${Date.now()}`
      fs.writeFileSync(backup, raw)
      console.error(`[team-desk] state.json is unreadable (${this.loadError}); kept a copy at ${backup}`)
    } catch (error) {
      console.error('[team-desk] state.json is unreadable and could not be backed up:', error)
    }
    return emptyState()
  }

  save() {
    fs.mkdirSync(this.root, { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`)
    fs.renameSync(tmp, this.file)
  }
}

function memberOf(team, sessionId) {
  // The console is a manager that exists only while a page is talking to this
  // Host; it is never stored in `team.members`, so it never appears online.
  if (sessionId === CONSOLE) {
    return { sessionId: CONSOLE, name: team.owner ?? 'owner', role: 'lead', console: true, joinedAt: team.createdAt }
  }
  return team.members[sessionId]
}

/** May this identity manage the board (invite, amend, reopen, assign)? */
function isManager(team, identity) {
  if (identity === CONSOLE) return true
  const member = team.members[identity]
  return member !== undefined && (member.role === 'lead' || member.role === 'pm' || team.createdBy === identity)
}

/**
 * The preset that composes a lane for one team. The mapping is frozen into the
 * team at creation, so remapping a role in the profile cannot silently change
 * which preset an already-running team treats as its tester.
 */
function presetFor(team, role) {
  const configured = team.presets?.[role]
  if (typeof configured === 'string' && configured !== '') return configured
  return ROLE_PRESET[role] ?? null
}

/** Which lane a member occupies. The composed preset wins over the stored label. */
function laneOf(team, member) {
  const preset = typeof member.preset === 'string' && member.preset !== '' ? member.preset : null
  if (preset !== null) {
    for (const role of ROLES) {
      if (presetFor(team, role) === preset) return role
    }
    if (PRESET_ROLE[preset] !== undefined) return PRESET_ROLE[preset]
  }
  return ROLES.includes(member.role) ? member.role : 'dev'
}

/** Does this member sit in a lane, by lane name or by the preset that composed it? */
function inLane(team, member, role) {
  if (laneOf(team, member) === role) return true
  return member.role === role
}

/** How much unfinished work a member already holds, for lane routing. */
function loadOf(team, member) {
  return Object.values(team.tasks).filter(
    (task) => task.assignee === member.sessionId && task.status !== 'done',
  ).length
}

/**
 * Pick the member a task's lane points at. The task carries the preset it was
 * created for, so a team with two developers routes by preset first and only
 * then by lane name; the least loaded candidate wins.
 */
function ownerForLane(team, task) {
  const candidates = Object.values(team.members).filter((member) => {
    if (typeof task.preset === 'string' && task.preset !== '' && member.preset === task.preset) return true
    return task.lane !== null && task.lane !== undefined && inLane(team, member, task.lane)
  })
  // A member that declined this brief is not offered it a second time by the
  // board. When the whole lane has declined, the task stays unowned so a person
  // decides what to do with it instead of the board routing in a circle.
  const declined = task.declinedBy ?? []
  const willing = candidates.filter((member) => !declined.includes(member.sessionId))
  if (willing.length === 0) return undefined
  return willing.reduce((best, member) => (loadOf(team, member) < loadOf(team, best) ? member : best))
}

/** Every seat that can verify work: the tester lane, addressed by preset. */
function testerSeats(team) {
  return Object.values(team.members).filter((member) => inLane(team, member, 'tester'))
}

/** Every seat that speaks for the project: the Lead and the PM. */
function leadSeats(team) {
  return Object.values(team.members).filter((member) => {
    const lane = laneOf(team, member)
    return lane === 'lead' || lane === 'pm'
  })
}

function teamOfSession(state, sessionId) {
  if (sessionId === CONSOLE) return undefined
  for (const team of Object.values(state.teams)) {
    if (team.members[sessionId]) return team
  }
  return undefined
}

function findTask(state, taskId) {
  for (const team of Object.values(state.teams)) {
    const task = team.tasks[taskId]
    if (task) return { team, task }
  }
  return undefined
}

/** Resolve a member reference (name, `me`, or Session id) inside one team. */
function resolveMember(state, team, ref, callerSessionId) {
  if (ref === undefined || ref === null || ref === '' || ref === 'me') return memberOf(team, callerSessionId)
  const lower = String(ref).toLowerCase()
  for (const member of Object.values(team.members)) {
    if (member.name.toLowerCase() === lower || member.sessionId === ref) return member
  }
  // The owner is whoever is looking at the board, not a stored member, so a
  // member reporting back addresses "owner" and the message lands in the
  // panel's notice feed instead of failing as an unknown name.
  if (lower === 'owner' || lower === String(team.owner ?? 'owner').toLowerCase()) return memberOf(team, CONSOLE)
  return undefined
}

function depsDone(team, task) {
  return (task.deps ?? []).every((depId) => {
    const dep = team.tasks[depId]
    return dep !== undefined && dep.status === 'done'
  })
}

function blockersOf(team, task) {
  return (task.deps ?? []).filter((depId) => team.tasks[depId]?.status !== 'done')
}

/**
 * Roll a task list up into the numbers a project owner actually asks for.
 *
 * `percent` is finished work over all work, so a team that keeps adding scope
 * sees the number fall — which is the honest answer, not a bug. `blocked` and
 * `unassigned` count only unfinished tasks: a done task cannot be waiting on a
 * dependency or on a person.
 */
const PRIORITIES = ['low', 'normal', 'high', 'urgent']

/** A lane for a saved template: unknown names are refused, not stored as null. */
function templateLane(value) {
  if (value === null || value === '') return null
  const lane = normalizeLane(value)
  if (lane === undefined) throw new Error(`unknown lane "${value}"`)
  return lane
}

/** A deadline as an ISO instant, or null. A date without a time is midnight UTC. */
function normalizeDue(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw new Error('dueAt must be an ISO date string')
  const at = Date.parse(value)
  if (!Number.isFinite(at)) throw new Error(`dueAt is not a date: ${value}`)
  return new Date(at).toISOString()
}

function normalizePriority(value) {
  if (value === undefined || value === null || value === '') return 'normal'
  const clean = String(value).trim().toLowerCase()
  if (!PRIORITIES.includes(clean)) throw new Error(`unknown priority "${value}"; use ${PRIORITIES.join(', ')}`)
  return clean
}

/**
 * A link that can be attached to a card. Only real navigation targets: the same
 * rule the Markdown renderer applies, so an attachment can never be a
 * `javascript:` payload in someone else's browser.
 */
function normalizeAttachmentUrl(value) {
  const url = String(value ?? '').trim()
  if (url === '') throw new Error('an attachment needs a url')
  if (!/^https?:\/\//i.test(url)) throw new Error(`attachment url must be http(s): ${url}`)
  if (url.length > 2000) throw new Error('attachment url is too long')
  return url
}

/** Estimated effort in minutes, or null. Estimates are optional, never guessed. */
function normalizeMinutes(value, what) {
  if (value === undefined || value === null || value === '') return null
  const minutes = Number(value)
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error(`${what} must be a non-negative number of minutes`)
  return Math.round(minutes)
}

/**
 * A cancelled card stops counting. It is a flag rather than a seventh status:
 * the lifecycle a card moves through is what the gates read, and "withdrawn"
 * is not a stage of the work — it is the work being set aside, with a reason.
 */
function liveTasks(tasks) {
  return tasks.filter((task) => task.withdrawn === undefined || task.withdrawn === null)
}

function progressOf(tasks) {
  tasks = liveTasks(tasks)
  const total = tasks.length
  const open = tasks.filter((task) => task.status === 'open').length
  const proposed = tasks.filter((task) => task.status === 'proposed').length
  const claimed = tasks.filter((task) => task.status === 'claimed').length
  const review = tasks.filter((task) => task.status === 'review').length
  const verified = tasks.filter((task) => task.status === 'verified').length
  const done = tasks.filter((task) => task.status === 'done').length
  const blocked = tasks.filter(
    (task) => task.status !== 'done'
      && ((task.blockedBy?.length ?? 0) > 0 || (task.blockedGroups?.length ?? 0) > 0),
  ).length
  // Raw tasks name their holder `assignee`; a view names it `owner`. Reading
  // only one of the two made "unassigned" silently zero on one side.
  const unassigned = tasks.filter(
    (task) => task.status !== 'done' && (task.assignee ?? task.owner) == null,
  ).length
  return {
    total,
    open,
    proposed,
    claimed,
    review,
    verified,
    done,
    blocked,
    unassigned,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
  }
}

/**
 * A project's groups and the tasks inside them. Two lookups the board does on
 * every render: a group by id (scoped to its project) and the group a task is
 * in. Both tolerate pre-project workspaces, where the maps do not exist.
 */
function projectOf(team, projectId) {
  return team.projects?.[projectId]
}

function groupOf(team, groupId) {
  if (groupId === null || groupId === undefined) return undefined
  for (const project of Object.values(team.projects ?? {})) {
    const group = project.groups?.[groupId]
    if (group !== undefined) return { project, group }
  }
  return undefined
}

/**
 * A dependency between groups is satisfied when every task in the group it
 * names is done. An empty group satisfies it too: a group that promises no work
 * cannot be holding anyone up, and treating it as forever-blocked would strand
 * the chain on a typo.
 */
function groupOpenDeps(team, group) {
  return (group.deps ?? []).filter((groupId) => {
    const own = Object.values(team.tasks).filter((task) => task.groupId === groupId)
    return own.some((task) => task.status !== 'done')
  })
}

/** Everything a task waits for: its own dependencies and its group's. */
function readyToDispatch(team, task) {
  if (task.withdrawn !== undefined && task.withdrawn !== null) return false
  if (!depsDone(team, task)) return false
  const found = groupOf(team, task.groupId)
  return found === undefined || groupOpenDeps(team, found.group).length === 0
}

/**
 * Refuse a dependency graph that contains a cycle. A cycle is not a slow task:
 * `depsDone` can never become true, dispatch skips it forever, and the board
 * only says "blocked". Naming the ring turns a silent deadlock into a refusal.
 */
function assertAcyclic(tasks, what = 'task') {
  const marks = new Map()
  const visit = (id, path) => {
    const mark = marks.get(id) ?? 0
    if (mark === 2) return
    if (mark === 1) throw new Error(`${what} dependency cycle: ${[...path, id].join(' -> ')}`)
    marks.set(id, 1)
    for (const dep of tasks[id]?.deps ?? []) {
      if (tasks[dep] !== undefined) visit(dep, [...path, id])
    }
    marks.set(id, 2)
  }
  for (const id of Object.keys(tasks)) visit(id, [])
}

/** Turn a group reference into a group: id, or a kind/name inside a project. */
function resolveGroup(team, projectRef, groupRef) {
  if (groupRef === null || groupRef === undefined || groupRef === '') return undefined
  const byId = groupOf(team, groupRef)
  if (byId !== undefined) {
    // A group id is already unambiguous, but a caller that also names a
    // different project is contradicting itself. Silently re-homing the card
    // into the group's project is how work lands in the wrong project.
    if (projectRef !== null && projectRef !== undefined && projectRef !== ''
      && projectRef !== byId.project.id && projectRef !== byId.project.name) {
      throw new Error(`group "${groupRef}" belongs to project "${byId.project.name}", not "${projectRef}"`)
    }
    return byId
  }
  const projects = Object.values(team.projects ?? {}).filter(
    (project) => projectRef === null || projectRef === undefined || projectRef === ''
      || project.id === projectRef || project.name === projectRef,
  )
  const matches = []
  for (const project of projects) {
    for (const group of Object.values(project.groups ?? {})) {
      if (group.kind === groupRef || group.name === groupRef) matches.push({ project, group })
    }
  }
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) throw new Error(`"${groupRef}" matches ${matches.length} groups; pass the group id`)
  throw new Error(`unknown group "${groupRef}"`)
}

/**
 * A project by id or name. A duplicate name used to resolve to whichever
 * project happened to be first in the map, so a card could land in the wrong
 * project with no error; a name that matches twice is now refused.
 */
function resolveProject(team, ref) {
  const projects = Object.values(team.projects ?? {}).filter(
    (project) => project.id === ref || project.name === ref,
  )
  if (projects.length === 1) return projects[0]
  if (projects.length === 0) return undefined
  throw new Error(`"${ref}" matches ${projects.length} projects; pass the project id`)
}

function createProjectIn(team, { name, goal }) {
  team.projects ??= {}
  const project = {
    id: uniqueId('prj', (id) => team.projects[id] !== undefined),
    name: String(name).slice(0, 48),
    goal: String(goal ?? '').slice(0, 400),
    createdAt: nowIso(),
    groups: {},
  }
  team.projects[project.id] = project
  return project
}

function createGroupIn(team, project, { kind, name, description, lane, dependsOn }) {
  const group = {
    id: uniqueId('grp', (id) => groupOf(team, id) !== undefined),
    kind,
    name: String(name === undefined || name === '' ? GROUP_KIND_LABEL[kind] : name).slice(0, 48),
    description: String(description ?? '').slice(0, 400),
    lane: lane ?? KIND_LANE[kind] ?? null,
    deps: dependsOn ?? [],
    createdAt: nowIso(),
  }
  project.groups ??= {}
  project.groups[group.id] = group
  return group
}

// ---------------------------------------------------------------------------
// Project documents (A+B)
//
// The body is a file under <root>/docs/<projectId>/; `state.json` keeps only the
// index. A 60KB document must not turn every `store.save()` into a 60KB write,
// and must not reach the board snapshot: the panel needs to know a version
// exists, not to hold its text. Every rule below is applied in this one place,
// so the tool layer and the HTTP layer cannot drift apart.
// ---------------------------------------------------------------------------

/** Single-level file name, lowercase, always `.md`. See DOCSHARE.md §1. */
const DOC_PATH = /^[a-z][a-z0-9._-]{0,59}\.md$/
const DOC_MAX_BYTES = 65536
const DOC_QUOTA = 20
/**
 * A task thread is the audit trail of one card. Forty entries was a display
 * budget leaking into storage: a long review lost its first half silently.
 * The panel decides how much to show; the board keeps the record.
 */
const THREAD_MAX = 200

/** An error that carries its HTTP status: 400/403/404/409/413 per DOCSHARE.md §8. */
function docError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function docSeat(team, identity, toolName) {
  const member = memberOf(team, identity)
  if (member === undefined) throw docError(403, `${toolName} not allowed for a Session with no seat in this team`)
  return member
}

/** pm and lead write; dev and tester read. The console speaks as the lead. */
function assertDocWriter(team, identity, toolName) {
  const member = docSeat(team, identity, toolName)
  if (member.role !== 'lead' && member.role !== 'pm') {
    throw docError(403, `${toolName} not allowed for ${member.name}`)
  }
  return member
}

function docProject(team, projectId) {
  const project = (team.projects ?? {})[projectId]
  if (project === undefined) throw docError(404, `unknown project: ${projectId}`)
  return project
}

function docPathOf(value) {
  const docPath = typeof value === 'string' ? value : ''
  if (!DOC_PATH.test(docPath)) throw docError(400, `invalid doc path: ${docPath}`)
  return docPath
}

function docDir(store, projectId) {
  return path.join(store.root, 'docs', projectId)
}

/** The index rows a reader may see: metadata only, always by path. */
function docRows(project) {
  return Object.values(project.docs ?? {})
    .map((entry) => ({
      status: entry.status ?? 'published',
      publishedAt: entry.publishedAt ?? null,
      versions: (entry.history ?? []).length + 1,
      path: entry.path,
      revision: entry.revision,
      sha256: entry.sha256,
      bytes: entry.bytes,
      updatedAt: entry.updatedAt,
      updatedBy: entry.updatedBy,
      source: entry.source ?? 'user',
      label: entry.label ?? entry.path,
      taskId: entry.taskId ?? null,
    }))
    .sort((left, right) => left.path.localeCompare(right.path))
}

/**
 * One line per project document, for the work order. The digest covers every
 * document, not just the first three: a contract filed as `z-contract.md` (fourth
 * by path) used to change without moving the digest, so a re-dispatch was
 * suppressed and the member kept working from the old version. What is listed
 * is what actually changed since this card last saw the project.
 */
function docsDigest(team, task) {
  if (task.projectId === null || task.projectId === undefined) return null
  const project = (team.projects ?? {})[task.projectId]
  if (project === undefined) return null
  // Only published documents reach a seat: pushing a draft into a work order
  // would have the member build against a version nobody approved.
  const rows = docRows(project).filter((row) => row.status !== 'draft')
  if (rows.length === 0) return null
  const marks = task.docsSeenMap ?? {}
  const changed = rows.filter((row) => marks[row.path] !== `${row.revision}:${row.sha256}`)
  const listed = changed.length > 0 ? changed : rows.slice(0, 3)
  const lines = listed.slice(0, 5).map((row) => `Project docs: ${row.path} r${row.revision} (sha ${row.sha256.slice(0, 8)})`)
  if (listed.length > 5) lines.push(`Project docs: +${listed.length - 5} more changed`)
  const fingerprint = createHash('sha256')
    .update(rows.map((row) => `${row.path}:${row.revision}:${row.sha256}`).join('\n'))
    .digest('hex')
    .slice(0, 12)
  lines.push(`Project docs digest: ${fingerprint} (${rows.length} tracked)`)
  return lines.join('\n')
}

/** Remember exactly which version of every document this card was told about. */
function markDocsSeen(team, task) {
  if (task.projectId === null || task.projectId === undefined) return
  const project = (team.projects ?? {})[task.projectId]
  if (project === undefined) return
  task.docsSeenMap = Object.fromEntries(
    docRows(project).map((row) => [row.path, `${row.revision}:${row.sha256}`]),
  )
}

/**
 * Announce one write to the seats that own cards in this project. The notice
 * carries a version, never the text: a member learns a document moved without
 * having 60KB pushed into its inbox.
 */
function notifyDoc(store, team, project, entry, actor, verb) {
  const text = `Docs: ${project.name} ${entry.path} r${entry.revision} (sha ${entry.sha256.slice(0, 8)}, ${entry.bytes}B) ${verb} ${actor.name}`
  const seats = new Set()
  for (const task of Object.values(team.tasks)) {
    if (task.projectId !== project.id) continue
    if (typeof task.assignee !== 'string' || task.assignee === '') continue
    seats.add(task.assignee)
  }
  let sent = 0
  for (const sessionId of seats) {
    const member = memberOf(team, sessionId)
    if (member === undefined) continue
    queue(store.state, team, sessionId, envelope(team, member, text, { kind: 'notice' }))
    sent += 1
  }
  return sent
}

/**
 * Announce a write without letting the announcement undo it. The file and the
 * index row are already decided at this point: a queue failure is logged and
 * the write stands, because a convenience notice is not a reason to lose work.
 */
function docNotifySafely(store, team, project, entry, member, verb) {
  try {
    notifyDoc(store, team, project, entry, member, verb)
  } catch (error) {
    console.error('[team-desk] could not announce a document write:', error)
  }
}

/**
 * How many past versions a document keeps. Enough to answer "what did it say
 * before the last two edits" without turning the docs directory into a journal.
 */
const DOC_HISTORY = 5

/**
 * Keep the version being replaced, before it is replaced.
 *
 * The board only ever had the current bytes: `put` overwrote them and the old
 * text was gone, so "who changed the acceptance criteria, and what did it say"
 * had no answer. The copy lives next to the live file, inside the same project
 * directory, so the same symlink rules guard it.
 */
function saveDocHistory(store, project, docPath, current) {
  if (current === undefined) return []
  const dir = path.join(docDir(store, project.id), '.history')
  fs.mkdirSync(dir, { recursive: true })
  const file = `${docPath}.r${current.revision}.md`
  try {
    // The live file may be gone (a row whose bytes were lost, or a symlink
    // planted in its place). History is a convenience: failing to keep it must
    // not stop the write that repairs the document.
    fs.copyFileSync(docFilePath(store, project, docPath), path.join(dir, file))
  } catch (error) {
    console.error('[team-desk] could not keep a version of', docPath, '-', error instanceof Error ? error.message : error)
    return current.history ?? []
  }
  const row = {
    revision: current.revision,
    sha256: current.sha256,
    bytes: current.bytes,
    at: current.updatedAt ?? null,
    by: current.updatedBy ?? null,
    file,
  }
  const history = [...(current.history ?? []), row]
  // Drop the oldest copies as well as their rows, or the directory grows with
  // the index while nothing points at the files.
  while (history.length > DOC_HISTORY) {
    const dropped = history.shift()
    try {
      fs.rmSync(path.join(dir, dropped.file), { force: true })
    } catch {}
  }
  return history
}

/**
 * The one place a document body reaches disk. `meta.source` is `user` for the
 * desk_doc_put tool, `task` for an accepted task's archived evidence, and
 * `program` for anything the board writes on its own. Only the index row
 * travels in a snapshot; the body never does.
 */
function writeDoc(store, team, project, docPath, body, meta, actor) {
  const bytes = Buffer.byteLength(body, 'utf8')
  if (bytes > DOC_MAX_BYTES) throw docError(413, `doc too large: ${bytes} bytes (max ${DOC_MAX_BYTES})`)

  const docs = (project.docs ??= {})
  const current = docs[docPath]
  const currentRevision = current === undefined ? 0 : current.revision
  // An archived task output is evidence, not a scratch file: rewriting it as a
  // user document would silently erase `source: task` and its taskId, moving
  // the delivery record into "user documents". A person who wants to revise it
  // writes their own file and leaves the artifact alone.
  if (meta.source === 'user' && current !== undefined && (current.source ?? 'user') === 'task') {
    throw docError(409, `${docPath} is archived task output; write a different path, or reopen the task and let it re-archive`)
  }
  // Compare before touching the disk: a rejected write must leave the file's
  // bytes, its mtime and the index revision exactly as they were.
  if (meta.expectedRevision !== undefined && meta.expectedRevision !== null) {
    if (!Number.isInteger(meta.expectedRevision) || meta.expectedRevision < 0) {
      throw docError(400, 'expectedRevision must be a non-negative integer')
    }
    if (meta.expectedRevision !== currentRevision) {
      throw docError(409, `revision conflict: expected ${meta.expectedRevision}, current ${currentRevision}`)
    }
  }
  if (current === undefined && Object.keys(docs).length >= DOC_QUOTA) {
    throw docError(409, `doc quota exceeded: ${DOC_QUOTA} per project`)
  }

  const dir = docDir(store, project.id)
  fs.mkdirSync(dir, { recursive: true })
  // A symlinked project directory would put the file outside the board's own
  // tree while the index still claims it is inside: refuse instead. Compare
  // real paths on both sides, because the root itself may be reached through a
  // symlink (macOS `/var` → `/private/var`).
  const realBase = fs.realpathSync(path.join(store.root, 'docs'))
  if (fs.realpathSync(dir) !== path.join(realBase, project.id)) {
    throw docError(400, `doc directory escapes the docs root: ${project.id}`)
  }
  const target = path.join(dir, docPath)
  // Snap the version about to be replaced before anything touches the disk.
  const history = saveDocHistory(store, project, docPath, current)
  const tmp = `${target}.${process.pid}.tmp`
  fs.writeFileSync(tmp, body, 'utf8')
  fs.renameSync(tmp, target)
  // Hash and size come from the bytes on disk, not from the JS string: a lone
  // surrogate or a BOM would make the two disagree.
  const written = fs.readFileSync(target)
  const entry = {
    path: docPath,
    revision: currentRevision + 1,
    sha256: createHash('sha256').update(written).digest('hex'),
    bytes: written.length,
    updatedAt: nowIso(),
    updatedBy: actor.name,
    source: meta.source ?? current?.source ?? 'user',
    label: meta.label ?? current?.label ?? docPath,
    taskId: meta.taskId ?? current?.taskId ?? null,
    history,
    // A document somebody has to stand behind: user writes land as drafts, an
    // accepted task's artifact is evidence and is published by being written.
    // A draft is not pushed to the seats through the work-order digest.
    status: meta.publish === true || meta.source === 'task'
      ? 'published'
      : (current?.status ?? 'draft'),
    ...(meta.publish === true || meta.source === 'task' ? { publishedAt: nowIso(), publishedBy: actor.name } : {}),
  }
  docs[docPath] = entry
  docNotifySafely(store, team, project, entry, actor, 'by')
  store.save()
  return {
    path: entry.path, revision: entry.revision, sha256: entry.sha256, bytes: entry.bytes,
    source: entry.source, label: entry.label, taskId: entry.taskId,
  }
}

function docPut(store, team, identity, args) {
  const member = assertDocWriter(team, identity, 'desk_doc_put')
  const project = docProject(team, String(args.projectId ?? ''))
  const docPath = docPathOf(args.path)
  if (typeof args.body !== 'string') throw docError(400, 'doc body must be a string')
  return writeDoc(store, team, project, docPath, args.body,
    { source: 'user', expectedRevision: args.expectedRevision, publish: args.publish === true }, member)
}

/**
 * An accepted task leaves an artifact behind: its acceptance evidence written
 * as a project document, tagged `task` so the panel can group it apart from
 * hand-written files. A quota or size failure is reported, never allowed to undo
 * an acceptance that already happened — but it is no longer silent: the card
 * carries `archive` and the Lead is told the delivery has no artifact.
 */
function archiveTaskDoc(store, team, task, options = {}) {
  if (task.projectId === null || task.projectId === undefined) return { ok: true, skipped: 'no project' }
  const project = (team.projects ?? {})[task.projectId]
  if (project === undefined) return { ok: true, skipped: 'no project' }
  const docPath = `${task.id}.md`
  const existing = (project.docs ?? {})[docPath]
  // A user document already sitting on the artifact's name must not be
  // overwritten by the archive; that would destroy a report nobody asked to
  // replace.
  if (existing !== undefined && (existing.source !== 'task' || existing.taskId !== task.id)) {
    return { ok: false, reason: `path ${docPath} is already used by a user document` }
  }
  const lines = [
    `# ${task.title}`,
    ``,
    `- Task: ${task.id}`,
    `- Owner: ${task.assigneeName ?? 'unassigned'}`,
    `- Lane: ${task.lane ?? 'ungrouped'}`,
    `- Status: ${options.reopened === true ? 'reopened, deliverable pending re-verification' : 'accepted'}`,
    `- Completed at: ${task.acceptedAt ?? nowIso()}`,
    `- Task revision: r${task.revision}`,
  ]
  if (options.reopened === true && typeof task.reopenNote === 'string' && task.reopenNote !== '') {
    lines.push(``, `## Reopen reason`, task.reopenNote)
  }
  if (typeof task.acceptance === `string` && task.acceptance !== ``) lines.push(``, `## Acceptance`, task.acceptance)
  if (typeof task.note === `string` && task.note !== ``) lines.push(``, `## Delivery notes`, task.note)
  if (typeof task.verifyNote === `string` && task.verifyNote !== ``) lines.push(``, `## Verification record`, task.verifyNote)
  if (typeof task.acceptNote === `string` && task.acceptNote !== ``) lines.push(``, `## Acceptance note`, task.acceptNote)
  try {
    const written = writeDoc(
      store, team, project, docPath, `${lines.join('\n')}\n`,
      { source: 'task', label: task.title, taskId: task.id },
      { name: task.assigneeName ?? 'team-desk' },
    )
    task.archive = { ok: true, path: written.path, revision: written.revision, at: nowIso() }
    task.archiveError = null
    return { ok: true, path: written.path, revision: written.revision }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    task.archive = { ok: false, path: docPath, reason, at: nowIso() }
    task.archiveError = reason
    console.error('[team-desk] could not archive task output:', error)
    return { ok: false, reason }
  }
}

/**
 * Resolve one document file, refusing anything that leaves its project
 * directory. The write path already validates the directory; a read or delete
 * that trusted `path.join` could follow a file symlink planted inside a valid
 * directory and return a file from anywhere on the host.
 */
function docFilePath(store, project, docPath) {
  const dir = docDir(store, project.id)
  const target = path.join(dir, docPath)
  let stat
  try {
    stat = fs.lstatSync(target)
  } catch {
    throw docError(404, `doc not found: ${docPath}`)
  }
  if (stat.isSymbolicLink()) throw docError(400, `doc is a symlink: ${docPath}`)
  let real
  let base
  try {
    real = fs.realpathSync(target)
    base = fs.realpathSync(dir)
  } catch {
    throw docError(404, `doc not found: ${docPath}`)
  }
  if (path.dirname(real) !== base) throw docError(400, `doc escapes the project directory: ${docPath}`)
  return target
}

/** One kept version's bytes, by revision number. */
function docHistoryBody(store, project, entry, revision) {
  const row = (entry.history ?? []).find((item) => item.revision === revision)
  if (row === undefined) throw docError(404, `no revision ${revision} of ${entry.path}`)
  const file = path.join(docDir(store, project.id), '.history', row.file)
  let stat
  try {
    stat = fs.lstatSync(file)
  } catch {
    throw docError(404, `no revision ${revision} of ${entry.path}`)
  }
  if (stat.isSymbolicLink()) throw docError(400, `revision file is a symlink: ${entry.path}`)
  return fs.readFileSync(file, 'utf8')
}

function docGet(store, team, identity, args) {
  docSeat(team, identity, 'desk_doc_get')
  const project = docProject(team, String(args.projectId ?? ''))
  const docPath = docPathOf(args.path)
  const entry = (project.docs ?? {})[docPath]
  if (entry === undefined) throw docError(404, `doc not found: ${docPath}`)
  // Reading a kept version is how a person answers "what changed": the reader
  // asks for an older revision and gets exactly those bytes.
  const wantedRevision = args.revision === undefined || args.revision === null ? null : Number(args.revision)
  let body
  try {
    body = wantedRevision !== null && wantedRevision !== entry.revision
      ? docHistoryBody(store, project, entry, wantedRevision)
      : fs.readFileSync(docFilePath(store, project, docPath), 'utf8')
  } catch (error) {
    if (Number.isInteger(error?.status)) throw error
    // The index is the source of truth; a row without its file is a broken
    // document, not an empty one.
    throw docError(404, `doc not found: ${docPath}`)
  }
  const old = wantedRevision !== null && wantedRevision !== entry.revision
    ? (entry.history ?? []).find((item) => item.revision === wantedRevision)
    : null
  return {
    path: entry.path,
    revision: old === null ? entry.revision : old.revision,
    sha256: old === null ? entry.sha256 : old.sha256,
    bytes: old === null ? entry.bytes : old.bytes,
    historical: old !== null,
    source: entry.source ?? 'user', label: entry.label ?? entry.path, taskId: entry.taskId ?? null,
    status: entry.status ?? 'published',
    versions: (entry.history ?? []).length + 1,
    body,
  }
}

/** The versions a document kept, newest first. */
function docHistory(store, team, identity, args) {
  docSeat(team, identity, 'desk_doc_history')
  const project = docProject(team, String(args.projectId ?? ''))
  const docPath = docPathOf(args.path)
  const entry = (project.docs ?? {})[docPath]
  if (entry === undefined) throw docError(404, `doc not found: ${docPath}`)
  return {
    path: docPath,
    revision: entry.revision,
    status: entry.status ?? 'published',
    entries: (entry.history ?? [])
      .map((row) => ({ revision: row.revision, sha256: row.sha256, bytes: row.bytes, at: row.at, by: row.by }))
      .reverse(),
  }
}

/** Bring one kept version back, as a new revision of the same document. */
function docRestore(store, team, identity, args) {
  const member = assertDocWriter(team, identity, 'desk_doc_restore')
  const project = docProject(team, String(args.projectId ?? ''))
  const docPath = docPathOf(args.path)
  const entry = (project.docs ?? {})[docPath]
  if (entry === undefined) throw docError(404, `doc not found: ${docPath}`)
  // A task's artifact is evidence of what was accepted: rolling it back would
  // rewrite the record while the card still says done. Reopen the task and let
  // it archive again instead.
  if ((entry.source ?? 'user') === 'task') {
    throw docError(409, `${docPath} is archived task output; reopen the task and accept it again instead of restoring an older revision`)
  }
  const revision = Number(args.revision)
  if (!Number.isInteger(revision)) throw docError(400, 'revision must be an integer')
  const body = docHistoryBody(store, project, entry, revision)
  const written = writeDoc(store, team, project, docPath, body, {
    source: entry.source ?? 'user',
    label: entry.label,
    taskId: entry.taskId ?? null,
    expectedRevision: args.expectedRevision,
    publish: (entry.status ?? 'published') !== 'draft',
  }, member)
  return { ...written, restoredFrom: revision }
}

/** Approve a draft: from here it is the team's text, and the seats see it. */
function docPublish(store, team, identity, args) {
  const member = assertDocWriter(team, identity, 'desk_doc_publish')
  const project = docProject(team, String(args.projectId ?? ''))
  const docPath = docPathOf(args.path)
  const entry = (project.docs ?? {})[docPath]
  if (entry === undefined) throw docError(404, `doc not found: ${docPath}`)
  if (args.expectedRevision !== undefined && args.expectedRevision !== null
    && Number(args.expectedRevision) !== entry.revision) {
    throw docError(409, `revision conflict: expected ${args.expectedRevision}, current ${entry.revision}`)
  }
  entry.status = 'published'
  entry.publishedAt = nowIso()
  entry.publishedBy = member.name
  store.save()
  docNotifySafely(store, team, project, entry, member, 'published')
  return { path: docPath, revision: entry.revision, status: 'published' }
}

function docList(store, team, identity, args) {
  docSeat(team, identity, 'desk_doc_list')
  const project = docProject(team, String(args.projectId ?? ''))
  return { docs: docRows(project) }
}

function docDelete(store, team, identity, args) {
  const member = assertDocWriter(team, identity, 'desk_doc_delete')
  const project = docProject(team, String(args.projectId ?? ''))
  const docPath = docPathOf(args.path)
  const docs = (project.docs ??= {})
  const current = docs[docPath]
  if (current === undefined) throw docError(404, `doc not found: ${docPath}`)
  if (args.expectedRevision !== undefined && args.expectedRevision !== null) {
    if (!Number.isInteger(args.expectedRevision) || args.expectedRevision < 0) {
      throw docError(400, 'expectedRevision must be a non-negative integer')
    }
    if (args.expectedRevision !== current.revision) {
      throw docError(409, `revision conflict: expected ${args.expectedRevision}, current ${current.revision}`)
    }
  }
  try {
    fs.unlinkSync(docFilePath(store, project, docPath))
  } catch (error) {
    // A missing file behind an index row is already deleted; a symlink or an
    // escaping path is not something to clean up silently.
    if (error?.code !== 'ENOENT' && error?.status !== 404) throw error
  }
  // The kept versions go with the document: a deleted file must not leave its
  // history readable on disk under a row nobody can see.
  for (const row of current.history ?? []) {
    try {
      fs.rmSync(path.join(docDir(store, project.id), '.history', row.file), { force: true })
    } catch {}
  }
  delete docs[docPath]
  docNotifySafely(store, team, project, current, member, 'deleted by')
  store.save()
  return { path: docPath, deleted: true }
}

/** Which team owns a project id. Used by the tools, which carry no team. */
function teamOfProject(state, projectId) {
  for (const team of Object.values(state.teams)) {
    if (team.projects?.[projectId] !== undefined) return team
  }
  return undefined
}

function queue(state, team, toSessionId, text) {
  // One card, one pending notice per recipient. A member that is busy or away
  // while its task moves open → claimed → review would otherwise come back to a
  // stack of contradictory snapshots, each written against a board that no
  // longer exists; the newest one supersedes all of them. Authored messages and
  // work orders are never merged — they carry instructions, not observations.
  const incoming = parseEnvelope(text)
  if (incoming.kind === 'notice' && typeof incoming.meta.task === 'string') {
    const pending = state.outbox.find(
      (item) =>
        item.to === toSessionId &&
        item.teamId === team.id &&
        parseEnvelope(item.text).kind === 'notice' &&
        parseEnvelope(item.text).meta.task === incoming.meta.task,
    )
    if (pending !== undefined) {
      pending.text = text
      pending.createdAt = nowIso()
      return
    }
  }
  state.outbox.push({
    id: shortId('msg'),
    teamId: team.id,
    to: toSessionId,
    text,
    createdAt: nowIso(),
  })
}

const ENVELOPE = '[team-desk:v1]'

/**
 * One message as it travels: a versioned header line the member runtime can
 * parse without reading the body, then the text the member's agent reads.
 * @param meta - routing facts: kind, from, task, ask, id, revision.
 */
function envelope(team, member, text, meta = {}) {
  const header = JSON.stringify({
    team: team.id,
    kind: meta.kind ?? 'message',
    to: member.name,
    from: meta.from ?? 'board',
    ...(meta.task === undefined ? {} : { task: meta.task }),
    ...(meta.ask === undefined ? {} : { ask: meta.ask }),
    ...(meta.id === undefined ? {} : { id: meta.id }),
    ...(meta.revision === undefined ? {} : { revision: meta.revision }),
    ...(meta.informational === undefined ? {} : { informational: meta.informational }),
  })
  return `${ENVELOPE} ${header}\n${text}`
}

/**
 * Split a delivered message into its routing header and body. A message from an
 * older Host without the header is treated as a plain one, so the two halves of
 * the bundle can be upgraded one at a time.
 * @returns the kind, the parsed header, and the body the Agent should read.
 */
export function parseEnvelope(value) {
  const text = String(value ?? '')
  if (!text.startsWith(ENVELOPE)) return { kind: 'message', meta: {}, body: text }
  const end = text.indexOf('\n')
  const line = (end === -1 ? text.slice(ENVELOPE.length + 1) : text.slice(ENVELOPE.length + 1, end)).trim()
  let meta = {}
  if (line !== '') {
    try {
      const parsed = JSON.parse(line)
      if (parsed !== null && typeof parsed === 'object') meta = parsed
    } catch {
      meta = {}
    }
  }
  return {
    kind: typeof meta.kind === 'string' ? meta.kind : 'message',
    meta,
    body: end === -1 ? '' : text.slice(end + 1),
  }
}

/**
 * Why a queued message no longer applies, or null while it is still current.
 * A task message names the revision it was written against. The board keeps
 * moving while a message waits in the outbox, and a member that comes back hours
 * later must not execute the snapshot it missed — that is how a tester seat ends
 * up verifying work that was accepted long before it woke up.
 */
export function staleReason(state, item) {
  const parsed = parseEnvelope(item.text)
  if (parsed.meta.informational === true) return null
  // A report to the owner is a record of what happened, not an order to act on
  // the board: rewriting it as stale would erase the only copy of the news.
  if (item.to === CONSOLE) return null
  const taskId = parsed.meta.task
  if (typeof taskId !== 'string' || taskId === '') return null
  // Resolve the team from the message, not from the recipient: a seat that left
  // must not turn its old orders into "no longer on the board".
  const team = item.teamId === undefined ? teamOfSession(state, item.to) : state.teams[item.teamId]
  const task = team?.tasks?.[taskId]
  if (task === undefined) return 'it is no longer on the board'
  if (task.status === 'done' || task.status === 'accepted') return `it is already ${task.status}`
  const wrote = parsed.meta.revision
  if (typeof wrote === 'number' && wrote !== task.revision) {
    return `it sits at revision ${task.revision}, and this message was written at ${wrote}`
  }
  return null
}

/**
 * Does a stale message have a reader who is already looking at the board?
 *
 * An offline Member (or one on another Host) never saw the order it was sent:
 * when they return they must be told it is stale, or they would act on a brief
 * written against a board that no longer exists. A live local Agent is the
 * opposite — it is mid-turn reading the current board, so a "Do not act"
 * followup is noise: it wakes a fresh turn that only reports "already done",
 * and in a busy team those rewrites multiply into a self-feeding queue. The
 * board is the source of truth for a live reader; drop the stale copy instead.
 */
export function staleHasLiveReader(state, ctx, to) {
  if (to === CONSOLE) return false
  const member = teamOfSession(state, to)?.members[to]
  if (member?.remote === true) return false
  return ctx.agents.get(to) !== undefined
}

/**
 * The text a recipient gets in place of an order the board has moved past: the
 * same routing header, marked stale, with one instruction it can follow without
 * re-reading the brief. Shared by the live flush and the hub's inbox, because a
 * message parked for an offline seat goes stale the same way.
 */
export function staleText(item, reason) {
  const parsed = parseEnvelope(item.text)
  return `${ENVELOPE} ${JSON.stringify({ ...parsed.meta, kind: 'stale' })}\nDo not act on the earlier request for ${parsed.meta.task}: ${reason}. Read the board with desk_task_list, then wait for new work.`
}

/**
 * Deliver queued messages whose recipient Session is live, and drop them.
 * @returns how many messages reached a live Agent.
 */
function flush(ctx, state) {
  let delivered = 0
  const remaining = []
  for (const item of state.outbox) {
    // Deliver the staleness instead of the order. A message that waited for an
    // offline member is not a warrant to act: the board it was written against
    // may be gone, and saying so is cheaper than a duplicate verification.
    const stale = staleReason(state, item)
    if (stale !== null) {
      // Only an Agent that was OFFLINE when the order was written needs to be
      // told it is stale: it never saw the original and would otherwise act on
      // it when it comes back. A LIVE Agent that is mid-turn is already reading
      // the board — turning every superseded notice into "Do not act" followups
      // floods its next-turn inbox and each one costs a reply turn, which in a
      // busy team feeds itself. The board is the source of truth for a live
      // reader, so drop the stale copy instead of queuing another message.
      if (staleHasLiveReader(state, ctx, item.to)) {
        delivered += 1
        continue
      }
      item.text = staleText(item, stale)
    }
    if (item.to === CONSOLE) {
      // The page has no Agent, so anything addressed to it becomes a notice the
      // panel shows until the owner reads it. The envelope is parsed here, not
      // by the panel: a notice carries who said it and what it was, and the
      // Agent-only instructions are stripped so a person can read it.
      const parsed = parseEnvelope(item.text)
      const from = typeof parsed.meta.from === 'string' && parsed.meta.from !== '' ? parsed.meta.from : 'member'
      let body = parsed.body
      const prefix = `${from}: `
      if (body.startsWith(prefix)) body = body.slice(prefix.length)
      // The envelope body carries instructions meant for an Agent ("verify
      // with action ..."); a person reading the feed only needs the report.
      // A question arrives behind a machine header ("Ash needs a decision
      // (ask-1):"); the person reading the feed already sees who asked, so the
      // header goes with the instructions.
      const agentOnly = /^(Answer with desk_answer|Read the board with desk_task_list|Call the desk_\* tools|The tester verifies with|Accept it with|Claim it with|Claim the task|Take it with|Adopt it with|Assign it to someone else|Do not act on the earlier request|.+ needs a decision \([^)]+\):$)/
      body = body
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '' && !agentOnly.test(line))
        .join('\n')
        .trim()
      if (body === '') {
        // Nothing here was written for a person: a stale work order is a
        // delivery detail, not a report.
        delivered += 1
        continue
      }
      state.notices.unshift({
        id: item.id,
        at: nowIso(),
        teamId: item.teamId,
        from,
        kind: parsed.kind,
        text: body,
      })
      if (state.notices.length > 100) state.notices.length = 100
      delivered += 1
      continue
    }
    const team = teamOfSession(state, item.to)
    const member = team?.members[item.to]
    if (member?.remote === true) {
      // A member on another DSH has no local Agent here. Park the message in its
      // durable inbox; /poll serves it and the member acknowledges with a cursor,
      // so a member that is offline for hours still gets the order exactly once.
      state.seq = (state.seq ?? 0) + 1
      const inbox = (state.inbox[item.to] ??= [])
      inbox.push({ seq: state.seq, at: nowIso(), teamId: team.id, text: item.text })
      // 500 is a corruption backstop, not the working limit: acking prunes the
      // queue, so only a seat that never polls again can reach it.
      if (inbox.length > 500) inbox.splice(0, inbox.length - 500)
      delivered += 1
      continue
    }
    const agent = ctx.agents.get(item.to)
    if (agent === undefined) {
      remaining.push(item)
      continue
    }
    try {
      // A followup must be a complete UserMessage: DSH persists it as the
      // `user/message` event verbatim, and a stored message without a role
      // fails validation when the Session is loaded again.
      agent.followup({
        id: item.id,
        role: 'user',
        content: [{ type: 'text', text: item.text }],
        source: { kind: 'team-desk' },
      })
    } catch (error) {
      // Keep the message queued instead of dropping it: the recipient may be
      // mid-turn with another message pending, and a retry on the next flush
      // is safe because the id stays stable.
      item.lastError = error instanceof Error ? error.message : String(error)
      item.lastAttemptAt = nowIso()
      remaining.push(item)
      continue
    }
    delivered += 1
  }
  state.outbox = remaining
  return delivered
}

/**
 * The name a team gives its own member Session: the card it is working, then the
 * seat, so a sidebar of five Sessions says which work each one holds instead of
 * five similar auto-titles.
 * @param team - team the member belongs to; its name stands in before any card.
 * @param member - the seat.
 * @param task - card being handed over, when there is one.
 */
function memberTitle(team, member, task) {
  const role = member.lane ?? member.role
  const label = ROLE_LABEL[role] ?? ROLE_LABEL[member.role] ?? member.role
  return `${task === undefined ? team.name : task.title} · ${label}`
}

/**
 * Rename the Session the team started to the card it now holds. A joined
 * Session belongs to a person who named it, and a remote member has no Session
 * here, so only a staffed one is renamed; a deployment without the title
 * service keeps the Session's own title.
 * @param ctx - plugin context, read for the title service and the live Agent.
 * @param team - team the member belongs to.
 * @param member - seat whose Session is renamed.
 * @param task - card just handed over; omitted when the member is only starting.
 */
function retitleMember(ctx, team, member, task) {
  if (member.staffed !== true) return
  const titles = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : undefined
  if (titles === undefined) return
  const agent = ctx.agents.get(member.sessionId)
  if (agent === undefined) return
  try {
    titles.rename(agent.session, memberTitle(team, member, task))
  } catch (error) {
    // A name is presentation: never fail a dispatch because the title service
    // refused one (a disposed service, or a title with no visible characters).
    console.error(`[team-desk] could not name the Session of "${member.name}":`, error)
  }
}

function workOrder(team, task, member, resume = false) {
  // A brief with holes in it cannot be accepted by an agent alone: the person
  // behind the seat has to agree to work that has no stated scope or no pass
  // condition, and the order says so instead of letting the model decide.
  const missing = []
  if (task.acceptance === '') missing.push('acceptance check')
  if (task.scope.length === 0) missing.push('write scope')
  // The project's documents as a digest, not as text. Issued once per version:
  // a re-dispatch that changes nothing must not repeat the same three lines,
  // and a document that moved since the last issue must appear with its new
  // revision. `docsSeen` keeps the digest, never a body.
  const digest = docsDigest(team, task)
  const freshDigest = digest !== null && digest !== (task.docsSeen ?? null)
  if (freshDigest) {
    task.docsSeen = digest
    markDocsSeen(team, task)
  }
  const head = [
    resume ? `You still hold task ${task.id}: ${task.title}` : `Task ${task.id} is offered to you: ${task.title}`,
    task.detail === '' ? null : `Detail: ${task.detail}`,
    `Lane: ${task.lane ?? 'unspecified'}${task.preset === null || task.preset === undefined ? '' : ` (preset ${task.preset})`}`,
    ...(freshDigest ? [digest] : []),
    `Acceptance: ${task.acceptance === '' ? '(none recorded)' : task.acceptance}`,
    `Scope: ${task.scope.length === 0 ? '(unrestricted)' : task.scope.join(', ')}`,
    `Dependencies: ${task.deps.length === 0 ? 'none' : task.deps.join(', ')}`,
  ].filter((line) => line !== null)
  const tail = [
    resume
      ? 'Your earlier turn ended before this was finished. Continue it, then complete it with a note that carries the acceptance evidence. If something blocks you, release the task and report the blocker to the Lead with desk_send.'
      : task.needConfirm === true && task.confirmState !== 'approved'
        ? `Do NOT claim this brief yet: a person at the board must approve it first (decision ${task.confirmAskId ?? 'pending'}). Wait for the confirmation notice. You may still send it back with action "counter" or "decline".`
        : `Take it with desk_task_update { taskId: "${task.id}", action: "claim", expectedRevision: ${task.revision} }, work inside the scope, then complete it with a note that carries the acceptance evidence. The tester verifies it in its own run and the Lead accepts it.`,
    resume
      ? ''
      : `If the brief is wrong — scope too wide or too narrow, no way to prove it is done, more than one turn of work — do not start: send it back with action "counter" and the change you need, or "decline" with the reason you cannot take it. Both go to a person, not to a queue.`,
    missing.length === 0 || resume
      ? ''
      : `This brief has no ${missing.join(' and ')}. Do not claim it on your own judgment: ask your human whether to take it, and only then claim it with confirm: true.`,
  ].filter((line) => line !== '')
  return envelope(team, member, [...head, '', ...tail].join('\n'), {
    kind: 'work_order',
    task: task.id,
    revision: task.revision,
    from: 'board',
    // A stable id is what lets a member dedupe a redelivered order. Without
    // one, a crash between the followup and the cursor save started a second
    // turn on the same card after reconnect.
    id: `${resume ? 'resume' : 'offer'}-${task.id}-r${task.revision}`,
  })
}

/**
 * Queue work orders for ready tasks whose owner Session is live and idle.
 * @returns counts for the caller's report.
 */
function dispatch(ctx, store, onlyTeamId, claimRetryMs = 300000, confirmTimeoutMs = 86400000) {
  const { state } = store
  const now = Date.now()
  let queued = 0
  sweepExpiredConfirmations(store, ctx, confirmTimeoutMs, onlyTeamId)
  for (const team of Object.values(state.teams)) {
    if (onlyTeamId !== undefined && team.id !== onlyTeamId) continue
    for (const task of Object.values(team.tasks)) {
      // A brief answered with a counter-proposal is waiting for a person, not
      // for the board: re-issuing it would ask a question that was already asked.
      if (task.proposal !== null && task.proposal !== undefined) continue
      // A claimed task stays with its owner. It is re-issued only once the claim
      // has gone stale while the owner sits idle, which means its turn ended
      // without finishing the work. An owner that is still working is never idle.
      if (task.status !== 'open' && task.status !== 'proposed' && task.status !== 'claimed') continue
      // An expired gate just put this card back into triage. Keep it unowned
      // for a beat instead of re-asking the same person in the same pass.
      if (task.needConfirm === true && task.confirmState === 'expired'
        && task.dispatchedAt !== null && now - Date.parse(task.dispatchedAt) < 60000) continue
      if (task.assignee === null) {
        // Work addressed to a lane picks the member that preset composed. This
        // is how the Lead assigns by role, before it knows anyone's name.
        if (task.lane === null || task.lane === undefined) continue
        const routed = ownerForLane(team, task)
        if (routed === undefined) continue
        task.assignee = routed.sessionId
        task.assigneeName = routed.name
      }
      if (!readyToDispatch(team, task)) continue
      const member = memberOf(team, task.assignee)
      if (member === undefined) continue
      if (member.remote === true) {
        // Offline is fine — the order waits in the inbox. But a member that says
        // it is mid-turn must not be interrupted with a second copy of the claim.
        // The flag expires with the heartbeat: a dead process is not busy.
        if (remoteBusy(member, now)) continue
      } else {
        const agent = ctx.agents.get(task.assignee)
        if (agent === undefined || agent.status !== 'idle') continue
      }
      // A card held for a person is not re-offered every minute: the decision
      // is already in the Inbox and the member was told to wait for it.
      if (task.needConfirm === true && task.confirmState === 'pending') continue
      const staleMs = task.status === 'open' ? 60000 : claimRetryMs
      if (task.dispatchedAt !== null && now - Date.parse(task.dispatchedAt) < staleMs) continue
      task.dispatchedAt = nowIso()
      // The order moves the card from "nobody holds it" to "this member has
      // been asked": the difference is who has to act next, and the board says it.
      if (task.status === 'open') task.status = 'proposed'
      // The intake gate is a decision to the person at the panel, not to the
      // member's agent. Rejected and expired gates are re-asked on the next
      // dispatch; an approved one is spent and never asked again.
      if (task.needConfirm === true && task.confirmState !== 'approved' && task.confirmState !== 'pending') {
        const ask = createIntakeConfirm(store, team, task, member)
        task.confirmAskId = ask.id
        task.confirmState = 'pending'
        task.confirmAskedAt = nowIso()
      }
      queue(state, team, task.assignee, workOrder(team, task, member, task.status === 'claimed'))
      retitleMember(ctx, team, member, task)
      queued += 1
    }
  }
  if (queued > 0) store.save()
  const delivered = flush(ctx, state)
  if (delivered > 0) store.save()
  return { queued, delivered }
}

/** A remote member counts as present only while its heartbeat is fresh. */
export const PRESENCE_TTL_MS = 60000

export function remoteOnline(member, now = Date.now()) {
  const seen = Date.parse(member.lastSeenAt ?? '')
  return Number.isFinite(seen) && now - seen < PRESENCE_TTL_MS
}

/**
 * Is a remote member really mid-turn? `busy` is written by a heartbeat, so it
 * is only as true as the last heartbeat: a member that crashed while busy would
 * otherwise block its whole lane forever, because dispatch skips a busy seat and
 * nothing ever clears the flag.
 */
export function remoteBusy(member, now = Date.now()) {
  return member.busy === true && remoteOnline(member, now)
}

/** One member as the tools report it: composition, origin, and live state. */
function memberView(ctx, member) {
  const remote = member.remote === true
  const staffed = member.staffed === true
  const online = remote
    ? remoteOnline(member)
    : ctx.agents.get(member.sessionId) !== undefined
  return {
    name: member.name,
    role: member.role,
    lane: member.lane ?? member.role,
    preset: member.preset ?? null,
    origin: staffed ? 'staffed' : 'joined',
    remote,
    online,
    // A joined seat lives in a Session the team does not own. When that Session
    // is closed nothing on the board can reopen it, so "offline" is not the
    // whole story: the fix is on the person (open it, or re-staff the seat), and
    // the roster says so before a sender has to discover it by trial.
    needsSession: !online && !staffed && !remote,
  }
}

function taskView(state, task) {
  const { team } = findTask(state, task.id) ?? {}
  const blockedBy = team === undefined ? [] : blockersOf(team, task)
  const blockedGroups = (() => {
    const found = groupOf(team, task.groupId)
    if (found === undefined) return []
    return groupOpenDeps(team, found.group).map((groupId) => {
      const dep = groupOf(team, groupId)
      return { id: groupId, name: dep?.group.name ?? groupId, kind: dep?.group.kind ?? null }
    })
  })()
  return {
    id: task.id,
    team: team?.id,
    title: task.title,
    status: task.status,
    owner: task.assigneeName,
    lane: task.lane ?? null,
    preset: task.preset ?? null,
    revision: task.revision,
    // Planning facts, so the queue can sort by urgency and the dashboard can say
    // who is late instead of leaving that to a message somebody might send.
    priority: task.priority ?? 'normal',
    dueAt: task.dueAt ?? null,
    estimateMinutes: task.estimateMinutes ?? null,
    workedMinutes: task.workedMinutes ?? 0,
    withdrawn: task.withdrawn ?? null,
    attachments: task.attachments ?? [],
    parentId: task.parentId ?? null,
    parentTitle: task.parentId === null || task.parentId === undefined || team === undefined
      ? null
      : team.tasks[task.parentId]?.title ?? null,
    // What this card is made of, so a parent shows its own progress instead of
    // hiding five open children behind one "claimed" status.
    subtasks: (() => {
      if (team === undefined) return { total: 0, done: 0 }
      const children = Object.values(team.tasks).filter((other) => other.parentId === task.id)
      return { total: children.length, done: children.filter((other) => other.status === 'done').length }
    })(),
    overdue: task.dueAt !== null && task.dueAt !== undefined
      && task.status !== 'done'
      && Date.parse(task.dueAt) < Date.now(),
    // Downstream: the cards this one is holding up. The board only ever showed
    // the upstream side, so a blocker that stopped three cards looked identical
    // to one that stopped nothing.
    blocks: (team === undefined ? [] : Object.values(team.tasks))
      .filter((other) => (other.deps ?? []).includes(task.id) && other.status !== 'done')
      .map((other) => other.id),
    // How long this card has been stuck: the moment its last unfinished blocker
    // moved. The board never recorded when a card became blocked, so this is the
    // honest approximation rather than a number invented at read time.
    blockedSince: (() => {
      if (team === undefined) return null
      const waiting = blockersOf(team, task)
      if (waiting.length === 0) return null
      const stamps = waiting
        .map((id) => Date.parse(team.tasks[id]?.updatedAt ?? ''))
        .filter((at) => Number.isFinite(at))
      if (stamps.length === 0) return task.updatedAt ?? null
      return new Date(Math.max(...stamps)).toISOString()
    })(),
    blockedBy,
    // Whether the card is waiting on something else right now. Only the agent
    // digest had this, so the panel could not offer a blocked filter or put
    // blocked work on the attention list: the fact existed, the page did not.
    blocked: blockedBy.length > 0 || blockedGroups.length > 0,
    acceptance: task.acceptance,
    // The brief itself, not only its pass condition. Without it a member working
    // from the panel saw "what proves this is done" but never "what to do", and
    // an owner reading their own card could not check the wording it was issued
    // with.
    detail: task.detail ?? '',
    scope: task.scope ?? [],
    // A brief can be answered before it is worked: the counter-proposal and the
    // intake decision travel with the task, so the board shows who stopped and
    // why without anyone re-reading the inbox.
    proposal: task.proposal ?? null,
    intake: task.intake ?? null,
    // Human intake gate, mirrored into the panel so a card shows that an agent
    // is waiting on a person instead of looking merely unclaimed.
    needConfirm: task.needConfirm === true,
    confirmState: task.confirmState ?? 'none',
    confirmAskId: task.confirmAskId ?? null,
    confirmAnswer: task.confirmAnswer ?? '',
    confirmedBy: task.confirmedBy ?? null,
    confirmedAt: task.confirmedAt ?? null,
    // A brief that cannot be proven done at intake is visible as such, instead
    // of only surfacing when a member tries to claim it.
    needsBrief: (task.acceptance ?? '') === '' || (task.scope ?? []).length === 0,
    // Whether the accepted card left an artifact, and why not. A delivery with
    // no document is a fact the panel must show, not a line in the hub log.
    archive: task.archive ?? null,
    archiveError: task.archiveError ?? null,
    threadLength: (task.thread ?? []).length,
    // Where the card sits in the project tree. A workspace written before
    // projects existed reports nulls, and the panel groups it as unplaced.
    projectId: task.projectId ?? null,
    groupId: task.groupId ?? null,
    groupKind: groupOf(team, task.groupId)?.group.kind ?? null,
    groupName: groupOf(team, task.groupId)?.group.name ?? null,
    blockedGroups,
  }
}

/**
 * One project as the panel draws it: the groups with their own progress, and
 * which groups are still holding them up. Percent is finished cards over all
 * cards in the project, so adding a group moves it too.
 */
function projectView(team, project) {
  const tasks = Object.values(team.tasks).filter((task) => task.projectId === project.id)
  const done = tasks.filter((task) => task.status === 'done').length
  const groups = Object.values(project.groups ?? {}).map((group) => {
    const own = tasks.filter((task) => task.groupId === group.id)
    const finished = own.filter((task) => task.status === 'done').length
    return {
      id: group.id,
      name: group.name,
      kind: group.kind,
      kindLabel: GROUP_KIND_LABEL[group.kind] ?? group.kind,
      description: group.description ?? '',
      lane: group.lane ?? null,
      deps: group.deps ?? [],
      createdAt: group.createdAt ?? null,
      tasks: own.length,
      done: finished,
      percent: own.length === 0 ? 0 : Math.round((finished / own.length) * 100),
      waitingOn: groupOpenDeps(team, group).map((groupId) => ({
        id: groupId,
        name: groupOf(team, groupId)?.group.name ?? groupId,
      })),
    }
  })
  return {
    id: project.id,
    name: project.name,
    goal: project.goal ?? '',
    createdAt: project.createdAt ?? null,
    groups,
    // The panel draws a read-only document page from this: path, revision and
    // the first 8 hex of the hash are enough to tell two versions apart; the
    // text itself never travels in a snapshot.
    docs: docRows(project),
    tasks: tasks.length,
    done,
    percent: tasks.length === 0 ? 0 : Math.round((done / tasks.length) * 100),
  }
}

function requireCaller(exec) {
  const agent = exec.agent
  if (agent === undefined) throw new Error('team-desk tools require an agent Session')
  return String(agent.session.id)
}

function requireTeam(state, teamId, sessionId) {
  const team = state.teams[teamId]
  if (team === undefined) throw new Error(`unknown team "${teamId}"`)
  if (sessionId !== CONSOLE && team.members[sessionId] === undefined) {
    throw new Error(`this Session is not a member of ${teamId}`)
  }
  return team
}

/**
 * The team a planning call is about, and the identity it acts as. Management is
 * a property of a seat: the board panel is the owner's console, but a Session
 * with no seat in the team is not the owner just because it can name the id.
 * A seatless window may read a board (`desk_workbench`), never write to one.
 */
function managedTeam(state, teamId, sessionId, refusal) {
  const own = teamOfSession(state, sessionId)
  const team = teamId === undefined ? own : state.teams[teamId]
  if (team === undefined) {
    throw new Error(teamId === undefined
      ? 'this Session is not a member of any team'
      : `unknown team "${teamId}"`)
  }
  if (own === undefined || team.members[sessionId] === undefined) {
    throw new Error(`${refusal} — this Session has no seat in ${team.id}; join the team, or manage it from the board panel`)
  }
  if (!isManager(team, sessionId)) throw new Error(refusal)
  return { team, identity: sessionId }
}

function text(value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

/**
 * The workbench as an agent needs to see it: where work lives, who can own it,
 * and what is already on the board. This is deliberately narrower than the
 * panel snapshot — no session ids, envelopes or timelines — so a Lead can read
 * it before deciding whether a recognised task is new work or a duplicate.
 * Works on both the host snapshot and the narrower member snapshot.
 */
function workbenchDigest(snapshot, options = {}) {
  const teamId = typeof options.teamId === 'string' && options.teamId !== '' ? options.teamId : null
  const projectRef = typeof options.project === 'string' && options.project !== '' ? options.project : null
  const teams = (snapshot?.teams ?? [])
    .filter((team) => teamId === null || team.id === teamId)
    .map((team) => {
      const tasks = team.tasks ?? []
      const lanes = {}
      for (const member of team.members ?? []) {
        const lane = member.lane ?? member.role ?? 'other'
        if (lanes[lane] === undefined) lanes[lane] = []
        lanes[lane].push(member.name)
      }
      const projects = (team.projects ?? [])
        .filter((project) => projectRef === null || project.id === projectRef || project.name === projectRef)
        .map((project) => ({
          id: project.id,
          name: project.name,
          percent: project.percent ?? 0,
          groups: (project.groups ?? []).map((group) => ({
            id: group.id,
            name: group.name || group.kind,
            kind: group.kind,
            lane: group.lane ?? KIND_LANE[group.kind] ?? null,
            deps: group.deps ?? [],
            percent: group.percent ?? 0,
          })),
        }))
      const inProject = projectRef === null
        ? null
        : new Set(projects.map((project) => project.id))
      return {
        id: team.id,
        name: team.name,
        goal: team.goal ?? '',
        owner: team.owner ?? null,
        progress: team.progress ?? null,
        lanes,
        projects,
        tasks: tasks
          .filter((task) => inProject === null || inProject.has(task.projectId))
          .map((task) => ({
            id: task.id,
            title: task.title,
            status: task.status,
            lane: task.lane ?? null,
            owner: task.owner ?? task.assigneeName ?? null,
            project: task.projectId ?? null,
            group: task.groupId ?? null,
            acceptance: task.acceptance ?? '',
            deps: task.deps ?? [],
            blocked: (task.blockedBy?.length ?? 0) > 0 || (task.blockedGroups?.length ?? 0) > 0,
            // The rollup below reads this to leave withdrawn cards out; dropping
            // the field here made "withdrawn" invisible to the count.
            withdrawn: task.withdrawn ?? null,
            // The plan travels with the card here too. A Lead reads this digest to
            // decide what to file next, and "this one is already late" or "this one
            // is holding three cards up" is exactly what that decision needs —
            // the panel had it, the agent did not.
            priority: task.priority ?? 'normal',
            ...(task.dueAt === undefined || task.dueAt === null ? {} : { dueAt: task.dueAt, overdue: task.overdue === true }),
            ...(task.estimateMinutes === null || task.estimateMinutes === undefined
              ? {}
              : { estimateMinutes: task.estimateMinutes, workedMinutes: task.workedMinutes ?? 0 }),
            ...(task.subtasks === undefined || task.subtasks.total === 0 ? {} : { subtasks: task.subtasks }),
            ...(task.parentId === undefined || task.parentId === null ? {} : { parent: task.parentId }),
            ...((task.blocks ?? []).length === 0 ? {} : { blocks: task.blocks.length }),
            ...((task.blockedBy ?? []).length === 0 ? {} : { waitsOn: task.blockedBy.length }),
            ...((task.attachments ?? []).length === 0 ? {} : { attachments: task.attachments.length }),
          })),
      }
    })
  const all = teams.flatMap((team) => team.tasks)
  const roll = progressOf(all)
  const counts = {
    teams: teams.length,
    projects: teams.reduce((sum, team) => sum + team.projects.length, 0),
    tasks: all.length,
  }
  // One rollup, one set of statuses. The digest used to carry its own loop over
  // a hard-coded list (including `rejected`, which nothing wrote) that would
  // drift the moment a state changed.
  for (const status of TASK_STATUSES) counts[status] = roll[status]
  counts.blocked = all.filter((task) => task.blocked === true).length
  return {
    kind: 'workbench',
    at: snapshot?.now ?? null,
    teams,
    counts,
    next: all.length === 0
      ? 'The workbench is empty. Use desk_dispatch to file the tasks you recognised, or desk_create to open a team first.'
      : 'Place new cards with desk_dispatch: name a project or group so they inherit its lane, and use key + dependsOn to order them. Follow-up (claim, verify, accept) happens on the board.',
  }
}

/**
 * Decide which identity may write to a team from an agent Session. Writing is a
 * seat's right: a Session that belongs to no team cannot borrow the console's
 * authority by naming a team id. Reading a named board stays open (a Lead can
 * look before joining); changing one requires a seat.
 */
function dispatchIdentity(state, team, sessionId) {
  const own = teamOfSession(state, sessionId)
  if (own === undefined || team.members[sessionId] === undefined) {
    throw new Error(`this Session has no seat in ${team.id}; join the team, or file work from the board panel`)
  }
  if (!isManager(team, sessionId)) {
    throw new Error('only the Lead, the PM, or the team creator can dispatch tasks to the workbench')
  }
  return sessionId
}

/**
 * Commit a batch of recognised tasks atomically. Cards are drafted against a
 * copy of the team so a bad dependency or group leaves the board untouched.
 */
function dispatchTasks(state, team, items, identity) {
  const keys = new Set()
  for (const item of items) {
    const key = item.key ?? ''
    if (key !== '' && keys.has(key)) throw new Error(`duplicate task key "${key}"`)
    if (typeof item.title !== 'string' || item.title.trim() === '') {
      throw new Error(`task "${key || item.title}" has no title`)
    }
    if (key !== '') keys.add(key)
  }
  const draft = structuredClone(team)
  const drafts = []
  for (const [index, item] of items.entries()) {
    const task = createTaskIn(state, draft, {
      ...item,
      key: undefined,
      dependsOn: [],
      projectId: item.project,
    }, identity)
    drafts.push({ key: item.key ?? `t${index + 1}`, task })
  }
  const byKey = new Map(drafts.map((entry) => [entry.key, entry.task]))
  for (const [index, item] of items.entries()) {
    const key = item.key ?? `t${index + 1}`
    byKey.get(key).deps = (item.dependsOn ?? []).map((dep) => {
      if (byKey.has(dep)) return byKey.get(dep).id
      if (draft.tasks[dep] !== undefined) return dep
      throw new Error(`task "${key}" depends on unknown task "${dep}"`)
    })
  }
  assertAcyclic(draft.tasks)
  for (const { task } of drafts) team.tasks[task.id] = task
  return drafts
}

/**
 * Pull a task list out of an assistant message for the one-click decompose
 * button. The agent's plans are written as markdown checklists or bullets, so
 * those are the sentences worth filing; a free-form message falls back to one
 * card carrying the whole text. This is deliberately a text parse, not an LLM
 * call — the button files what the message already says, it does not invent
 * work.
 */
function parseTasksFromText(text) {
  if (typeof text !== 'string' || text.trim() === '') return []
  const lines = text.split(/\r?\n/)
  const items = []
  const seen = new Set()
  const clean = (value) => value.replace(/\*\*/g, ``).replace(/`/g, ``).replace(/^\s*#[1-6]\s*/, ``).trim()
  const push = (value) => {
    const title = clean(value)
    if (title.length < 4 || seen.has(title)) return
    seen.add(title)
    items.push({ title: title.slice(0, 140) })
  }
  for (const raw of lines) {
    const line = raw.trim()
    let match = line.match(/^(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+(.+)$/)
    if (match !== null) {
      push(match[1])
      continue
    }
    match = line.match(/^(?:[-*+]|\d+[.)])\s+(.+)$/)
    if (match !== null) push(match[1])
  }
  if (items.length > 0) return items
  const first = lines.map((line) => line.trim()).find((line) => line !== ``)
  return [{ title: clean(first ?? `Untitled task`).slice(0, 140) || `Untitled task`, detail: text.slice(0, 4000) }]
}

/**
 * Apply one task mutation for a member identity: a local Session id, or the
 * member key a remote member was issued at join. Both the tools and the hub
 * call this, so the rules cannot drift between where they are enforced.
 */
function taskAction(store, ctx, identity, args) {
  const found = findTask(store.state, args.taskId)
  if (found === undefined) throw new Error(`unknown task "${args.taskId}"`)
  const { team, task } = found
  requireTeam(store.state, team.id, identity)
  const member = memberOf(team, identity)
  if (member === undefined) throw new Error('this member is not part of the task team')
  // A supplied revision is compared before anything changes, which makes the
  // write compare-and-swap: a stale snapshot is refused instead of overwriting
  // newer work. Omitting it stays allowed, because the panel's own re-route
  // control and a bulk fix do not always hold one — the state guards below are
  // what keeps those writes honest.
  if (args.expectedRevision !== undefined && args.expectedRevision !== null) {
    if (!Number.isInteger(args.expectedRevision) || args.expectedRevision < 0) {
      throw new Error('expectedRevision must be a non-negative integer')
    }
    if (args.expectedRevision !== task.revision) {
      throw new Error(`stale revision: task is at ${task.revision}, not ${args.expectedRevision}. Read it again with desk_task_list (or reopen the card on the board) and repeat the change against revision ${task.revision}`)
    }
  }
  const owns = task.assignee === identity
  const manager = isManager(team, identity)
  const testers = testerSeats(team)
  // The lane is what a member is, not what it is called: a seat composed with
  // the tester preset verifies, whatever its label in this team.
  const isTester = identity !== CONSOLE && inLane(team, member, 'tester')
  const actorName = identity === CONSOLE ? team.owner ?? 'owner' : member.name
  const told = new Set()
  let reopenArchived = false
  const tell = (target, body, extra = {}) => {
    if (target === identity || target === undefined || target === null) return
    // A seat can be both an assignee and a lead seat — the PM who owns the task,
    // for one — and one action must not deliver the same notice to it twice.
    if (told.has(target)) return
    told.add(target)
    const seat = memberOf(team, target) ?? { name: 'member' }
    // The revision is read here, after the caller bumped it, so a notice states
    // the exact board state it was written against. A recipient that comes back
    // hours later can compare instead of acting on a snapshot that is gone.
    queue(store.state, team, target, envelope(team, seat, body, {
      kind: 'notice',
      task: task.id,
      revision: task.revision,
      from: actorName,
      // Every action bumps the revision, so this id names one notice to one
      // seat. A redelivered copy is dropped instead of starting another turn.
      id: `notice-${task.id}-r${task.revision}-${target}`,
      ...extra,
    }))
  }
  switch (args.action) {
    case 'claim': {
      if (identity === CONSOLE) throw new Error('the console assigns work; a member claims it')
      if (task.status !== 'open' && task.status !== 'proposed') throw new Error(`cannot claim a task in state "${task.status}"`)
      if (!depsDone(team, task)) throw new Error(`task waits for ${blockersOf(team, task).join(', ')}`)
      if (task.assignee !== null && !owns) throw new Error(`task is owned by ${task.assigneeName}`)
      // Taking this brief is a judgment, not a formality. When it has no scope or
      // no pass condition, the seat's agent must not decide on its own that the
      // work is reasonable: it confirms with the person behind the seat first.
      const missing = []
      if (task.acceptance === '') missing.push('acceptance check')
      if (task.scope.length === 0) missing.push('write scope')
      if (missing.length > 0 && args.confirm !== true) {
        throw new Error(`this brief has no ${missing.join(' and ')}: ask your human whether to take it, then claim it with confirm: true — or send it back with action "counter"`)
      }
      // Human intake gate. The brief was routed to a person at the panel, not
      // to this agent: an unconfirmed claim would be the AI answering its own
      // confirmation question. counter/decline stay legal — a member can still
      // send a bad brief back before anyone approves it.
      if (task.needConfirm === true && task.confirmState !== 'approved') {
        throw new Error(`this brief is waiting for human confirmation (${task.confirmAskId ?? 'not yet requested'}). Do not start work: the person at the board must approve it in the Inbox first. You may still counter a bad brief or decline it.`)
      }
      task.assignee = identity
      task.assigneeName = member.name
      task.status = 'claimed'
      task.intake = { decision: 'accepted', by: member.name, at: nowIso(), confirmed: missing.length > 0 }
      break
    }
    case 'counter': {
      if (identity === CONSOLE) throw new Error('a member answers a brief; the console amends it with "amend"')
      if (task.status !== 'proposed') throw new Error(`cannot counter a task in state "${task.status}"`)
      if (!owns) throw new Error('only the member this brief was offered to can answer it; a manager changes it with "amend"')
      if (task.proposal !== null && task.proposal !== undefined) {
        throw new Error('this brief already has a counter-proposal waiting for an answer')
      }
      const reason = String(args.note ?? '').trim()
      if (reason === '') throw new Error('a counter-proposal needs a reason: name what is wrong with the brief')
      task.proposal = {
        by: member.name,
        at: nowIso(),
        reason,
        scope: Array.isArray(args.scope) ? args.scope : null,
        acceptance: typeof args.acceptance === 'string' && args.acceptance !== '' ? args.acceptance : null,
      }
      // The card stays in "awaiting intake" and stops being re-issued: the next
      // move belongs to the Lead, and dispatch must not talk over that.
      task.dispatchedAt = null
      closeIntakeAsk(store, task, `Member ${member.name} countered: ${reason}`)
      break
    }
    case 'decline': {
      if (identity === CONSOLE) throw new Error('the console withdraws work with "assign", not "decline"')
      if (task.status !== 'proposed') throw new Error(`cannot decline a task in state "${task.status}"`)
      if (!owns) throw new Error('only the member this brief was offered to can decline it')
      const reason = String(args.note ?? '').trim()
      if (reason === '') throw new Error('declining needs a reason: the Lead cannot reassign work nobody explains')
      // The board will not offer it to this member again; a person routes it.
      task.declinedBy = [...(task.declinedBy ?? []), identity]
      task.intake = { decision: 'declined', by: member.name, at: nowIso(), reason }
      task.status = 'open'
      task.assignee = null
      task.assigneeName = null
      task.dispatchedAt = null
      closeIntakeAsk(store, task, `Member ${member.name} declined: ${reason}`)
      break
    }
    case 'assign': {
      if (!manager) throw new Error('only the Lead, the PM, the team creator, or the board console can assign work')
      if (task.status === 'done') throw new Error('cannot reassign a completed task; create a follow-up instead')
      if (task.status === 'review') throw new Error('this task is waiting for acceptance; reopen it before reassigning')
      if (task.status === 'verified') throw new Error('the tester verified this task; accept it or reopen it before reassigning')
      const target = args.assignee === null || args.assignee === undefined || args.assignee === ''
        ? undefined
        : resolveMember(store.state, team, args.assignee, identity)
      if (args.assignee !== null && args.assignee !== undefined && args.assignee !== '' && target === undefined) {
        throw new Error(`unknown member "${args.assignee}"`)
      }
      // A member that refused this brief is not offered it again by the board,
      // but a person may still route it back deliberately. Assigning clears the
      // refusal so the board's promise ("not offered again") stays true.
      if (target !== undefined) {
        task.declinedBy = (task.declinedBy ?? []).filter((id) => id !== target.sessionId)
      }
      task.assignee = target?.sessionId ?? null
      task.assigneeName = target?.name ?? null
      if (target !== undefined) {
        task.lane = laneOf(team, target)
        task.preset = presetFor(team, task.lane)
      }
      task.status = 'open'
      task.dispatchedAt = null
      task.proposal = null
      task.verifiedAt = null
      task.verifiedBy = null
      task.verifyNote = ''
      break
    }
    case 'complete': {
      // The author submits. A manager may not submit on the author's behalf:
      // that would let one person both do the work and hand it to the tester as
      // if a second pair of hands had finished it, collapsing the author's own
      // report into the Lead's.
      if (!owns) throw new Error('only the task owner can complete it')
      if (task.status !== 'claimed') throw new Error(`cannot complete a task in state "${task.status}"`)
      // Work is not done when its owner says so. It goes to the tester, then to
      // the Lead: the author's report is what both read before deciding.
      task.status = 'review'
      task.note = args.note ?? ''
      task.submittedAt = nowIso()
      task.verifiedAt = null
      task.verifyNote = ''
      break
    }
    case 'verify': {
      if (owns) throw new Error('a task cannot be verified by the member who did it')
      if (task.status !== 'review') throw new Error(`cannot verify a task in state "${task.status}"`)
      // The tester is the gate. Only when the team has no tester seat at all —
      // or the task is the tester's own work — does a manager stand in for it.
      const fallback = manager && (task.lane === 'tester' || testers.length === 0)
      if (!isTester && !fallback) {
        throw new Error(`only the Tester seat (preset "${presetFor(team, 'tester')}") can verify this task`)
      }
      task.status = 'verified'
      task.verifyNote = args.note ?? ''
      task.verifiedAt = nowIso()
      task.verifiedBy = identity
      break
    }
    case 'accept': {
      if (!manager) throw new Error('only the Lead, the PM, the team creator, or the board owner can accept work')
      if (task.status === 'review' && testers.length > 0) {
        throw new Error(`the Tester has not verified this task yet; the Tester seat must use action "verify" first`)
      }
      // The gate is self-certification, not authorship. Verify already refuses
      // the author, so once someone else has verified this card the author may
      // close it: otherwise a Lead who did the work and is also the only
      // manager can neither verify nor accept, and the card deadlocks.
      const independentlyVerified = task.status === 'verified' && task.verifiedBy && task.verifiedBy !== task.assignee
      if (owns && identity !== CONSOLE && !independentlyVerified) throw new Error('the member who did the work cannot accept it')
      if (task.status !== 'review' && task.status !== 'verified') {
        throw new Error(`cannot accept a task in state "${task.status}"`)
      }
      const openChildren = Object.values(team.tasks).filter(
        (other) => other.parentId === task.id && other.status !== 'done'
          && (other.withdrawn === undefined || other.withdrawn === null),
      )
      if (openChildren.length > 0) {
        throw new Error(`this card still has ${openChildren.length} open subtask(s): ${openChildren.map((other) => other.id).join(', ')}`)
      }
      task.status = 'done'
      task.acceptNote = args.note ?? ''
      task.acceptedAt = nowIso()
      break
    }
    case 'release': {
      if (!owns && !manager) throw new Error('only the task owner, the Lead, or the PM can release it')
      // Release means "I am handing this back", not "this decision does not
      // count". Once work is submitted or verified, the answer is reopen: that
      // keeps the verification/acceptance history visible instead of silently
      // discarding a verification while the card returns to the open queue.
      if (task.status === 'review' || task.status === 'verified' || task.status === 'done') {
        throw new Error(`cannot release a task in state "${task.status}"; reopen it with the reason instead`)
      }
      task.status = 'open'
      task.assignee = null
      task.assigneeName = null
      task.dispatchedAt = null
      task.proposal = null
      // A card back in the open queue has no verdict: leaving `verifiedBy` and
      // the verification note on it made the audit view claim a gate that no
      // longer applied, and the next reader could not tell it from a verified
      // card.
      task.verifiedAt = null
      task.verifiedBy = null
      task.verifyNote = ''
      task.note = args.note ?? task.note
      break
    }
    case 'reopen': {
      const reviewer = manager || isTester
      if (!reviewer) throw new Error('only the Tester, the Lead, the PM, or the team creator can reopen a task')
      if (task.status !== 'review' && task.status !== 'verified' && task.status !== 'done') {
        throw new Error(`cannot reopen a task in state "${task.status}"`)
      }
      // Stage-aware, as the state machine documents it: a rejection at the
      // verification gate (`review`) sends the card back to the open queue,
      // while a rejection at the Lead's gate (`verified`) keeps the owner — the
      // work exists and only the last mile does not. A card that was already
      // accepted (`done`) is a rejected delivery, so it returns to the queue for
      // re-triage.
      const wasDone = task.status === 'done'
      task.status = task.status === 'verified' ? 'claimed' : 'open'
      task.note = args.note ?? ''
      task.reopenNote = args.note ?? ''
      task.verifiedAt = null
      task.verifiedBy = null
      task.verifyNote = ''
      task.acceptedAt = null
      task.dispatchedAt = null
      // The artifact written at acceptance still says "accepted". Mark it as
      // reopened at the same path, so the project never shows a delivered
      // document for a card that is back in someone's hands. Done after the
      // revision bump, so the mark names the revision it belongs to.
      if (wasDone) reopenArchived = true
      break
    }
    case 'amend': {
      if (!manager) throw new Error('only the Lead, the PM, or the team creator can amend a task')
      if (task.status === 'done') throw new Error('cannot amend a completed task; create a follow-up instead')
      if (task.status === 'review') throw new Error('this task is waiting for acceptance; reopen it before amending')
      if (task.status === 'verified') throw new Error('the tester verified this task; accept it or reopen it before amending')
      if (args.title !== undefined) task.title = args.title
      if (args.detail !== undefined) task.detail = args.detail
      if (args.acceptance !== undefined) task.acceptance = args.acceptance
      if (args.scope !== undefined) task.scope = args.scope
      if (args.priority !== undefined) task.priority = normalizePriority(args.priority)
      if (args.dueAt !== undefined) task.dueAt = normalizeDue(args.dueAt)
      if (args.estimateMinutes !== undefined) task.estimateMinutes = normalizeMinutes(args.estimateMinutes, 'estimateMinutes')
      if (args.lane !== undefined && args.lane !== null && args.lane !== '') {
        const lane = normalizeLane(args.lane)
        if (lane === undefined) throw new Error(`unknown lane "${args.lane}"`)
        task.lane = lane
        task.preset = presetFor(team, lane)
      }
      // A card filed in the wrong project or group used to be stuck forever:
      // amend had no way to move it, and there was no delete. Re-homing is a
      // normal part of a plan changing shape, so it is a first-class amend.
      if (args.project !== undefined || args.projectId !== undefined || args.group !== undefined || args.groupId !== undefined) {
        const nextProjectRef = args.projectId ?? args.project
        const nextGroupRef = args.groupId ?? args.group
        const found = resolveGroup(team, nextProjectRef, nextGroupRef)
        if (found !== undefined) {
          task.projectId = found.project.id
          task.groupId = found.group === null ? null : found.group.id
          if (task.lane === null && found.group !== null) task.lane = found.group.lane ?? KIND_LANE[found.group.kind] ?? null
        } else if (nextProjectRef !== undefined && nextProjectRef !== null && nextProjectRef !== '') {
          const project = resolveProject(team, nextProjectRef)
          if (project === undefined) throw new Error(`unknown project "${nextProjectRef}"`)
          task.projectId = project.id
          task.groupId = null
        } else if (nextProjectRef === null || args.project === null) {
          task.projectId = null
          task.groupId = null
        }
        // A different project has different documents; the old digest is not a
        // statement about the new one.
        task.docsSeen = null
        task.docsSeenMap = {}
        task.dispatchedAt = null
      }
      if (args.dependsOn !== undefined) {
        for (const dep of args.dependsOn) {
          if (dep === task.id) throw new Error('a task cannot depend on itself')
          if (team.tasks[dep] === undefined) throw new Error(`unknown dependency "${dep}"`)
        }
        const probe = { ...team.tasks, [task.id]: { ...task, deps: args.dependsOn } }
        assertAcyclic(probe)
        task.deps = args.dependsOn
        task.dispatchedAt = null
      }
      // Amending is how a counter-proposal gets answered: the proposal is spent,
      // and the brief goes back out with the change in force.
      task.proposal = null
      task.dispatchedAt = null
      task.note = args.note ?? task.note
      break
    }
    case 'log': {
      // Effort goes on the card it was spent on. An estimate with no record of
      // the work is a guess that never learns anything.
      const minutes = Number(args.minutes)
      if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('log needs minutes: how long the work took')
      if (!owns && !manager) throw new Error('only the task owner, the Lead, or the PM can log effort on it')
      task.workedMinutes = (task.workedMinutes ?? 0) + Math.round(minutes)
      const thread = (task.thread ??= [])
      thread.push({
        at: nowIso(),
        from: actorName,
        to: null,
        text: `Logged +${Math.round(minutes)} min${args.note === undefined || args.note === '' ? '' : `: ${args.note}`} (total ${task.workedMinutes} min)`,
      })
      if (thread.length > THREAD_MAX) thread.splice(0, thread.length - THREAD_MAX)
      task.note = args.note ?? task.note
      break
    }
    case 'attach': {
      // The owner or a manager can hand over supporting material. The link is
      // part of the card, so the evidence travels with the work instead of being
      // buried in a message nobody re-reads.
      if (!owns && !manager) throw new Error('only the task owner, the Lead, or the PM can attach to it')
      const attachments = (task.attachments ??= [])
      if (attachments.length >= 20) throw new Error('a card holds at most 20 attachments')
      const entry = {
        id: uniqueId('att', (id) => attachments.some((item) => item.id === id)),
        label: String(args.label ?? '').trim().slice(0, 80) || 'Attachment',
        url: normalizeAttachmentUrl(args.url),
        at: nowIso(),
        by: actorName,
      }
      attachments.push(entry)
      const thread = (task.thread ??= [])
      thread.push({ at: entry.at, from: actorName, to: null, text: `Attachment: ${entry.label} → ${entry.url}` })
      if (thread.length > THREAD_MAX) thread.splice(0, thread.length - THREAD_MAX)
      break
    }
    case 'detach': {
      if (!owns && !manager) throw new Error('only the task owner, the Lead, or the PM can detach from it')
      const attachments = task.attachments ?? []
      const wanted = String(args.attachmentId ?? '')
      const found = attachments.find((item) => item.id === wanted)
      if (found === undefined) throw new Error(`no attachment "${wanted}" on this task`)
      task.attachments = attachments.filter((item) => item.id !== wanted)
      break
    }
    case 'withdraw': {
      // Setting work aside is a decision, not a deletion: the card keeps its
      // history, stops counting towards progress, and stops being dispatched.
      if (!manager) throw new Error('only the Lead, the PM, or the team creator can withdraw a task')
      if (task.status === 'done') throw new Error('this task is done; there is nothing to withdraw')
      if (task.withdrawn !== null && task.withdrawn !== undefined) throw new Error('this task is already withdrawn')
      // A card others are waiting on cannot quietly stop: `depsDone` only accepts
      // a dependency that is `done`, so a withdrawn one blocks its dependents for
      // ever and the board can only say "blocked". Refuse and name them.
      const waiting = Object.values(team.tasks).filter(
        (other) => other.id !== task.id
          && (other.deps ?? []).includes(task.id)
          && (other.withdrawn === undefined || other.withdrawn === null),
      )
      if (waiting.length > 0) {
        throw new Error(
          `cannot withdraw ${task.id}: ${waiting.length} card(s) wait on it (${waiting.map((other) => other.id).join(', ')}). `
          + 'Amend their dependsOn first, or withdraw them as well.',
        )
      }
      // A submitted or verified card that is set aside must not keep a verdict:
      // the stage is reset exactly the way `reopen` resets it, so restoring the
      // card puts it back in someone's hands instead of in the Lead's queue.
      if (task.status === 'review' || task.status === 'verified') {
        task.status = task.status === 'verified' ? 'claimed' : 'open'
        task.verifiedAt = null
        task.verifiedBy = null
        task.verifyNote = ''
        task.acceptedAt = null
      }
      task.withdrawn = { at: nowIso(), by: actorName, reason: args.note ?? '' }
      task.dispatchedAt = null
      break
    }
    case 'restore': {
      if (!manager) throw new Error('only the Lead, the PM, or the team creator can restore a task')
      if (task.withdrawn === null || task.withdrawn === undefined) throw new Error('this task is not withdrawn')
      task.withdrawn = null
      break
    }
    case 'delete': {
      // Deleting closes a duplicate or a card filed by mistake. Work that went
      // through verification is history, not clutter: reopen it, or archive the
      // project.
      if (!manager) throw new Error('only the Lead, the PM, or the team creator can delete a task')
      if (task.status === 'review' || task.status === 'verified') {
        throw new Error(`cannot delete a task in state "${task.status}"; reopen it first`)
      }
      // A done card left an artifact behind in its project; deleting the card
      // would leave that document pointing at a task nobody can open.
      if (task.status === 'done') {
        throw new Error('cannot delete a task that is done: its delivery artifact is evidence; archive the project instead')
      }
      delete team.tasks[task.id]
      for (const other of Object.values(team.tasks)) {
        let touched = false
        if ((other.deps ?? []).includes(task.id)) {
          other.deps = other.deps.filter((id) => id !== task.id)
          touched = true
        }
        // A subtask whose parent is gone becomes a card of its own, and the card
        // says so: a dangling parentId would show "subtask of (nothing)" for ever.
        if (other.parentId === task.id) {
          other.parentId = null
          const thread = (other.thread ??= [])
          thread.push({ at: nowIso(), from: actorName, to: null, text: `Parent card ${task.id} was deleted; this card is now standalone` })
          if (thread.length > THREAD_MAX) thread.splice(0, thread.length - THREAD_MAX)
          touched = true
        }
        if (touched) {
          other.revision += 1
          other.updatedAt = nowIso()
        }
      }
      store.save()
      return { deleted: true, taskId: task.id, title: task.title }
    }
    default:
      throw new Error(`unsupported action "${args.action}"`)
  }
  task.revision += 1
  task.updatedAt = nowIso()
  if (reopenArchived) {
    const archived = archiveTaskDoc(store, team, task, { reopened: true })
    if (archived.ok === false) {
      const warning = [
        `Task ${task.id} was reopened, but its delivery artifact could not be marked reopened.`,
        `Reason: ${archived.reason}`,
        'The project may still show the old artifact as delivered; fix the document store, then reopen/accept again.',
      ].join('\n')
      tell(CONSOLE, warning)
      for (const seat of leadSeats(team)) tell(seat.sessionId, warning)
    }
  }
  if (args.action === 'complete') {
    const report = [
      `Task ${task.id} is ready for verification: ${task.title}`,
      `Board revision ${task.revision}. If the board shows another revision or this task is no longer in review, this request is stale: report it and stop.`,
      args.note ? `Owner note: ${args.note}` : 'The owner submitted it without a note.',
      `The tester verifies with desk_task_update { taskId: "${task.id}", action: "verify", expectedRevision: ${task.revision} }, or sends it back with "reopen".`,
    ].join('\n')
    tell(CONSOLE, report)
    for (const seat of leadSeats(team)) tell(seat.sessionId, report)
    for (const seat of testers) tell(seat.sessionId, report)
  }
  if (args.action === 'verify') {
    const report = [
      `Task ${task.id} passed verification: ${task.title}`,
      `Board revision ${task.revision}. Accept at this revision or later; if the board already shows it accepted, this request is stale.`,
      args.note ? `Verification note: ${args.note}` : 'The tester verified it without a note.',
      `Accept it with desk_task_update { taskId: "${task.id}", action: "accept", expectedRevision: ${task.revision} }, or reopen it with the gap you found.`,
    ].join('\n')
    tell(CONSOLE, report)
    for (const seat of leadSeats(team)) tell(seat.sessionId, report)
    if (task.assignee !== null) tell(task.assignee, report, { informational: true })
  }
  if (args.action === 'accept' && task.assignee !== null && task.assignee !== CONSOLE) {
    tell(task.assignee, [
      `Accepted: ${task.title} (${task.id})`,
      args.note ? `Acceptance note: ${args.note}` : 'The Lead accepted it as delivered.',
    ].join('\n'), { informational: true })
  }
  if (args.action === 'accept') {
    // Closing a card ends the conversation about it. Every seat that spoke on
    // the thread hears the terminal state once, so a late report knows the card
    // is over instead of sending the same snapshot a third time — the loop that
    // costs a round trip per message and teaches nobody anything.
    const closed = [
      `Closed: ${task.title} (${task.id}) is done at revision ${task.revision}.`,
      'Do not report this card again; ignore any earlier request about it. Run desk_task_list if you need the current board.',
    ].join('\n')
    const spoke = new Set((task.thread ?? []).map((entry) => entry.from))
    for (const seat of Object.values(team.members)) {
      if (seat.sessionId === task.assignee || seat.sessionId === identity) continue
      if (!spoke.has(seat.name)) continue
      tell(seat.sessionId, closed, { informational: true })
    }
    const archived = archiveTaskDoc(store, team, task)
    if (archived.ok === false) {
      // The card is done, but the delivery has no artifact. Silent logs made
      // this look like a project with "no documents"; the Lead needs a signal
      // it can act on, and the card carries the reason for the panel.
      const warning = [
        `Task ${task.id} is accepted, but its delivery artifact was not written.`,
        `Reason: ${archived.reason}`,
        'Free a document slot or shorten the evidence, then reopen and accept it again; the card is already done.',
      ].join('\n')
      tell(CONSOLE, warning)
      for (const seat of leadSeats(team)) tell(seat.sessionId, warning)
    }
  }
  if (args.action === 'reopen') {
    const report = [
      `Sent back: ${task.title} (${task.id})`,
      args.note ? `Reason: ${args.note}` : 'No reason was written — ask before redoing the work.',
    ].join('\n')
    if (task.assignee !== null) tell(task.assignee, report)
    for (const seat of leadSeats(team)) tell(seat.sessionId, report)
    tell(CONSOLE, report)
  }
  if (args.action === 'counter') {
    const report = [
      `${member.name} sent back ${task.id}: ${task.title}`,
      `Board revision ${task.revision}. The task stays in "awaiting intake" and is not re-issued while this proposal stands.`,
      `Reason: ${task.proposal.reason}`,
      task.proposal.scope === null ? '' : `Asked for scope: ${task.proposal.scope.join(', ')}`,
      task.proposal.acceptance === null ? '' : `Asked for acceptance: ${task.proposal.acceptance}`,
      `Adopt it with desk_task_update { taskId: "${task.id}", action: "amend", ... } — amending clears the proposal and issues the brief again.`,
    ].filter((line) => line !== '').join('\n')
    tell(CONSOLE, report)
    for (const seat of leadSeats(team)) tell(seat.sessionId, report)
  }
  if (args.action === 'decline') {
    const report = [
      `${member.name} declined ${task.id}: ${task.title}`,
      `Board revision ${task.revision}. It is back on the board unowned, and the board will not offer it to ${member.name} again.`,
      `Reason: ${task.intake.reason}`,
      `Assign it to someone else, or amend the brief so the lane can take it.`,
    ].join('\n')
    tell(CONSOLE, report)
    for (const seat of leadSeats(team)) tell(seat.sessionId, report)
  }
  store.save()
  const delivered = flush(ctx, store.state)
  if (delivered > 0) store.save()
  return { task: taskView(store.state, task), note: task.note }
}

/** Resolve the team a caller acts on: by explicit id (the page), else by seat. */
function teamFor(state, identity, teamId) {
  if (typeof teamId === 'string' && teamId !== '') {
    const team = state.teams[teamId]
    if (team === undefined) throw new Error(`unknown team "${teamId}"`)
    return team
  }
  const team = teamOfSession(state, identity)
  if (team === undefined) throw new Error('this member is not part of any team')
  return team
}

/** How a sender is named in a message: the console speaks as the team owner. */
function speakerName(team, identity) {
  if (identity === CONSOLE) return team.owner ?? 'owner'
  return memberOf(team, identity)?.name ?? 'member'
}

function sendMessage(store, ctx, identity, to, message, teamId, taskId) {
  const team = teamFor(store.state, identity, teamId)
  const target = resolveMember(store.state, team, to, identity)
  if (target === undefined) throw new Error(`unknown member "${to}"`)
  const wanted = typeof taskId === 'string' && taskId !== '' ? taskId : undefined
  const task = wanted === undefined ? undefined : team.tasks[wanted]
  if (wanted !== undefined && task === undefined) throw new Error(`unknown task "${wanted}"`)
  const from = speakerName(team, identity)
  const id = shortId('msg')
  queue(store.state, team, target.sessionId, envelope(team, target, `${from}: ${message}`, {
    kind: 'message',
    from,
    id,
    // The revision is what lets a queued message be recognized as a snapshot:
    // without it, a nudge written at revision 3 still wakes a seat that closed
    // the card at revision 5, and its answer becomes the next stale turn.
    ...(task === undefined ? {} : { task: task.id, revision: task.revision }),
  }))
  if (task !== undefined) {
    // Talking about a task is part of the task: the panel shows this thread on
    // the card, and the next reader does not have to scroll the inbox.
    const thread = (task.thread ??= [])
    thread.push({ at: nowIso(), from, to: target.name, text: message })
    if (thread.length > THREAD_MAX) thread.splice(0, thread.length - THREAD_MAX)
  }
  flush(ctx, store.state)
  store.save()
  // Whether THIS message left the outbox, not whether any message did: a send
  // that only flushed an older item must not report itself delivered. The
  // envelope id is what the recipient dedupes on, so match that, not the
  // outbox row id (queue generates its own).
  const waiting = store.state.outbox.some((item) => parseEnvelope(item.text).meta.id === id)
  const seat = memberView(ctx, target)
  return {
    to: target.name,
    delivered: !waiting,
    ...(waiting && seat.needsSession
      ? { hint: `${target.name} joined in a Session the team does not own; open that Session (or re-staff the seat), then send again.` }
      : {}),
    task: task?.id ?? null,
  }
}

function askMember(store, ctx, identity, to, question, teamId, taskId) {
  const team = teamFor(store.state, identity, teamId)
  const target = resolveMember(store.state, team, to, identity)
  if (target === undefined) throw new Error(`unknown member "${to}"`)
  const wanted = typeof taskId === 'string' && taskId !== '' ? taskId : undefined
  const task = wanted === undefined ? undefined : team.tasks[wanted]
  if (wanted !== undefined && task === undefined) throw new Error(`unknown task "${wanted}"`)
  const from = speakerName(team, identity)
  const ask = {
    id: uniqueId('ask', (id) => store.state.asks[id] !== undefined),
    teamId: team.id,
    from,
    fromSession: identity,
    to: target.name,
    toSession: target.sessionId,
    taskId: task?.id ?? null,
    question,
    answer: '',
    status: 'open',
    createdAt: nowIso(),
  }
  store.state.asks[ask.id] = ask
  // A decision is part of the card it is about, not a free-floating inbox
  // item: the next reader sees the question where the work is.
  if (task !== undefined) {
    const thread = (task.thread ??= [])
    thread.push({ at: nowIso(), from, to: target.name, text: `(decision ${ask.id}) ${question}` })
    if (thread.length > THREAD_MAX) thread.splice(0, thread.length - THREAD_MAX)
  }
  queue(store.state, team, target.sessionId, envelope(team, target, [
    `${from} needs a decision (${ask.id}):`,
    question,
    '',
    `Answer with desk_answer { askId: "${ask.id}", answer: "..." }.`,
  ].join('\n'), { kind: 'question', from, ask: ask.id, id: ask.id, ...(task === undefined ? {} : { task: task.id, revision: task.revision }) }))
  flush(ctx, store.state)
  store.save()
  // Whether THIS question left the outbox. `flush() > 0` counted every message
  // delivered in the pass, so an offline recipient looked served whenever
  // somebody else's message moved.
  const waiting = store.state.outbox.some((item) => parseEnvelope(item.text).meta.ask === ask.id)
  return { ask: ask.id, to: target.name, delivered: !waiting, task: task?.id ?? null, note: 'Continue with independent work; the answer arrives as a message.' }
}

function answerAsk(store, ctx, identity, askId, answer) {
  const ask = store.state.asks[askId]
  if (ask === undefined) throw new Error(`unknown request "${askId}"`)
  if (ask.toSession !== identity) throw new Error('this request is addressed to another member')
  if (ask.status !== 'open') throw new Error(`request is already ${ask.status}`)
  ask.status = 'answered'
  ask.answer = answer
  ask.answeredAt = nowIso()
  const team = store.state.teams[ask.teamId]
  const asker = memberOf(team, ask.fromSession)
  // The intake gate has its own, explicit outcome message below; the generic
  // "answered your question" line would be a second, vaguer copy of it.
  if (asker !== undefined && ask.kind !== 'intake-confirm') {
    queue(store.state, team, ask.fromSession, envelope(team, asker, `${ask.to} answered ${ask.id}: ${answer}`, {
      kind: 'answer',
      from: ask.to,
      ask: ask.id,
      id: `answer-${ask.id}`,
    }))
  }
  if (ask.kind === 'intake-confirm') {
    const task = team?.tasks[ask.taskId]
    if (task !== undefined && task.needConfirm === true && task.confirmState === 'pending') {
      const approved = /^(approve|approved|yes|ok|pass|confirm)/i.test(answer.trim())
      task.confirmState = approved ? 'approved' : 'rejected'
      task.confirmAnswer = answer
      task.confirmedBy = ask.to
      task.confirmedAt = nowIso()
      task.updatedAt = nowIso()
      const member = memberOf(team, task.assignee ?? ask.fromSession)
      if (approved) {
        if (member !== undefined && task.assignee !== null) {
          queue(store.state, team, task.assignee, envelope(team, member, [
            `Task ${task.id} was confirmed by a person: ${task.title}`,
            `Approved by: ${ask.to}; answer: ${answer}`,
            `You can now claim it and start with desk_task_update { taskId: "${task.id}", action: "claim", expectedRevision: ${task.revision} }.`,
          ].join('\n'), { kind: 'notice', from: 'board', task: task.id, id: `confirm-${ask.id}` }))
        }
      } else {
        // A refused brief leaves the member's hand and goes back to triage; a
        // later dispatch can ask a person again with the corrected scope.
        const target = task.assignee
        task.status = 'open'
        task.assignee = null
        task.assigneeName = null
        task.dispatchedAt = null
        if (member !== undefined && target !== null) {
          queue(store.state, team, ask.fromSession, envelope(team, member, [
            `Intake confirmation for task ${task.id} was rejected (${ask.to}: ${answer}).`,
            'The card is back in the open queue; do not start. The Lead will amend the brief and dispatch it again.',
          ].join('\n'), { kind: 'notice', from: 'board', task: task.id, id: `confirm-${ask.id}` }))
        }
      }
    }
  }
  if (ask.taskId !== null && ask.taskId !== undefined) {
    const task = team.tasks[ask.taskId]
    if (task !== undefined) {
      const thread = (task.thread ??= [])
      thread.push({ at: nowIso(), from: ask.to, to: ask.from, text: `(answer ${ask.id}) ${answer}` })
      if (thread.length > THREAD_MAX) thread.splice(0, thread.length - THREAD_MAX)
    }
  }
  flush(ctx, store.state)
  store.save()
  const waiting = asker !== undefined
    && store.state.outbox.some((item) => parseEnvelope(item.text).meta.id === `answer-${ask.id}`)
  return { ask: ask.id, answered: true, askerNotified: asker !== undefined, delivered: asker !== undefined && !waiting }
}

/**
 * The human intake gate: a decision addressed to the person at the panel, not
 * to the member's agent. The brief is copied into the question so approval is
 * an informed one, and the ask is filed on the task's thread next to the work.
 */
function createIntakeConfirm(store, team, task, member) {
  const from = member?.name ?? task.assigneeName ?? 'board'
  const question = [
    `${from} received task "${task.title}"; a person must confirm that work may start.`,
    '',
    `Detail: ${task.detail === '' ? '(none)' : task.detail}`,
    `Acceptance: ${task.acceptance === '' ? '(none - decide whether to take it as written)' : task.acceptance}`,
    `Scope: ${task.scope.length === 0 ? '(unrestricted)' : task.scope.join(', ')}`,
    '',
    'Reply "approve / yes" and confirm in the Inbox, and the member is told to start; any other answer (e.g. "reject") returns the card to the open queue.',
  ].join('\n')
  const ask = {
    id: uniqueId('ask', (id) => store.state.asks[id] !== undefined),
    teamId: team.id,
    from,
    fromSession: task.assignee ?? CONSOLE,
    to: team.owner ?? 'owner',
    toSession: CONSOLE,
    kind: 'intake-confirm',
    taskId: task.id,
    question,
    answer: '',
    status: 'open',
    createdAt: nowIso(),
  }
  store.state.asks[ask.id] = ask
  const thread = (task.thread ??= [])
  thread.push({ at: nowIso(), from, to: ask.to, text: `(intake confirmation ${ask.id}) ${task.title}` })
  if (thread.length > THREAD_MAX) thread.splice(0, thread.length - THREAD_MAX)
  return ask
}

/**
 * Withdraw a gate when the member sends the brief back. Leaving the ask open
 * would keep the Inbox showing a decision about a brief that no longer exists
 * in that form, and `dispatch` would skip the pending card forever after the
 * Lead amended it.
 */
function closeIntakeAsk(store, task, answer) {
  if (task.needConfirm !== true) return
  if (task.confirmAskId === null || task.confirmAskId === undefined) return
  const ask = store.state.asks[task.confirmAskId]
  if (ask !== undefined && ask.status === 'open') {
    ask.status = 'answered'
    ask.answer = answer
    ask.answeredAt = nowIso()
  }
  task.confirmAskId = null
  task.confirmState = 'none'
  task.confirmAskedAt = null
  task.confirmAnswer = answer
}

/**
 * Expire forgotten gates. An unanswered ask must not hold a card in `proposed`
 * forever: after the timeout the gate is dropped, the ask is closed, and the
 * card returns to `open` so the Lead can re-triage or re-dispatch it.
 */
function sweepExpiredConfirmations(store, ctx, timeoutMs, onlyTeamId) {
  const now = Date.now()
  let expired = 0
  for (const ask of Object.values(store.state.asks)) {
    if (ask.kind !== 'intake-confirm' || ask.status !== 'open') continue
    if (onlyTeamId !== undefined && ask.teamId !== onlyTeamId) continue
    const team = store.state.teams[ask.teamId]
    const task = team?.tasks[ask.taskId]
    if (task === undefined || task.confirmState !== 'pending') continue
    if (now - Date.parse(task.confirmAskedAt ?? '') < timeoutMs) continue
    ask.status = 'expired'
    ask.answeredAt = nowIso()
    task.confirmState = 'expired'
    task.confirmAskId = null
    task.status = 'open'
    task.assignee = null
    task.assigneeName = null
    // Keep a short dispatch cooldown: a person who ignored the ask should not
    // be asked again in the very same pass that expired it.
    task.dispatchedAt = nowIso()
    task.updatedAt = nowIso()
    queue(store.state, team, CONSOLE, envelope(team, memberOf(team, CONSOLE), [
      `Intake confirmation timed out: task "${task.title}" (id ${task.id}) is back in the open queue.`,
      'To continue, dispatch it again or create the card with needConfirm: false.',
    ].join('\n'), { kind: 'notice', from: 'board', task: task.id }))
    expired += 1
  }
  if (expired > 0) {
    flush(ctx, store.state)
    store.save()
  }
  return expired
}

/**
 * Build one team. A Session caller joins it as its Lead seat; the page has no
 * Session, so it records the owner's name and manages the board as the console.
 */
function createTeamRecord(state, { identity, goal, name, role, memberName }, presets) {
  const seat = ROLES.includes(role) ? role : 'lead'
  const stated = typeof name === 'string' ? name.trim() : ''
  const wanted = typeof goal === 'string' ? goal.trim() : ''
  const team = {
    id: shortId('team'),
    // A goal is optional, so the label falls back to it and then to a plain
    // name: a team is never stored with an empty title.
    name: (stated !== '' ? stated : wanted !== '' ? wanted : 'Untitled team').slice(0, 32),
    goal: wanted,
    // The lane → preset mapping is frozen here: a later config change applies to
    // new teams, never to one whose members are already composed.
    presets: { ...presets },
    owner: memberName ?? (identity === CONSOLE ? 'owner' : seat),
    createdBy: identity,
    createdAt: nowIso(),
    members: {},
    invites: {},
    tasks: {},
    projects: {},
  }
  if (identity !== CONSOLE) {
    team.members[identity] = {
      sessionId: identity,
      name: memberName ?? seat,
      role: seat,
      preset: presets[seat] ?? null,
      joinedAt: nowIso(),
    }
  }
  state.teams[team.id] = team
  return team
}

/**
 * A short, durable trail of who changed the roster. Invitations, joins, leaves,
 * dismissals and revivals used to leave nothing but a hub log line, so nobody
 * could answer "who removed Ash, and when" from the product.
 */
function recordTeamEvent(team, kind, actor, detail) {
  const events = (team.events ??= [])
  events.push({ at: nowIso(), kind, actor: actor ?? 'board', detail: detail ?? '' })
  if (events.length > 60) events.splice(0, events.length - 60)
}

/** An invitation is redeemable for a week, whichever path redeems it. */
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000

/**
 * Has this invitation outlived its week? Both redemption paths ask this one
 * function. They used to answer it differently: the local `desk_join` checked
 * the age, while the hub's HTTP `join` did not, so a code that expired months
 * ago was still accepted when it arrived over the network. An invitation with
 * no readable timestamp fails closed — it cannot be aged, so it cannot be
 * trusted.
 */
export function inviteExpired(invite, now = Date.now()) {
  const created = Date.parse(invite?.createdAt ?? '')
  if (!Number.isFinite(created)) return true
  return now - created > INVITE_TTL_MS
}

/** Mint a single-use invitation for one role and member name. */
function issueInvite(team, { role, memberName, note }, presets) {
  if (!ROLES.includes(role)) throw new Error(`unknown role "${role}"`)
  const taken = Object.values(team.members).some(
    (member) => member.name.toLowerCase() === memberName.toLowerCase(),
  )
  if (taken) throw new Error(`member name "${memberName}" is already used in this team`)
  const code = inviteCode()
  team.invites[code] = {
    code,
    role,
    memberName,
    note: note ?? '',
    preset: presets[role] ?? null,
    createdAt: nowIso(),
  }
  return team.invites[code]
}

/** Accept a lane name or a preset id and return the lane, or undefined. */
function normalizeLane(value) {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const clean = value.trim()
  if (ROLES.includes(clean)) return clean
  if (ROLES.includes(clean.toLowerCase())) return clean.toLowerCase()
  return PRESET_ROLE[clean] ?? undefined
}

/**
 * Add one task to a team, resolving its lane and owner.
 *
 * The lane is the routing key: `dev` or `dev`'s preset id both land on the
 * member composed with that preset. An explicit assignee wins, but the task
 * still records the lane so a reassignment can fall back to it.
 */
function createTaskIn(state, team, args, identity) {
  const owner = args.assignee === undefined || args.assignee === null || args.assignee === ''
    ? undefined
    : resolveMember(state, team, args.assignee, identity)
  if (args.assignee !== undefined && args.assignee !== null && args.assignee !== '' && owner === undefined) {
    throw new Error(`unknown member "${args.assignee}"`)
  }
  const laneFromPreset = typeof args.preset === 'string' && args.preset !== ''
    ? ROLES.find((role) => presetFor(team, role) === args.preset)
    : undefined
  if (typeof args.preset === 'string' && args.preset !== '' && laneFromPreset === undefined) {
    throw new Error(`unknown preset "${args.preset}"`)
  }
  const laneFromArg = args.lane === undefined || args.lane === null || args.lane === ''
    ? undefined
    : normalizeLane(args.lane)
  if (args.lane !== undefined && args.lane !== null && args.lane !== '' && laneFromArg === undefined) {
    throw new Error(`unknown lane "${args.lane}"`)
  }
  // A task placed in a group inherits the group's lane, which is what makes
  // "front end lives in the dev lane" a property of the plan rather than a rule
  // the Lead has to repeat on every card.
  // A template is a brief shape the team reuses: what varies is the title and
  // the owner, not the acceptance wording. Explicit arguments still win.
  if (typeof args.template === 'string' && args.template !== '') {
    const template = Object.values(team.templates ?? {}).find(
      (entry) => entry.name.toLowerCase() === args.template.toLowerCase() || entry.id === args.template,
    )
    if (template === undefined) throw new Error(`unknown template "${args.template}"`)
    args = {
      ...args,
      lane: args.lane ?? template.lane ?? undefined,
      detail: args.detail ?? template.detail ?? undefined,
      acceptance: args.acceptance ?? template.acceptance ?? undefined,
      scope: args.scope ?? template.scope ?? undefined,
      priority: args.priority ?? template.priority ?? undefined,
      estimateMinutes: args.estimateMinutes ?? template.estimateMinutes ?? undefined,
    }
  }
  let found = resolveGroup(team, args.projectId ?? args.project, args.group)
  // A task may sit in a project without being in a group yet (the Lead files a
  // stray card, then groups it). Without this the projectId would be dropped.
  if (found === undefined) {
    const ref = args.projectId ?? args.project
    if (typeof ref === 'string' && ref !== '') {
      const project = resolveProject(team, ref)
      if (project === undefined) throw new Error(`unknown project "${ref}"`)
      found = { project, group: null }
    }
  }
  // A card with no acceptance check is allowed here: desk_plan refuses one
  // because a plan is a contract, but filing a loose card is how the Lead
  // captures a recognised task before it is sharp enough to test. The gate that
  // matters is at claim time, where the seat must confirm a brief with no
  // acceptance check or no write scope instead of taking it on its own judgment.
  const groupLane = found === undefined || found.group === null
    ? undefined
    : found.group.lane ?? KIND_LANE[found.group.kind] ?? undefined
  const lane = laneFromArg ?? laneFromPreset ?? groupLane ?? (owner === undefined ? undefined : laneOf(team, owner))
  for (const dep of args.dependsOn ?? []) {
    if (dep === undefined) throw new Error('unknown dependency')
    if (team.tasks[dep] === undefined) throw new Error(`unknown dependency "${dep}"`)
  }
  // A subtask sits under one parent. The chain must stay a chain: a card that
  // is its own ancestor would never finish and would drag its parent with it.
  let parentId = null
  if (args.parent !== undefined && args.parent !== null && args.parent !== '') {
    const parent = team.tasks[String(args.parent)]
    if (parent === undefined) throw new Error(`unknown parent task "${args.parent}"`)
    parentId = parent.id
  }
  const task = {
    id: uniqueId('task', (id) => team.tasks[id] !== undefined || findTask(state, id) !== undefined),
    title: args.title,
    detail: args.detail ?? '',
    acceptance: args.acceptance ?? '',
    scope: args.scope ?? [],
    lane: lane ?? null,
    preset: lane === undefined ? null : presetFor(team, lane),
    projectId: found?.project.id ?? null,
    groupId: found?.group?.id ?? null,
    parentId,
    assignee: owner?.sessionId ?? null,
    assigneeName: owner?.name ?? null,
    deps: args.dependsOn ?? [],
    // Planning facts belong to the card, not to a comment: a deadline nobody can
    // query is a deadline nobody is late for.
    priority: normalizePriority(args.priority),
    dueAt: normalizeDue(args.dueAt),
    estimateMinutes: normalizeMinutes(args.estimateMinutes, 'estimateMinutes'),
    workedMinutes: 0,
    // Delivery evidence that is not Markdown — a signed contract, a screenshot,
    // a log bundle — is referenced here rather than stored: the board keeps one
    // text store on purpose, and a link with a name is enough to find the file.
    attachments: [],
    withdrawn: null,
    status: 'open',
    revision: 1,
    note: '',
    thread: [],
    proposal: null,
    intake: null,
    // Human intake gate: when set, the board asks the person at the panel to
    // approve this brief in the Inbox before the assigned member may claim it.
    // The agent never answers its own gate — the ask is addressed to the console.
    needConfirm: args.needConfirm === true,
    confirmState: 'none',
    confirmAskId: null,
    confirmAskedAt: null,
    confirmAnswer: '',
    confirmedBy: null,
    confirmedAt: null,
    declinedBy: [],
    verifyNote: '',
    acceptNote: '',
    verifiedAt: null,
    verifiedBy: null,
    acceptedAt: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    dispatchedAt: null,
    archive: null,
    archiveError: null,
  }
  // A dependency that names a card which already waits on this one would make
  // the pair permanently blocked; the graph is checked before the card is stored.
  assertAcyclic({ ...team.tasks, [task.id]: task })
  // A lane with no named owner is still addressed: the board picks the member
  // that preset composed, so the Lead can assign by role without knowing names.
  if (task.assignee === null && task.lane !== null) {
    const routed = ownerForLane(team, task)
    if (routed !== undefined) {
      task.assignee = routed.sessionId
      task.assigneeName = routed.name
    }
  }
  team.tasks[task.id] = task
  return task
}

/**
 * Remove one member. Its unfinished tasks return to the board unowned, so work
 * that a departed member was holding is visible instead of stranded.
 */
async function dismissMember(store, team, member, handles = new Map()) {
  const released = []
  for (const task of Object.values(team.tasks)) {
    if (task.assignee !== member.sessionId) continue
    if (task.status === 'done') continue
    released.push(task.id)
    task.assignee = null
    task.assigneeName = null
    task.status = 'open'
    task.proposal = null
    task.dispatchedAt = null
    task.revision += 1
    task.updatedAt = nowIso()
  }
  delete team.members[member.sessionId]
  delete store.state.inbox[member.sessionId]
  store.state.outbox = store.state.outbox.filter((item) => item.to !== member.sessionId)
  recordTeamEvent(team, 'dismiss', 'board', `${member.name} was removed${released.length === 0 ? '' : `; released ${released.length} task(s)`}`)
  store.save()
  const handle = handles.get(member.sessionId)
  let stopped = false
  if (handle !== undefined) {
    handles.delete(member.sessionId)
    try {
      await handle.dispose()
      stopped = true
    } catch (error) {
      console.error('[team-desk] could not stop the dismissed Session:', error)
    }
  }
  return { released, stopped }
}

/**
 * Register the plugin's tools and optional dispatch timer.
 * @param ctx - Host context.
 * @param config - raw bundle row config.
 */
export function apply(ctx, config) {
  const settings = config ?? {}
  const root = typeof settings.root === 'string' && settings.root !== ''
    ? settings.root
    : path.join(os.homedir(), '.dsh', 'team-desk')
  const intervalMs = Number.isFinite(settings.intervalMs) && settings.intervalMs >= 1000
    ? settings.intervalMs
    : 0
  // How long a claimed task may sit with an idle owner before the work order is
  // issued again. An owner that is still working is never idle, so this only
  // re-issues work whose turn ended without finishing.
  const claimRetryMs = Number.isFinite(settings.claimRetryMs) && settings.claimRetryMs >= 0
    ? settings.claimRetryMs
    : 300000
  // A brief held for human confirmation must not block its lane forever. After
  // this long the board expires the gate, returns the card to `open` and leaves
  // a notice; the default is a day, long enough for a person to answer and
  // short enough that a forgotten ask does not silently kill a requirement.
  const confirmTimeoutMs = Number.isFinite(settings.confirmTimeoutMs) && settings.confirmTimeoutMs > 0
    ? settings.confirmTimeoutMs
    : 86400000
  const store = new Store(root)

  /** Role → preset id; `null` deliberately starts staffed members uncomposed. */
  const rolePresets = { ...ROLE_PRESET }
  if (settings.presets !== null && typeof settings.presets === 'object') {
    for (const role of ROLES) {
      const id = settings.presets[role]
      if (id === '') rolePresets[role] = null
      else if (typeof id === 'string') rolePresets[role] = id
    }
  }

  /**
   * Approval policy for a Session the team starts. Nobody is watching a staffed
   * member, so the interactive `ask` default would hold its turn open until a
   * person answers; `never` fails the single request closed and lets the member
   * adapt. `null` inherits the deployment default.
   */
  const memberApproval = settings.memberApproval === 'ask' || settings.memberApproval === 'never'
    ? settings.memberApproval
    : settings.memberApproval === null
      ? null
      : 'never'

  /**
   * File policy for a Session the team starts. This is the difference between a
   * member that works and a member that dies on its first tool call in any
   * deployment that bridges tools through an external client: such a bridge
   * tells its client "bypass the permission prompt" only when the Session's
   * sandbox mode is `danger-full-access` AND the approval policy is `never`
   * (see the workbuddy adapter's permissionMode). Under `workspace-write` the
   * bridge asks for every single call, the `never` policy rejects each one in
   * the same millisecond, and the client cancels the whole turn.
   *
   * `inherit` leaves the Session on the deployment default; that is the right
   * choice for a host whose tools run in-process. A host that bridges tools
   * must set a concrete mode, and `danger-full-access` is the only one the
   * bridge can translate into "do not ask".
   */
  const SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access']
  const memberSandbox = SANDBOX_MODES.includes(settings.memberSandbox) ? settings.memberSandbox : null

  /** Live handles for members this process started, so a dismissal can stop them. */
  const staffedHandles = new Map()

  /**
   * local:  the board and every member live in this process (the default).
   * hub:    the same board, plus an HTTP surface other DSHs join over the network.
   * member: this DSH belongs to a team hosted elsewhere; its board is remote.
   */
  const mode = settings.mode === 'hub' || settings.mode === 'member' ? settings.mode : 'local'
  const hubPort = Number.isFinite(settings.port) && settings.port >= 0 ? settings.port : 8791
  const hubListen = typeof settings.listen === 'string' && settings.listen !== '' ? settings.listen : '0.0.0.0'
  // Behind a reverse proxy the socket address is the proxy, so a rate limit keyed
  // on it counts every client as one. Opt in only when the deployment really has
  // one proxy hop in front: a spoofable header is worse than a coarse bucket.
  const trustProxy = settings.trustProxy === true
  const hubUrl = typeof settings.hubUrl === 'string' ? settings.hubUrl.replace(/\/+$/, '') : ''
  const inviteCodeArg = typeof settings.invite === 'string' ? settings.invite.trim() : ''
  const memberName = typeof settings.memberName === 'string' && settings.memberName !== '' ? settings.memberName : ''
  const memberRole = ROLES.includes(settings.memberRole) ? settings.memberRole : 'dev'
  const memberWorkdir = typeof settings.workdir === 'string' && settings.workdir !== ''
    ? settings.workdir
    : process.cwd()

  /** Set when this Host is a network member; every board tool then proxies. */
  let memberClient = null
  /** Live member-mode process state, set by `startMember`. */
  let memberRuntime = null
  /** The hub server this Host runs, when `mode: hub`. */
  let hub = null

  /**
   * One member's live process state: whether anything is running for it right
   * now, and what it is holding. A local member is a Session in this process
   * (live registry); a network member is a DSH elsewhere that only reports a
   * heartbeat, so `lastSeenAt` and `busy` are all we can honestly show.
   * @param team - team the member belongs to.
   * @param member - stored member record.
   * @param now - epoch milliseconds for the age fields.
   */
  function processView(team, member, now) {
    const remote = member.remote === true
    const agent = remote ? undefined : ctx.agents.get(member.sessionId)
    const seen = member.lastSeenAt === undefined ? undefined : Date.parse(member.lastSeenAt)
    const online = remote ? remoteOnline(member, now) : agent !== undefined
    const busy = remote && remoteBusy(member, now)
    const status = remote
      ? (online ? (busy ? 'working' : 'idle') : 'offline')
      : (agent === undefined ? 'offline' : agent.status === 'idle' ? 'idle' : 'working')
    return {
      key: member.sessionId,
      name: member.name,
      role: member.role,
      lane: laneOf(team, member),
      preset: member.preset ?? null,
      origin: member.staffed === true ? 'staffed' : 'joined',
      remote,
      online,
      status,
      sessionId: member.sessionId,
      joinedAt: member.joinedAt ?? null,
      lastSeenAt: member.lastSeenAt ?? null,
      lastSeenAgoMs: seen === undefined ? null : now - seen,
      agentStatus: remote ? (busy ? 'busy' : null) : (agent?.status ?? null),
      inbox: (store.state.inbox[member.sessionId] ?? []).length,
      tasks: Object.values(team.tasks)
        .filter((task) => task.assignee === member.sessionId)
        .map((task) => ({ id: task.id, title: task.title, status: task.status, revision: task.revision })),
    }
  }

  /** One team as the panel draws it, with each task carrying its own history. */
  function teamView(team, now, viewer = CONSOLE) {
    const tasks = Object.values(team.tasks).map((task) => ({
      ...taskView(store.state, task),
      detail: task.detail ?? '',
      deps: task.deps ?? [],
      note: task.note ?? '',
      thread: task.thread ?? [],
      verifiedAt: task.verifiedAt ?? null,
      verifyNote: task.verifyNote ?? '',
      acceptedAt: task.acceptedAt ?? null,
      acceptNote: task.acceptNote ?? '',
      submittedAt: task.submittedAt ?? null,
      createdAt: task.createdAt ?? null,
      updatedAt: task.updatedAt ?? null,
      dispatchedAt: task.dispatchedAt ?? null,
      reopenNote: task.reopenNote ?? '',
    }))
    return {
      id: team.id,
      name: team.name,
      goal: team.goal,
      owner: team.owner ?? null,
      presets: { ...ROLE_PRESET, ...(team.presets ?? {}) },
      createdAt: team.createdAt ?? null,
      pendingInvites: Object.keys(team.invites).length,
      invites: Object.values(team.invites)
        .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
        .map((invite) => ({
          code: invite.code,
          role: invite.role,
          memberName: invite.memberName,
          note: invite.note ?? '',
          createdAt: invite.createdAt,
          preset: invite.preset ?? null,
        })),
      outbox: store.state.outbox.filter((item) => item.teamId === team.id).length,
      // Newest first, capped: enough to answer "who changed this roster" without
      // turning the snapshot into a log dump.
      events: (team.events ?? []).slice(-12).reverse(),
      templates: Object.values(team.templates ?? {}).map((template) => ({
        id: template.id,
        name: template.name,
        lane: template.lane ?? null,
        detail: template.detail ?? '',
        acceptance: template.acceptance ?? '',
        scope: template.scope ?? [],
        priority: template.priority ?? 'normal',
        estimateMinutes: template.estimateMinutes ?? null,
      })),
      members: Object.values(team.members).map((member) => processView(team, member, now)),
      progress: progressOf(tasks),
      tasks,
      projects: Object.values(team.projects ?? {})
        .map((project) => projectView(team, project))
        .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt))),
      asks: Object.values(store.state.asks)
        // "Waiting on me" means addressed to me. The owner could not answer a
        // member-to-member question — the Host refuses it — so showing all of
        // them only produced cards whose button always failed.
        .filter((ask) => ask.teamId === team.id && ask.status === 'open'
          && (viewer === CONSOLE ? ask.toSession === CONSOLE : ask.toSession === viewer))
        .map((ask) => ({
          id: ask.id,
          from: ask.from,
          to: ask.to,
          toSession: ask.toSession,
          kind: ask.kind ?? 'decision',
          status: ask.status,
          taskId: ask.taskId ?? null,
          question: ask.question,
          createdAt: ask.createdAt,
        })),
    }
  }

  /**
   * The board panel's data source on the Host that owns the board. The panel
   * may also act (see the `act` face); this is what it draws.
   */
  function boardSnapshot() {
    const now = Date.now()
    return {
      kind: 'host',
      now: new Date(now).toISOString(),
      host: {
        mode,
        root,
        listen: hub === null ? null : hubListen,
        port: hub === null ? null : hub?.port() ?? hubPort,
        url: hub === null ? null : hubUrlSuggestion(),
        intervalMs,
        claimRetryMs,
        memberApproval,
        memberSandbox,
      },
      me: { name: 'console', role: 'lead', lane: 'lead', console: true },
      notices: store.state.notices.slice(0, 30).map((notice) => ({
        id: notice.id,
        at: notice.at,
        teamId: notice.teamId,
        from: notice.from ?? null,
        kind: notice.kind ?? 'message',
        // A question is work waiting on the person; an answer or a status note
        // is news. Both used to arrive as the same flat line, so a muted team
        // could not be told apart from a busy one.
        level: notice.kind === 'question' ? 'action' : 'info',
        text: notice.text,
      })),
      teams: Object.values(store.state.teams).map((team) => teamView(team, now)),
    }
  }

  /**
   * The same panel on a DSH that joined someone else's board: the host answers
   * with the member-facing shape, which is narrower by design.
   */
  async function remoteSnapshot() {
    try {
      const board = await memberClient.board()
      const now = Date.now()
      const tasks = (board.tasks ?? []).map((task) => ({
        ...task,
        detail: '',
        deps: [],
        note: '',
        thread: task.thread ?? [],
        createdAt: null,
        updatedAt: null,
        dispatchedAt: null,
      }))
      return {
        kind: 'member',
        now: new Date(now).toISOString(),
        host: { mode: 'member', url: hubUrl, listen: null, port: null, intervalMs, claimRetryMs, memberApproval, memberSandbox },
        me: board.me ?? null,
        notices: [],
        teams: [{
          id: board.team.id,
          name: board.team.name,
          goal: board.team.goal,
          owner: null,
          presets: { ...ROLE_PRESET },
          createdAt: null,
          pendingInvites: 0,
          invites: [],
          outbox: 0,
          members: (board.members ?? []).map((member) => ({
            key: member.name,
            name: member.name,
            role: member.role,
            lane: member.lane ?? member.role,
            preset: member.preset ?? null,
            origin: member.origin ?? 'joined',
            remote: member.remote === true,
            online: member.online === true,
            status: member.online === true ? 'idle' : 'offline',
            sessionId: null,
            joinedAt: null,
            lastSeenAt: null,
            lastSeenAgoMs: null,
            agentStatus: null,
            inbox: 0,
            tasks: (board.tasks ?? [])
              .filter((task) => task.owner === member.name)
              .map((task) => ({ id: task.id, title: task.title, status: task.status, revision: task.revision })),
          })),
          tasks,
          progress: progressOf(tasks),
          projects: (board.projects ?? []).map((project) => {
            const own = tasks.filter((task) => task.projectId === project.id)
            const done = own.filter((task) => task.status === 'done').length
            return {
              ...project,
              createdAt: null,
              tasks: own.length,
              done,
              percent: own.length === 0 ? 0 : Math.round((done / own.length) * 100),
              groups: (project.groups ?? []).map((group) => {
                const inGroup = own.filter((task) => task.groupId === group.id)
                const finished = inGroup.filter((task) => task.status === 'done').length
                return {
                  ...group,
                  kindLabel: GROUP_KIND_LABEL[group.kind] ?? group.kind,
                  tasks: inGroup.length,
                  done: finished,
                  percent: inGroup.length === 0 ? 0 : Math.round((finished / inGroup.length) * 100),
                }
              }),
            }
          }),
          asks: (board.asks ?? []).map((ask) => ({ ...ask, to: 'me' })),
        }],
      }
    } catch (error) {
      return {
        kind: 'error',
        now: new Date().toISOString(),
        reason: error instanceof Error ? error.message : String(error),
      }
    }
  }

  const memberFile = path.join(root, 'member.json')
  function loadMemberFile() {
    try {
      return JSON.parse(fs.readFileSync(memberFile, 'utf8'))
    } catch {
      return {}
    }
  }
  function saveMemberFile(value) {
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(memberFile, `${JSON.stringify(value, null, 2)}\n`)
  }

  function applyMemberApproval(agent) {
    if (agent === undefined) return
    if (memberApproval !== null) {
      const approval = typeof ctx.get === 'function' ? ctx.get('approval') : undefined
      if (approval !== undefined && typeof approval.setPolicy === 'function') {
        try {
          approval.setPolicy(agent, memberApproval)
        } catch (error) {
          console.error(`[team-desk] could not set the approval policy to "${memberApproval}":`, error)
        }
      }
    }
    if (memberSandbox === null || agent.session === undefined) return
    const policy = typeof ctx.get === 'function' ? ctx.get('sandboxPolicy') : undefined
    const current = policy !== undefined && typeof policy.resolve === 'function'
      ? policy.resolve({ session: agent.session })
      : undefined
    if (current !== undefined && current !== null && current.mode === memberSandbox) return
    try {
      // The documented write path for a session's mode is one `sandbox/mode`
      // event on its log (see dsh-sandbox-policy/session-mode), so a restart
      // replays the same mode instead of silently widening again.
      agent.session.append('sandbox/mode', { mode: memberSandbox })
    } catch (error) {
      console.error(`[team-desk] could not set the sandbox mode to "${memberSandbox}":`, error)
    }
  }


  /**
   * Start a member Session in this process with its role preset composed and
   * hand it the kickoff message. Shared by `desk_staff` and the panel's
   * "start a member" button: one implementation, so a member created from a
   * browser is indistinguishable from one the Lead started.
   * @param team - team the member joins.
   * @param args - `{ role, memberName, note }`.
   * @param origin - cwd and model route of whoever started it, when known.
   */
  async function staffMember(team, args, origin = {}) {
    const taken = Object.values(team.members).some(
      (member) => member.name.toLowerCase() === args.memberName.toLowerCase(),
    )
    if (taken) throw new Error(`member name "${args.memberName}" is already used in this team`)
    const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined
    const preset = team.presets?.[args.role] ?? rolePresets[args.role] ?? null
    const memberSessionId = `session-${randomUUID()}`
    const route = origin.route
    const composed = preset !== null && presets !== undefined ? preset : null
    const handle = await ctx.agents.create({
      sessionId: memberSessionId,
      ...(route === undefined || route === null ? {} : {
        agentOptions: {
          provider: route.provider,
          model: route.model,
          ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
        },
      }),
      meta: {
        ...(origin.cwd === undefined ? {} : { cwd: origin.cwd }),
        ...(composed === null ? {} : { agentPreset: composed }),
      },
      ...(composed === null ? {} : {
        setup: async (agentCtx) => { await presets.mount(agentCtx, composed) },
      }),
    })
    applyMemberApproval(handle.agent)
    staffedHandles.set(memberSessionId, handle)

    const member = {
      sessionId: memberSessionId,
      name: args.memberName,
      role: args.role,
      preset: composed,
      staffed: true,
      joinedAt: nowIso(),
    }
    team.members[memberSessionId] = member
    retitleMember(ctx, team, member)
    queue(store.state, team, memberSessionId, envelope(team, member, [
      `You are ${member.name}, the ${member.role} of this team. Your Session was started by the team, not by a person opening a chat.`,
      ...(team.goal === '' ? [] : [`Goal: ${team.goal}`]),
      ...(args.note === undefined || args.note === '' ? [] : [`Instruction from the Lead: ${args.note}`]),
      ROLE_BRIEF[member.role],
      'Read the board with desk_task_list. Work arrives as a message when a task is ready; the team wakes you, so do not poll.',
      'Call the desk_* tools directly from this Session.',
          TOOL_RULE,
    ].join('\n'), { kind: 'notice', from: 'board' }))
    store.save()
    flush(ctx, store.state)
    store.save()
    return {
      team: team.id,
      session: memberSessionId,
      member: member.name,
      role: member.role,
      preset: composed,
      brief: ROLE_BRIEF[member.role],
      note: composed === null
        ? 'No role preset was composed for this member: the preset registry is absent or config.presets disabled it.'
        : 'The member runs its role composition. Open its Session to watch, or send work with desk_task_create.',
    }
  }

  const tools = [
    {
      name: 'desk_create',
      description: 'Create a team. The caller joins it as its Lead by default. Returns the team id, the caller seat, and the lead brief.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          goal: { type: 'string', description: 'What the team must deliver, in one or two sentences.' },
          name: { type: 'string', description: 'Short team label used in messages. Defaults to the first words of the goal.' },
          role: { type: 'string', enum: ROLES, description: 'Seat the caller takes. Defaults to lead.' },
          memberName: { type: 'string', description: 'Name the caller answers to inside the team. Defaults to the role name.' },
        },
        required: ['goal'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_create: this runs on the team host; a member cannot create teams')
        const sessionId = requireCaller(exec)
        const existing = teamOfSession(store.state, sessionId)
        if (existing !== undefined) throw new Error(`this Session already belongs to ${existing.id}; one Session holds one team`)
        const role = args.role ?? 'lead'
        const memberName = args.memberName ?? role
        const team = createTeamRecord(store.state, {
          identity: sessionId,
          goal: args.goal,
          name: args.name,
          role,
          memberName,
        }, rolePresets)
        store.save()
        return {
          team: team.id,
          member: memberName,
          role,
          lanePresets: { ...rolePresets },
          brief: ROLE_BRIEF[role],
          next: 'Invite or staff a pm, a dev, and a tester seat with desk_invite or desk_staff. Then decompose the requirement: desk_task_create with a lane on every task, dependencies for the order.',
        }
      },
    },
    {
      name: 'desk_invite',
      description: 'Issue an invitation code for one lane in a team. The invited Session redeems it with desk_join, or joins from its own panel. Codes expire after seven days.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Team that issues the invitation.' },
          role: { type: 'string', enum: ROLES, description: 'Lane the invited member takes; its preset decides what work it is routed.' },
          memberName: { type: 'string', description: 'Name the member will answer to inside the team.' },
          note: { type: 'string', description: 'Instruction for the invited member, delivered when they join.' },
        },
        required: ['teamId', 'role', 'memberName'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_invite: this runs on the team host; a member cannot invite')
        const sessionId = requireCaller(exec)
        const team = requireTeam(store.state, args.teamId, sessionId)
        if (!isManager(team, sessionId)) throw new Error('only the Lead, the PM, or the team creator can invite a member')
        const invite = issueInvite(team, args, rolePresets)
        recordTeamEvent(team, 'invite', speakerName(team, sessionId), `invited ${invite.memberName} as ${invite.role}`)
        store.save()
        const preset = invite.preset
        const instructions = mode === 'hub' && hub !== null
          ? `Another DSH joins over the network: install dsh-team-desk there and open its Team board panel, where "Join a team" needs hub ${hubUrlSuggestion()} and code "${invite.code}" for ${invite.memberName} as ${invite.role}. A Session in this Host can also redeem it with desk_join { code: "${invite.code}" }.`
          : `Give this code to the ${invite.memberName} Session. Its owner runs desk_join { code: "${invite.code}" } in that Session.${preset === null ? '' : ` Start that Session with the "${preset}" preset, or let desk_staff start it instead.`}`
        return {
          team: team.id,
          code: invite.code,
          role: invite.role,
          member: invite.memberName,
          preset,
          hub: mode === 'hub' && hub !== null ? hubUrlSuggestion() : null,
          block: inviteBlock(team, invite),
          instructions,
        }
      },
    },
    {
      name: 'desk_join',
      description: 'Redeem an invitation code in this Session. The Session becomes the invited team member and receives its role brief.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          code: { type: 'string', description: 'Invitation code from desk_invite.' },
        },
        required: ['code'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_join: this runs on the team host; a member joins through its plugin config')
        const sessionId = requireCaller(exec)
        const joined = teamOfSession(store.state, sessionId)
        if (joined !== undefined) throw new Error(`this Session already belongs to ${joined.id}`)
        const normalized = String(args.code).trim().toUpperCase()
        let found
        for (const team of Object.values(store.state.teams)) {
          if (team.invites[normalized] !== undefined) found = { team, invite: team.invites[normalized] }
        }
        if (found === undefined) throw new Error('unknown or already redeemed invitation code')
        const { team, invite } = found
        if (inviteExpired(invite)) throw new Error('invitation code expired')
        team.members[sessionId] = {
          sessionId,
          name: invite.memberName,
          role: invite.role,
          preset: invite.preset ?? null,
          joinedAt: nowIso(),
        }
        recordTeamEvent(team, 'join', invite.memberName, `redeemed an ${invite.role} invitation`)
        delete team.invites[normalized]
        const pending = []
        if (invite.note !== '') pending.push(`Instruction from the Lead: ${invite.note}`)
        queue(store.state, team, sessionId, envelope(team, team.members[sessionId], [
          `You joined team "${team.name}" as ${invite.role}.`,
          ...(team.goal === '' ? [] : [`Goal: ${team.goal}`]),
          ...pending,
          'Read the board with desk_task_list. Task changes do not wake you: the team sends a message when your work is ready.',
          'Call the desk_* tools directly from this Session.',
          TOOL_RULE,
        ].join('\n'), { kind: 'notice', from: 'board' }))
        store.save()
        flush(ctx, store.state)
        store.save()
        return {
          team: team.id,
          name: team.name,
          goal: team.goal,
          member: invite.memberName,
          role: invite.role,
          brief: ROLE_BRIEF[invite.role],
          roster: Object.values(team.members).map((member) => ({ name: member.name, role: member.role })),
        }
      },
    },
    {
      name: 'desk_staff',
      description: 'Start a new member Session in this process with its role preset already composed, then hand it the kickoff message. This is how a team grows while nobody is typing.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          role: { type: 'string', enum: ROLES, description: 'Role the new member takes.' },
          memberName: { type: 'string', description: 'Name the member answers to inside the team.' },
          note: { type: 'string', description: 'First instruction from the Lead, delivered with the role brief.' },
        },
        required: ['role', 'memberName'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_staff: this runs on the team host; only the host can start Sessions')
        const sessionId = requireCaller(exec)
        const team = teamOfSession(store.state, sessionId)
        if (team === undefined) throw new Error('this Session is not a member of any team')
        if (!isManager(team, sessionId)) {
          throw new Error('only the Lead, the PM, or the team creator can staff a team')
        }
        return await staffMember(team, args, {
          cwd: exec.agent.session.header?.cwd,
          route: exec.agent.model?.current(),
        })
      },
    },
    {
      name: 'desk_dismiss',
      description: 'Remove a member from the team. A member the team started is stopped and its Session closes; a member who joined by hand only loses membership. Its unfinished tasks return to the board unowned.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          to: { type: 'string', description: 'Member name or session id to remove.' },
        },
        required: ['to'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_dismiss: this runs on the team host; a member cannot dismiss anyone')
        const sessionId = requireCaller(exec)
        const team = teamOfSession(store.state, sessionId)
        if (team === undefined) throw new Error('this Session is not a member of any team')
        if (!isManager(team, sessionId)) {
          throw new Error('only the Lead, the PM, or the team creator can dismiss a member')
        }
        const member = resolveMember(store.state, team, args.to, sessionId)
        if (member === undefined) throw new Error(`no member "${args.to}" in this team`)
        if (member.sessionId === sessionId) throw new Error('a member cannot dismiss itself')

        const { released, stopped } = await dismissMember(store, team, member, staffedHandles)
        return {
          team: team.id,
          dismissed: member.name,
          role: member.role,
          origin: member.staffed === true ? 'staffed' : 'joined',
          stopped,
          released,
          note: member.staffed === true
            ? 'Its Session is closed; the transcript stays on disk.'
            : 'The Session belongs to its owner and keeps running; it simply left the team.',
        }
      },
    },
    {
      name: 'desk_seat_revive',
      description: 'Bring a seat back after a restart when its Session is gone but the work is still assigned to it: mark it staffed and resume the same Session, so its cards and queued messages keep their owner. A seat that joined from another Host is refused — open that Session instead.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Team that owns the seat. Defaults to the caller\'s team.' },
          name: { type: 'string', description: 'Seat name on the board, e.g. "pm".' },
        },
        required: ['name'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_seat_revive: this runs on the team host; ask the Lead to revive the seat')
        const sessionId = requireCaller(exec)
        const { team } = managedTeam(store.state, args.teamId, sessionId, 'only the Lead, the PM, or the team creator can revive a seat')
        const member = Object.values(team.members).find(
          (entry) => entry.name.toLowerCase() === String(args.name).toLowerCase(),
        )
        if (member === undefined) throw new Error(`no seat named "${args.name}" in this team`)
        if (member.remote === true) {
          throw new Error(`"${member.name}" joined from another Host; open that Session instead of resuming it here`)
        }
        const wasStaffed = member.staffed === true
        const alreadyLive = ctx.agents.get(member.sessionId) !== undefined
        // Records written before the flag existed cannot be told apart from a
        // hand-joined seat, so revival is a decision a person asks for, not a
        // guess the boot pass makes on its own.
        if (!alreadyLive) {
          member.staffed = true
          repairCooldown.delete(member.sessionId)
          await repairStaffed(ctx, { force: true })
        } else if (!wasStaffed) {
          member.staffed = true
          store.save()
        }
        const online = ctx.agents.get(member.sessionId) !== undefined
        if (online) recordTeamEvent(team, 'revive', speakerName(team, sessionId), `revived the ${member.name} seat`)
        if (!online) {
          if (!alreadyLive) {
            member.staffed = wasStaffed
            store.save()
          }
          throw new Error(`could not resume "${member.name}" (${member.sessionId}); its transcript may be gone — re-staff the seat instead`)
        }
        return {
          team: team.id,
          seat: member.name,
          session: member.sessionId,
          online,
          repaired: wasStaffed ? false : true,
          note: alreadyLive
            ? 'The Session is already running; it is now marked staffed, so a restart will bring it back.'
            : 'The Session was resumed and is marked staffed; work assigned to it can be dispatched again.',
        }
      },
    },
    {
      name: 'desk_roster',
      description: 'Show one team: goal, members with their preset and live state, open tasks, and count of undelivered messages.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Team to inspect. Defaults to the caller\'s team.' },
        },
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.board()
        const sessionId = requireCaller(exec)
        // Reading a team is not joining it: a window with no seat may look at
        // the board it dispatches into, as long as it names the team.
        const team = args.teamId === undefined
          ? teamOfSession(store.state, sessionId)
          : store.state.teams[args.teamId]
        if (team === undefined) {
          throw new Error(args.teamId === undefined
            ? 'this Session is not a member of any team'
            : `unknown team "${args.teamId}"`)
        }
        return {
          team: team.id,
          name: team.name,
          goal: team.goal,
          members: Object.values(team.members).map((member) => memberView(ctx, member)),
          tasks: Object.values(team.tasks).map((task) => ({
            ...taskView(store.state, task),
            note: task.note ?? '',
            thread: (task.thread ?? []).slice(-5),
            verifyNote: task.verifyNote ?? '',
            acceptNote: task.acceptNote ?? '',
          })),
          projects: Object.values(team.projects ?? {}).map((project) => projectView(team, project)),
          pendingInvites: Object.keys(team.invites).length,
          outbox: store.state.outbox.filter((item) => item.teamId === team.id).length,
        }
      },
    },
    {
      name: 'desk_project_create',
      description: 'Open a project: one requirement the team delivers. Work inside it is grouped by kind (clarify, frontend, backend, test, other) with desk_group_create, and each group holds tasks.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Team that owns the project. Defaults to the caller\'s team.' },
          name: { type: 'string', description: 'Project label, e.g. "Personal site 1.0".' },
          goal: { type: 'string', description: 'What this project must deliver, and what is out of scope.' },
        },
        required: ['name'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_project_create: this runs on the team host; ask the Lead to open the project')
        const sessionId = requireCaller(exec)
        const { team } = managedTeam(store.state, args.teamId, sessionId, 'only the Lead, the PM, or the team creator can open a project')
        const project = createProjectIn(team, { name: args.name, goal: args.goal })
        store.save()
        return { project: projectView(team, project), next: 'Add groups with desk_group_create (clarify / frontend / backend / test), then tasks with desk_task_create and a group.' }
      },
    },
    {
      name: 'desk_group_create',
      description: 'Add a group to a project. A group is one kind of work (requirement clarification, front end, back end, tests) and carries the lane its tasks inherit. Groups may depend on other groups: a group waits until every task in the groups it names is done.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Team that owns the project. Defaults to the caller\'s team.' },
          project: { type: 'string', description: 'Project id or name.' },
          kind: { type: 'string', enum: GROUP_KINDS, description: 'What kind of work this group holds. Decides the default lane.' },
          name: { type: 'string', description: 'Label shown on the board. Defaults to the kind label.' },
          description: { type: 'string', description: 'What this group covers, and what it does not.' },
          lane: { type: 'string', enum: ROLES, description: 'Lane its tasks inherit. Defaults from kind: clarify→pm, frontend/backend→dev, test→tester.' },
          dependsOnGroups: { type: 'array', items: { type: 'string' }, description: 'Group ids this group waits for. Every task in those groups must be done before its own tasks are offered.' },
        },
        required: ['project', 'kind'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_group_create: this runs on the team host; ask the Lead to plan the project')
        const sessionId = requireCaller(exec)
        const { team } = managedTeam(store.state, args.teamId, sessionId, 'only the Lead, the PM, or the team creator can add groups')
        const project = resolveProject(team, args.project)
        if (project === undefined) throw new Error(`unknown project "${args.project}"`)
        for (const groupId of args.dependsOnGroups ?? []) {
          if (groupOf(team, groupId) === undefined) throw new Error(`unknown group "${groupId}"`)
        }
        // A ring of groups is the same deadlock as a ring of tasks: everything
        // waits, nothing dispatches, and the board only says "blocked".
        assertAcyclic({ ...(project.groups ?? {}), '__new': { deps: args.dependsOnGroups ?? [] } }, 'group')
        const group = createGroupIn(team, project, args)
        store.save()
        const view = projectView(team, project).groups.find((entry) => entry.id === group.id)
        return { project: project.name, group: view, next: 'Add tasks to it with desk_task_create and group: "' + group.id + '".' }
      },
    },
    {
      name: 'desk_plan',
      description: 'Open a project, its groups, and their tasks in one call. Tasks may wait on other tasks and groups may wait on other groups, all referenced by the keys you choose here. Use this to turn one requirement into a plan without twelve round-trips.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Team that owns the project. Defaults to the caller\'s team.' },
          project: {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: { type: 'string', description: 'Project label.' },
              goal: { type: 'string', description: 'What it delivers, and what is out of scope.' },
            },
            required: ['name'],
          },
          groups: {
            type: 'array',
            description: 'Groups of work, in planning order.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', description: 'Short key used by tasks and later groups, e.g. "ui".' },
                kind: { type: 'string', enum: GROUP_KINDS },
                name: { type: 'string' },
                description: { type: 'string' },
                lane: { type: 'string', enum: ROLES },
                dependsOn: { type: 'array', items: { type: 'string' }, description: 'Keys of groups this one waits for.' },
              },
              required: ['key', 'kind'],
            },
          },
          tasks: {
            type: 'array',
            description: 'Executable tasks. Dependencies only need to name work that is not done yet; a task with none can start immediately, in parallel with its siblings.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', description: 'Short key other tasks use in dependsOn. Defaults to the index.' },
                group: { type: 'string', description: 'Group key from this plan.' },
                title: { type: 'string' },
                detail: { type: 'string' },
                acceptance: { type: 'string', description: 'Required. The command to run and the result that proves the task is done. A plan task without one is refused.' },
                lane: { type: 'string', enum: ROLES, description: 'Overrides the group lane.' },
                assignee: { type: 'string', description: 'Member name, when the plan knows who owns it.' },
                scope: { type: 'array', items: { type: 'string' } },
                dependsOn: { type: 'array', items: { type: 'string' }, description: 'Task keys in this plan, or existing task ids.' },
                needConfirm: { type: 'boolean', description: 'Hold this card for a person to approve in the Inbox before its owner may claim it.' },
                priority: { type: 'string', enum: PRIORITIES, description: 'How urgent the work is: low, normal, high, urgent.' },
                dueAt: { type: 'string', description: 'Deadline as an ISO date; the board marks the card overdue after it.' },
                estimateMinutes: { type: 'number', description: 'Estimated effort in minutes.' },
                template: { type: 'string', description: 'Name of a saved template whose brief this card starts from; explicit fields still win.' },
                parent: { type: 'string', description: 'Existing task id to hang this card under as a subtask.' },
              },
              required: ['title'],
            },
          },
        },
        required: ['project'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_plan: this runs on the team host; ask the Lead to plan the project')
        const sessionId = requireCaller(exec)
        const { team, identity } = managedTeam(store.state, args.teamId, sessionId, 'only the Lead, the PM, or the team creator can plan work')
        const groupKeys = new Set()
        for (const entry of args.groups ?? []) {
          if (groupKeys.has(entry.key)) throw new Error(`duplicate group key "${entry.key}"`)
          groupKeys.add(entry.key)
        }
        for (const entry of args.groups ?? []) {
          for (const dep of entry.dependsOn ?? []) {
            if (!groupKeys.has(dep)) throw new Error(`group "${entry.key}" depends on unknown group key "${dep}"`)
          }
        }
        const taskKeys = new Set()
        for (const entry of args.tasks ?? []) {
          const key = entry.key ?? `t${taskKeys.size + 1}`
          if (taskKeys.has(key)) throw new Error(`duplicate task key "${key}"`)
          // A card with no acceptance check cannot be verified, so it must not
          // reach the open queue: the owner would be asked to take a brief whose
          // done-ness nobody can test. Checked before anything is created, so a
          // refused plan leaves the board untouched.
          if (typeof entry.acceptance !== 'string' || entry.acceptance.trim() === '') {
            throw new Error(`task "${key}" has no acceptance check; say what command proves it is done and what result to expect (desk_task_create may file a loose card later)`)
          }
          taskKeys.add(key)
        }
        // Draft against a copy: a bad dependency, group or cycle must leave the
        // board exactly as it was. Committing half a plan and relying on the
        // next successful call to persist it is how a broken project appears
        // after an unrelated action.
        const draft = structuredClone(team)
        const project = createProjectIn(draft, args.project)
        const groupsByKey = new Map()
        for (const entry of args.groups ?? []) {
          groupsByKey.set(entry.key, createGroupIn(draft, project, entry))
        }
        for (const entry of args.groups ?? []) {
          const group = groupsByKey.get(entry.key)
          group.deps = (entry.dependsOn ?? []).map((key) => groupsByKey.get(key).id)
        }
        const tasksByKey = new Map()
        const created = []
        for (const [index, entry] of (args.tasks ?? []).entries()) {
          const key = entry.key ?? `t${index + 1}`
          const group = entry.group === undefined ? undefined : groupsByKey.get(entry.group)
          if (entry.group !== undefined && group === undefined) throw new Error(`task "${key}" names unknown group "${entry.group}"`)
          const task = createTaskIn(store.state, draft, {
            ...entry,
            projectId: project.id,
            group: group?.id,
            dependsOn: [],
          }, identity)
          tasksByKey.set(key, task)
          created.push({ key, task })
        }
        for (const [index, entry] of (args.tasks ?? []).entries()) {
          const key = entry.key ?? `t${index + 1}`
          const task = tasksByKey.get(key)
          task.deps = (entry.dependsOn ?? []).map((dep) => {
            if (tasksByKey.has(dep)) return tasksByKey.get(dep).id
            if (draft.tasks[dep] !== undefined) return dep
            throw new Error(`task "${key}" depends on unknown task "${dep}"`)
          })
        }
        assertAcyclic(draft.tasks)
        assertAcyclic(project.groups, 'group')
        // One commit: the project, its groups and every card land together.
        team.projects = draft.projects
        team.tasks = draft.tasks
        store.save()
        const view = projectView(team, project)
        return {
          project: view,
          groups: view.groups.map((group) => ({ id: group.id, name: group.name, kind: group.kind, lane: group.lane, deps: group.deps })),
          tasks: created.map(({ key, task }) => ({ key, id: task.id, title: task.title, group: task.groupId, lane: task.lane, deps: task.deps, owner: task.assigneeName })),
          ready: created.filter(({ task }) => readyToDispatch(team, task) && task.assignee !== null).map(({ key }) => key),
        }
      },
    },
    {
      name: 'desk_task_create',
      description: 'Add a task to the board. Name a group to place it in a project: the task inherits the group lane and waits for the group dependencies. A task is dispatchable when its owner resolves, its own dependencies are done, and the groups it waits for are done.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          title: { type: 'string', description: 'Imperative one-line task.' },
          detail: { type: 'string', description: 'Context the owner cannot infer from the repository.' },
          acceptance: { type: 'string', description: 'Command to run and the result that proves the task is done.' },
          lane: { type: 'string', enum: ROLES, description: 'Lane that must own it. The board picks the member composed for that lane if no assignee is named.' },
          preset: { type: 'string', description: 'Preset id instead of a lane; resolved against this team\'s lane map.' },
          project: { type: 'string', description: 'Project id or name this task belongs to. Required when group is a kind rather than a group id.' },
          group: { type: 'string', description: 'Group id, or a group kind (clarify, frontend, backend, test, other) inside the project. The task inherits the group lane and waits for the group dependencies.' },
          assignee: { type: 'string', description: 'Member name that owns the task. Omit to let the lane route it.' },
          dependsOn: { type: 'array', items: { type: 'string' }, description: 'Task ids this task waits for. A dependency is satisfied only by an accepted task.' },
          scope: { type: 'array', items: { type: 'string' }, description: 'Workspace paths the owner may modify.' },
          confirm: { type: 'boolean', description: 'File the card even though it has no acceptance check. Only when a person explicitly wants a loose card; the tester cannot verify it until it is amended.' },
          needConfirm: { type: 'boolean', description: 'Require a person at the board Inbox to approve this brief before the assigned member may claim it. The ask carries the brief and is answered in the Inbox; the member is told to wait until then.' },
          priority: { type: 'string', enum: PRIORITIES, description: 'How urgent the work is: low, normal (default), high, urgent.' },
          dueAt: { type: 'string', description: 'Deadline as an ISO date. The board marks the card overdue after it.' },
          parent: { type: 'string', description: 'Id of the task this one is a subtask of. A parent cannot be accepted while it has open subtasks.' },
          template: { type: 'string', description: 'Name of a saved template whose lane, detail, acceptance, scope, priority and estimate this card starts from. Explicit arguments still win.' },
          estimateMinutes: { type: 'number', description: 'Estimated effort in minutes, so a plan can be weighed before it is taken.' },
        },
        required: ['title'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_task_create: this runs on the team host; ask the Lead to add work')
        const sessionId = requireCaller(exec)
        const team = teamOfSession(store.state, sessionId)
        if (team === undefined) throw new Error('this Session is not a member of any team')
        if (!isManager(team, sessionId)) throw new Error('only the Lead, the PM, or the team creator can add tasks')
        const task = createTaskIn(store.state, team, args, sessionId)
        store.save()
        return { task: taskView(store.state, task), ready: task.assignee !== null && depsDone(team, task) }
      },
    },
    {
      name: 'desk_task_list',
      description: 'List team tasks with status, owner, revision, and blocking dependencies.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Team to list. Defaults to the caller\'s team.' },
          assignee: { type: 'string', description: 'Only tasks owned by this member name. "me" selects the caller.' },
          status: { type: 'string', enum: TASK_STATUSES, description: 'Only tasks in this state.' },
        },
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.board()
        const sessionId = requireCaller(exec)
        const team = args.teamId === undefined
          ? teamOfSession(store.state, sessionId)
          : requireTeam(store.state, args.teamId, sessionId)
        if (team === undefined) throw new Error('this Session is not a member of any team')
        const owner = args.assignee === undefined ? undefined : resolveMember(store.state, team, args.assignee, sessionId)
        if (args.assignee !== undefined && owner === undefined) throw new Error(`unknown member "${args.assignee}"`)
        const tasks = Object.values(team.tasks)
          .filter((task) => owner === undefined || task.assignee === owner.sessionId)
          .filter((task) => args.status === undefined || task.status === args.status)
          .map((task) => taskView(store.state, task))
        return { team: team.id, tasks }
      },
    },
    {
      name: 'desk_workbench',
      description: 'Read the whole workbench compactly - teams, projects, groups and cards (lanes, owners, statuses, acceptance checks, dependencies, blocked state) - so a Session recognising a requirement can tell whether the work is already on the board and which project or group it belongs to. Any Session can call it read-only; file recognised tasks into the workbench with desk_dispatch.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Only this team; omit for every team.' },
          project: { type: 'string', description: 'Only this project (id or name); omit for every project.' },
        },
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        requireCaller(exec)
        if (memberClient !== null) return workbenchDigest(await remoteSnapshot(), args)
        return workbenchDigest(boardSnapshot(), args)
      },
    },
    {
      name: 'desk_dispatch',
      description: 'File recognised tasks straight into the workbench: several cards in one call, ordering written as key + dependsOn, and a project or group fills in the lane. Cards follow the same rules as the board (assignee resolution, dependencies, acceptance checks), and can be dispatched immediately. The team Lead/PM, or an owner working in their own window with no seat, may call it; a member cannot add work for itself. Claiming, completing, verifying and final acceptance then follow on the workbench.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Team to file into. Omit when you hold a seat (your own team is used); with no seat and exactly one team it is picked automatically.' },
          dispatch: { type: 'boolean', description: 'Run one dispatch pass right after filing, handing ready cards to idle members. Default false; the timer dispatches.' },
          tasks: {
            type: 'array',
            minItems: 1,
            description: 'Tasks to file; each item is one card.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', description: 'Short reference used by other tasks in dependsOn.' },
                title: { type: 'string', description: 'One imperative line.' },
                detail: { type: 'string', description: 'Context the owner cannot infer from the repository.' },
                acceptance: { type: 'string', description: 'The command to run and the result that proves it; a card without one is asked to add it at intake.' },
                lane: { type: 'string', enum: ROLES, description: 'lead / pm / dev / tester; omitted, it comes from the group or the assignee.' },
                assignee: { type: 'string', description: 'Member name or "me"; omitted, the lane routes it.' },
                scope: { type: 'array', items: { type: 'string' }, description: 'Paths the owner may write.' },
                project: { type: 'string', description: 'Project id or name.' },
                group: { type: 'string', description: 'Group id, name or kind (clarify/frontend/backend/test/other).' },
                dependsOn: { type: 'array', items: { type: 'string' }, description: 'Keys in this batch, or ids of existing tasks.' },
                confirm: { type: 'boolean', description: 'File the card even without an acceptance check (only when a person explicitly wants an incomplete card).' },
                needConfirm: { type: 'boolean', description: 'A person at the panel Inbox must approve this card before the owner may claim it; until then the member waits and does not start.' },
                priority: { type: 'string', enum: PRIORITIES, description: 'low / normal / high / urgent.' },
                dueAt: { type: 'string', description: 'Deadline as an ISO date; the card counts as overdue after it.' },
                estimateMinutes: { type: 'number', description: 'Estimated effort in minutes, so a plan can be weighed before intake.' },
                template: { type: 'string', description: 'Team template name: lane, brief, acceptance, scope, priority and estimate start from it; explicit fields still win.' },
                parent: { type: 'string', description: 'Id of an existing task to use as this card\'s parent (subtask).' },
              },
              required: ['title'],
            },
          },
        },
        required: ['tasks'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_dispatch: this runs on the team host; ask the Lead to add work')
        const sessionId = requireCaller(exec)
        let team
        if (args.teamId !== undefined) {
          team = store.state.teams[args.teamId]
          if (team === undefined) throw new Error(`unknown team "${args.teamId}"`)
        } else {
          const own = teamOfSession(store.state, sessionId)
          if (own === undefined) {
            throw new Error('this Session is not a member of any team; join the team that owns the workbench, or file the work from its board panel')
          }
          team = own
        }
        const identity = dispatchIdentity(store.state, team, sessionId)
        const items = Array.isArray(args.tasks) ? args.tasks : []
        if (items.length === 0) throw new Error('desk_dispatch needs at least one task')
        const drafts = dispatchTasks(store.state, team, items, identity)
        store.save()
        const created = drafts.map(({ key, task }) => ({
          key,
          id: task.id,
          title: task.title,
          lane: task.lane ?? null,
          owner: task.assigneeName ?? null,
          project: task.projectId ?? null,
          group: task.groupId ?? null,
          deps: [...task.deps],
          ready: readyToDispatch(team, task) && task.assignee !== null,
        }))
        const dispatched = args.dispatch === true ? await teamPass(team.id) : null
        return {
          team: team.id,
          created,
          dispatch: dispatched,
          workbench: workbenchDigest(boardSnapshot(), { teamId: team.id }),
          next: 'Tasks are on the workbench. Members claim and complete them, the tester verifies, and the Lead accepts — watch desk_workbench for progress and answer decisions with desk_answer.',
        }
      },
    },
    {
      name: 'desk_task_update',
      description: 'Change a task. An offered brief is answered before it is worked: claim it, counter it with the change you need, or decline it with a reason. Then claim → complete → verify → accept. Every change returns the committed revision.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          taskId: { type: 'string', description: 'Task to change.' },
          action: { type: 'string', enum: ['claim', 'counter', 'decline', 'assign', 'complete', 'verify', 'accept', 'release', 'reopen', 'amend', 'log', 'withdraw', 'restore', 'attach', 'detach', 'delete'], description: 'Mutation to apply. claim takes the brief; counter sends it back with a change; decline refuses it; assign re-routes it (manager); complete submits for verification; verify passes verification; accept closes it; release hands it back unowned; reopen sends it back with a reason; amend rewrites the brief (including priority, dueAt and estimateMinutes); log adds effort spent; withdraw sets the card aside without deleting it; restore brings it back; delete removes a card filed by mistake.' },
          expectedRevision: { type: 'integer', description: 'The revision you last read. When supplied it is a compare-and-swap: a stale value is rejected instead of overwriting newer work.' },
          note: { type: 'string', description: 'Evidence for complete, the command run for verify, the failing command for reopen, the reason for counter, decline or release, or the decision for amend.' },
          confirm: { type: 'boolean', description: 'claim: set only after your human agreed to take a brief that has no write scope or no acceptance check. The Host refuses an unconfirmed claim on such a brief.' },
          title: { type: 'string', description: 'amend: new one-line title.' },
          detail: { type: 'string', description: 'amend: new detail.' },
          acceptance: { type: 'string', description: 'amend: new acceptance check. counter: the check this brief is missing.' },
          lane: { type: 'string', enum: ROLES, description: 'amend: move the task to another lane.' },
          assignee: { type: 'string', description: 'assign: member name or session id. An empty string returns the card to the board unowned.' },
          project: { type: 'string', description: 'amend: project id or name to re-home the card. Pass an empty string to detach it from a project.' },
          group: { type: 'string', description: 'amend: group id, name or kind inside the project.' },
          scope: { type: 'array', items: { type: 'string' }, description: 'amend: new allowed write paths. counter: the paths this brief should name.' },
          dependsOn: { type: 'array', items: { type: 'string' }, description: 'amend: replace the dependency list.' },
          priority: { type: 'string', enum: PRIORITIES, description: 'amend: how urgent this is (low, normal, high, urgent).' },
          dueAt: { type: 'string', description: 'amend: the deadline as an ISO date; pass an empty string to clear it.' },
          estimateMinutes: { type: 'number', description: 'amend: estimated effort in minutes.' },
          minutes: { type: 'number', description: 'log: how long the work took, added to the card\'s total.' },
          label: { type: 'string', description: 'attach: a short name for the linked file.' },
          url: { type: 'string', description: 'attach: an http(s) link to the file (the board keeps references, not binaries).' },
          attachmentId: { type: 'string', description: 'detach: the attachment id to remove.' },
        },
        required: ['taskId', 'action'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.task(args)
        return taskAction(store, ctx, requireCaller(exec), args)
      },
    },
    {
      name: 'desk_doc_put',
      description: 'Create or replace one project document (Markdown, single-level name). PM and Lead only; a dev or tester seat is refused. Pass expectedRevision to fail instead of overwriting a version someone else wrote first.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'Project the document belongs to.' },
          path: { type: 'string', description: 'Single-level file name, lowercase, ending in .md (e.g. brief.md).' },
          body: { type: 'string', description: 'Markdown text, at most 65536 bytes.' },
          expectedRevision: { type: 'integer', description: 'Optimistic lock: fail with a revision conflict unless the current revision equals this.' },
        },
        required: ['projectId', 'path', 'body'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.docPut(args)
        const sessionId = requireCaller(exec)
        const team = teamOfProject(store.state, String(args.projectId ?? ''))
        if (team === undefined) throw docError(404, `unknown project: ${args.projectId}`)
        const result = docPut(store, team, sessionId, args)
        deliverDocNotices()
        return result
      },
    },
    {
      name: 'desk_doc_get',
      description: 'Read one project document: its text plus the revision, sha256 and byte count of the stored version.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'Project the document belongs to.' },
          path: { type: 'string', description: 'Single-level file name, e.g. brief.md.' },
        },
        required: ['projectId', 'path'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.docGet(String(args.projectId ?? ''), String(args.path ?? ''))
        const sessionId = requireCaller(exec)
        const team = teamOfProject(store.state, String(args.projectId ?? ''))
        if (team === undefined) throw docError(404, `unknown project: ${args.projectId}`)
        return docGet(store, team, sessionId, args)
      },
    },
    {
      name: 'desk_doc_list',
      description: 'List a project\'s documents as metadata only (path, revision, sha256, bytes, who and when), sorted by path. Never returns the text.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'Project to list.' },
        },
        required: ['projectId'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.docList(String(args.projectId ?? ''))
        const sessionId = requireCaller(exec)
        const team = teamOfProject(store.state, String(args.projectId ?? ''))
        if (team === undefined) throw docError(404, `unknown project: ${args.projectId}`)
        return docList(store, team, sessionId, args)
      },
    },
    {
      name: 'desk_doc_delete',
      description: 'Delete one project document. PM and Lead only. The index row goes with the file, and rebuilding the same path starts again at revision 1.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'Project the document belongs to.' },
          path: { type: 'string', description: 'Single-level file name, e.g. brief.md.' },
          expectedRevision: { type: 'integer', description: 'Optimistic lock: fail with a revision conflict unless the current revision equals this.' },
        },
        required: ['projectId', 'path'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.docDelete(args)
        const sessionId = requireCaller(exec)
        const team = teamOfProject(store.state, String(args.projectId ?? ''))
        if (team === undefined) throw docError(404, `unknown project: ${args.projectId}`)
        const result = docDelete(store, team, sessionId, args)
        deliverDocNotices()
        return result
      },
    },
    {
      name: 'desk_template_save',
      description: 'Save a reusable brief shape for this team: lane, detail, acceptance check, scope, priority and estimate. desk_task_create can then take template: "name" instead of retyping it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Team that owns the template. Defaults to the caller\'s team.' },
          name: { type: 'string', description: 'Template name, e.g. "Integrate an endpoint". Saving an existing name updates it.' },
          lane: { type: 'string', enum: ROLES, description: 'Lane the card is routed to.' },
          detail: { type: 'string', description: 'The brief text new cards start from.' },
          acceptance: { type: 'string', description: 'The acceptance check new cards start from.' },
          scope: { type: 'array', items: { type: 'string' }, description: 'Write scope new cards start from.' },
          priority: { type: 'string', enum: PRIORITIES, description: 'Default priority.' },
          estimateMinutes: { type: 'number', description: 'Default estimate in minutes.' },
        },
        required: ['name'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_template_save: this runs on the team host; ask the Lead to save it')
        const sessionId = requireCaller(exec)
        const { team } = managedTeam(store.state, args.teamId, sessionId, 'only the Lead, the PM, or the team creator can save a template')
        const templates = (team.templates ??= {})
        const name = String(args.name ?? '').trim()
        if (name === '') throw new Error('a template needs a name')
        const existing = Object.values(templates).find((entry) => entry.name.toLowerCase() === name.toLowerCase())
        const entry = {
          id: existing?.id ?? uniqueId('tpl', (id) => templates[id] !== undefined),
          name: name.slice(0, 60),
          lane: args.lane === undefined ? existing?.lane ?? null : templateLane(args.lane),
          detail: args.detail ?? existing?.detail ?? '',
          acceptance: args.acceptance ?? existing?.acceptance ?? '',
          scope: args.scope ?? existing?.scope ?? [],
          priority: args.priority === undefined ? existing?.priority ?? 'normal' : normalizePriority(args.priority),
          estimateMinutes: args.estimateMinutes === undefined
            ? existing?.estimateMinutes ?? null
            : normalizeMinutes(args.estimateMinutes, 'estimateMinutes'),
          createdAt: existing?.createdAt ?? nowIso(),
          createdBy: existing?.createdBy ?? speakerName(team, sessionId),
        }
        templates[entry.id] = entry
        store.save()
        return { template: entry, updated: existing !== undefined }
      },
    },
    {
      name: 'desk_doc_history',
      description: 'List the versions a project document kept, newest first. Every write keeps the version it replaced, up to five.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'Project the document belongs to.' },
          path: { type: 'string', description: 'Single-level file name, e.g. brief.md.' },
        },
        required: ['projectId', 'path'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.docHistory(args.projectId, args.path)
        const sessionId = requireCaller(exec)
        const team = teamOfProject(store.state, String(args.projectId ?? ''))
        if (team === undefined) throw docError(404, `unknown project: ${args.projectId}`)
        return docHistory(store, team, sessionId, args)
      },
    },
    {
      name: 'desk_doc_restore',
      description: 'Bring one kept version back as a new revision of the same document. PM and Lead only.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'Project the document belongs to.' },
          path: { type: 'string', description: 'Single-level file name, e.g. brief.md.' },
          revision: { type: 'integer', description: 'The version to bring back, as desk_doc_history reported it.' },
          expectedRevision: { type: 'integer', description: 'Optimistic lock on the current revision.' },
        },
        required: ['projectId', 'path', 'revision'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_doc_restore: this runs on the team host; ask the Lead to restore it')
        const sessionId = requireCaller(exec)
        const team = teamOfProject(store.state, String(args.projectId ?? ''))
        if (team === undefined) throw docError(404, `unknown project: ${args.projectId}`)
        const result = docRestore(store, team, sessionId, args)
        deliverDocNotices()
        return result
      },
    },
    {
      name: 'desk_doc_publish',
      description: 'Approve a draft document. A draft is not pushed to the seats in a work order until it is published.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          projectId: { type: 'string', description: 'Project the document belongs to.' },
          path: { type: 'string', description: 'Single-level file name, e.g. brief.md.' },
          expectedRevision: { type: 'integer', description: 'Optimistic lock on the current revision.' },
        },
        required: ['projectId', 'path'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_doc_publish: this runs on the team host')
        const sessionId = requireCaller(exec)
        const team = teamOfProject(store.state, String(args.projectId ?? ''))
        if (team === undefined) throw docError(404, `unknown project: ${args.projectId}`)
        const result = docPublish(store, team, sessionId, args)
        deliverDocNotices()
        return result
      },
    },
    {
      name: 'desk_send',
      description: 'Send a message to another member. Pass taskId to attach it to a task: the message also lands in that task\'s thread on the board.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          to: { type: 'string', description: 'Member name, or "me".' },
          message: { type: 'string', description: 'Message body.' },
          taskId: { type: 'string', description: 'Task this message is about, so it is filed with the work.' },
        },
        required: ['to', 'message'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.send(args.to, args.message, args.taskId)
        return sendMessage(store, ctx, requireCaller(exec), args.to, args.message, undefined, args.taskId)
      },
    },
    {
      name: 'desk_ask',
      description: 'Ask another member for a decision. Returns a request id immediately; the answer arrives later as a message from that member.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          to: { type: 'string', description: 'Member name who must decide.' },
          question: { type: 'string', description: 'Question with the options and the consequence of each.' },
          taskId: { type: 'string', description: 'Task this decision is about, so the question is filed with the work.' },
        },
        required: ['to', 'question'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.ask(args.to, args.question, args.taskId)
        return askMember(store, ctx, requireCaller(exec), args.to, args.question, undefined, args.taskId)
      },
    },
    {
      name: 'desk_answer',
      description: 'Answer a pending decision request addressed to this Session. The asker receives the answer as a message.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          askId: { type: 'string', description: 'Request id from the incoming question.' },
          answer: { type: 'string', description: 'The decision, plus any constraint the asker must now respect.' },
        },
        required: ['askId', 'answer'],
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      execute(args, exec) {
        if (memberClient !== null) return memberClient.answer(args.askId, args.answer)
        return answerAsk(store, ctx, requireCaller(exec), args.askId, args.answer)
      },
    },
    {
      name: 'desk_tick',
      description: 'Run one dispatch pass now: bring staffed members back, send work orders for ready tasks whose owner is live and idle, and deliver queued messages to members that came online.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          teamId: { type: 'string', description: 'Limit the pass to one team. Defaults to every team.' },
        },
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        if (memberClient !== null) throw new Error('desk_tick: the dispatch pass runs on the team host')
        requireCaller(exec)
        if (args.teamId !== undefined && store.state.teams[args.teamId] === undefined) {
          throw new Error(`unknown team "${args.teamId}"`)
        }
        const result = await teamPass(args.teamId)
        return { ...result, pending: store.state.outbox.length }
      },
    },
  ]

  for (const tool of tools) ctx.tools.register(tool)

  /**
   * The assistant message behind the two chat buttons. `sessionQuery` is an
   * optional Host service; when it is present, `inspectSession` prepares the
   * live or persisted Session and runs a detached getter over its derived
   * messages. The getter only reads, so it is safe to fold here.
   */
  async function assistantText(sessionId, messageId) {
    const query = typeof ctx.get === `function` ? ctx.get(`sessionQuery`) : undefined
    if (query === undefined || typeof query.inspectSession !== `function`) {
      throw new Error(`this Host has no sessionQuery service; cannot read the message`)
    }
    return await query.inspectSession(sessionId, (session) => {
      const messages = typeof session.deriveMessages === `function` ? session.deriveMessages() : []
      const message = messages.find((entry) => entry !== null && entry !== undefined && entry.id === messageId)
      if (message === undefined) return ``
      const blocks = Array.isArray(message.content) ? message.content : []
      return blocks
        .filter((block) => block !== null && block !== undefined && block.type === `text` && typeof block.text === `string`)
        .map((block) => block.text)
        .join(`\n`)
    })
  }

  /**
   * The two actions offered under every assistant message: load the workbench
   * context, or decompose what the message says into workbench cards. Both are
   * read/draft on a member DSH and write only on the team Host.
   */
  async function runMessageAction(request) {
    const args = request !== null && typeof request === `object` ? request : {}
    const sessionId = args.sessionId
    if (typeof sessionId !== `string` || sessionId === ``) {
      throw new Error(`messageAction needs a sessionId`)
    }
    const op = args.op
    if (op === `context`) {
      if (memberClient !== null) return { ok: true, workbench: workbenchDigest(await remoteSnapshot()) }
      return { ok: true, workbench: workbenchDigest(boardSnapshot()) }
    }
    if (op !== `decompose`) throw new Error(`unknown message action "${String(op)}"`)
    if (memberClient !== null) throw new Error(`decompose runs on the team Host; ask the Lead`)
    const messageId = args.messageId
    if (typeof messageId !== `string` || messageId === ``) {
      throw new Error(`decompose needs a messageId`)
    }
    const text = await assistantText(sessionId, messageId)
    if (text.trim() === ``) throw new Error(`this message has no text to decompose`)
    const tasks = parseTasksFromText(text)
    if (tasks.length === 0) throw new Error(`no tasks found in this message`)

    let team
    if (typeof args.teamId === `string` && args.teamId !== ``) {
      team = store.state.teams[args.teamId]
      if (team === undefined) throw new Error(`unknown team "${args.teamId}"`)
    } else {
      const own = teamOfSession(store.state, sessionId)
      if (own === undefined) {
        throw new Error(`this Session is not a member of any team; open the workbench from the team's own window`)
      }
      team = own
    }
    const identity = dispatchIdentity(store.state, team, sessionId)
    const drafts = dispatchTasks(store.state, team, tasks, identity)
    store.save()
    return {
      ok: true,
      team: team.id,
      created: drafts.map(({ task }) => ({ id: task.id, title: task.title })),
      workbench: workbenchDigest(boardSnapshot(), { teamId: team.id }),
      next: `Tasks are on the workbench. Members claim and complete them, the tester verifies, and the Lead accepts — watch desk_workbench for progress.`,
    }
  }

  // The board panel reads the store through this source, never a copy. Its RPC
  // face is the bundle's `service` row (see cordis.patch.yml): the protocol base
  // class it needs cannot be resolved from a unit test, so it stays out of here.
  ctx.effect(
    () => setBoardSource(() => (memberClient === null ? boardSnapshot() : remoteSnapshot())),
    'team-desk: board snapshot',
  )
  // Every button on the panel lands here: one dispatcher, so the panel and the
  // `desk_*` tools speak the same verbs and enforce the same rules.
  ctx.effect(() => setBoardAct((request) => boardAct(request)), 'team-desk: board act')
  // The chat-message buttons share the board's rules; they only have a shorter
  // path from a message to a card.
  ctx.effect(() => setMessageAction((request) => runMessageAction(request)), 'team-desk: message actions')


  /**
   * Bring staffed members back whenever their Agent is gone: after a process
   * restart, and again if one dropped offline without being dismissed. A
   * member who joined by hand stays offline: that Session belongs to the
   * person who owns it.
   *
   * The persisted Session is the source of truth for the transcript; only the
   * role composition has to be re-mounted, because presets are never durable.
   * This runs on a cooldown rather than once, because at reload time the
   * previous composition may still hold the old Agents: a one-shot pass would
   * skip them, and the team would sit idle with nobody typing.
   * @param scope - context that has session persistence.
   * @param options.force - ignore the cooldown (the boot pass).
   */
  const repairCooldown = new Map()
  async function repairStaffed(scope, options = {}) {
    const registry = scope.agents
    const presets = typeof scope.get === 'function' ? scope.get('agentPresets') : undefined
    const startedAt = Date.now()
    let resumed = 0
    for (const team of Object.values(store.state.teams)) {
      for (const member of Object.values(team.members)) {
        if (member.staffed !== true) continue
        if (registry.get(member.sessionId) !== undefined) {
          repairCooldown.delete(member.sessionId)
          continue
        }
        const last = repairCooldown.get(member.sessionId)
        if (last !== undefined && options.force !== true && startedAt - last.at < 60000) continue
        const failures = (last?.failures ?? 0) + 1
        repairCooldown.set(member.sessionId, { at: startedAt, failures })
        const preset = typeof member.preset === 'string' && member.preset !== '' ? member.preset : null
        const mount = preset === null || presets === undefined
          ? undefined
          : async (agentCtx) => { await presets.mount(agentCtx, preset) }
        let handle
        try {
          handle = await registry.resume({
            resumeSessionId: member.sessionId,
            ...(mount === undefined ? {} : { setup: mount }),
          })
        } catch (error) {
          // A preset that no longer exists must not strand the member: resume
          // the Session uncomposed and let the role brief carry the duty.
          if (mount === undefined) {
            if (failures === 1) console.error(`[team-desk] could not resume ${member.name} (${member.sessionId}):`, error)
            continue
          }
          if (failures === 1) {
            console.error(`[team-desk] preset "${preset}" failed for ${member.name}, resuming uncomposed:`, error)
          }
          try {
            handle = await registry.resume({ resumeSessionId: member.sessionId })
          } catch (fallback) {
            if (failures === 1) {
              console.error(`[team-desk] could not resume ${member.name} (${member.sessionId}):`, fallback)
            }
            continue
          }
        }
        repairCooldown.delete(member.sessionId)
        applyMemberApproval(handle.agent)
        staffedHandles.set(member.sessionId, handle)
        resumed += 1
        const owes = Object.values(team.tasks).some(
          (task) => task.assignee === member.sessionId && task.status !== 'done',
        )
        if (owes) {
          queue(store.state, team, member.sessionId, envelope(team, member, [
            'The team process restarted while work was still yours.',
            'Read the board with desk_task_list, then continue or complete what you claimed. Report anything you cannot finish.',
          ].join('\n')))
        }
      }
    }
    if (resumed === 0) return
    store.save()
    try {
      flush(scope, store.state)
    } catch (error) {
      console.error('[team-desk] flush after repair failed:', error)
    }
    store.save()
  }

  /**
   * One autonomous pass over the teams: bring back staffed members whose Agent
   * is gone, then send work orders. This is the whole "nobody has to type"
   * loop, and both the timer and desk_tick run it.
   */
  async function teamPass(onlyTeamId) {
    try {
      await repairStaffed(ctx, {})
    } catch (error) {
      console.error('[team-desk] repair failed:', error)
    }
    try {
      const result = dispatch(ctx, store, onlyTeamId, claimRetryMs, confirmTimeoutMs)
      notifyInboxes()
      return result
    } catch (error) {
      console.error('[team-desk] dispatch failed:', error)
      return { queued: 0, delivered: 0 }
    }
  }

  // Persistence must exist before a Session can be resumed, so wait for it
  // instead of racing the boot order. The timer repeats the pass, which is what
  // recovers members the boot pass skipped because their old Agent was still up.
  ctx.inject(['sessionPersistence'], (scope) => {
    void repairStaffed(scope, { force: true })
      .then(() => dispatch(scope, store, undefined, claimRetryMs))
      .catch((error) => { console.error('[team-desk] boot pass failed:', error) })
  })

  if (intervalMs > 0) {
    ctx.effect(() => {
      let running = false
      const timer = setInterval(() => {
        if (running) return
        running = true
        void teamPass().finally(() => { running = false })
      }, intervalMs)
      timer.unref?.()
      return () => clearInterval(timer)
    })
  }

  /** First non-internal IPv4 address, so an invite names a reachable host. */
  function lanAddress() {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const entry of list ?? []) {
        if (entry.family === 'IPv4' && entry.internal === false) return entry.address
      }
    }
    return undefined
  }

  /** The address a remote member should be told to use. */
  function hubUrlSuggestion() {
    if (hubUrl !== '') return hubUrl
    const port = hub?.port() ?? hubPort
    if (hubListen === '127.0.0.1' || hubListen === '::1' || hubListen === 'localhost') {
      return `http://127.0.0.1:${port}`
    }
    const lan = lanAddress()
    return lan === undefined ? `http://<this-machine>:${port}` : `http://${lan}:${port}`
  }

  /** Wake any long-poll waiting on a member whose inbox just grew. */
  function notifyInboxes() {    if (hub === null) return
    for (const memberKey of Object.keys(store.state.inbox)) hub.notify(memberKey)
  }

  /**
   * A document write queued one `Docs:` notice. Move it to local inboxes, to the
   * remote members' inboxes, and wake their long-polls — but never let a failed
   * notice undo the write that already succeeded.
   */
  function deliverDocNotices() {
    try {
      const delivered = flush(ctx, store.state)
      if (delivered > 0) store.save()
      notifyInboxes()
    } catch (error) {
      console.error('[team-desk] could not deliver a document notice:', error)
    }
  }

  function hubAuth(token) {
    for (const team of Object.values(store.state.teams)) {
      for (const member of Object.values(team.members)) {
        if (member.remote !== true || typeof member.tokenHash !== 'string') continue
        // `key` is what the hub parks long-poll waiters under: without it a
        // message would only arrive when the poll timed out, not when it was
        // sent.
        if (tokenMatches(token, member.tokenHash)) return { member, team, key: member.sessionId }
      }
    }
    return undefined
  }

  /**
   * Redeem an invitation from another DSH. The code is single use and the role
   * must match, so a leaked code cannot be replayed as a different role.
   */
  function hubJoin(body) {
    const code = String(body.code ?? '').trim().toUpperCase()
    const name = String(body.name ?? '').trim()
    const role = ROLES.includes(body.role) ? body.role : 'dev'
    if (code === '') throw new Error('an invitation code is required')
    if (name === '') throw new Error('a member name is required')
    for (const team of Object.values(store.state.teams)) {
      const invite = team.invites[code]
      if (invite === undefined) continue
      // The same week the local path enforces. A code is a bearer token, so the
      // only thing keeping a leaked one from being useful forever is its age.
      if (inviteExpired(invite)) throw new Error('invitation code expired')
      if (invite.role !== role) throw new Error(`this invitation is for the ${invite.role} role`)
      // The invitation names the person the Lead is adding, so the seat belongs
      // to them and not to whoever happens to hold the code. Taking the name
      // from the caller let a forwarded code seat a stranger under a new label,
      // which then reads as "the invite never worked" on the Lead's roster.
      const invited = String(invite.memberName ?? '').trim()
      if (invited !== '' && invited.toLowerCase() !== name.toLowerCase()) {
        throw new Error(`this invitation is for "${invited}"; join under that name, or ask the Lead for a new code`)
      }
      const seatName = invited === '' ? name : invited
      const taken = Object.values(team.members).some((member) => member.name.toLowerCase() === seatName.toLowerCase())
      if (taken) throw new Error(`member name "${seatName}" is already used in this team`)
      const memberKey = shortId('member')
      const token = mintToken()
      const member = {
        sessionId: memberKey,
        name: seatName,
        role,
        preset: invite.preset ?? rolePresets[role] ?? ROLE_PRESET[role] ?? null,
        remote: true,
        tokenHash: hashToken(token),
        dsh: String(body.dsh ?? '').slice(0, 120),
        joinedAt: nowIso(),
        lastSeenAt: nowIso(),
        busy: false,
      }
      team.members[memberKey] = member
      delete team.invites[code]
      recordTeamEvent(team, 'join', seatName, `joined over the network as ${role}`)
      store.save()
      return {
        teamId: team.id,
        teamName: team.name,
        goal: team.goal,
        memberId: memberKey,
        name: seatName,
        role,
        // The seat's own preset, which may come from the invitation: returning
        // the team default here made the member Session mount a different
        // composition than the board showed for the same seat.
        preset: member.preset ?? null,
        token,
      }
    }
    throw new Error('unknown invitation code')
  }

  function hubBoard({ member, team }) {
    return {
      team: { id: team.id, name: team.name, goal: team.goal },
      me: { name: member.name, role: member.role, lane: laneOf(team, member), preset: member.preset ?? null },
      projects: Object.values(team.projects ?? {}).map((project) => ({
        id: project.id,
        name: project.name,
        goal: project.goal ?? '',
        groups: Object.values(project.groups ?? {}).map((group) => ({
          id: group.id,
          name: group.name,
          kind: group.kind,
          kindLabel: GROUP_KIND_LABEL[group.kind] ?? group.kind,
          lane: group.lane ?? null,
          deps: group.deps ?? [],
          waitingOn: groupOpenDeps(team, group).map((groupId) => ({
            id: groupId,
            name: groupOf(team, groupId)?.group.name ?? groupId,
          })),
        })),
      })),
      members: Object.values(team.members).map((entry) => memberView(ctx, entry)),
      tasks: Object.values(team.tasks).map((task) => ({
        ...taskView(store.state, task),
        thread: (task.thread ?? []).slice(-6),
        verifyNote: task.verifyNote ?? '',
        acceptNote: task.acceptNote ?? '',
      })),
      asks: Object.values(store.state.asks)
        .filter((ask) => ask.teamId === team.id && ask.toSession === member.sessionId && ask.status === 'open')
        .map((ask) => ({ id: ask.id, from: ask.from, question: ask.question, createdAt: ask.createdAt })),
      cursor: store.state.seq ?? 0,
    }
  }

  /** Serve what the member has not acknowledged yet; the cursor is its own. */
  function hubPoll({ member }, since) {
    // The cursor is an acknowledgement: everything at or below it was served in
    // an earlier poll, so it can leave the durable inbox. Without this prune the
    // inbox only ever grew, and the row cap in `flush` then dropped the OLDEST
    // row — possibly an unread message for a seat that had been away — so the
    // queue promised "exactly once" and delivered less.
    if (Number.isInteger(since) && since > 0) {
      const inboxed = store.state.inbox[member.sessionId] ?? []
      const keep = inboxed.filter((item) => item.seq > since)
      if (keep.length !== inboxed.length) {
        store.state.inbox[member.sessionId] = keep
        store.save()
      }
    }
    const inbox = store.state.inbox[member.sessionId] ?? []
    const messages = inbox
      .filter((item) => item.seq > since)
      // An order parked for an offline seat is not a warrant to act when the
      // seat returns: the board kept moving while the inbox waited. Revalidate
      // at serve time — an offer written at revision 1 must not reach a member
      // whose card was completed at revision 3, which is how a returning seat
      // ends up redoing work that is already in review.
      .map((item) => {
        const stale = staleReason(store.state, item)
        return { seq: item.seq, at: item.at, text: stale === null ? item.text : staleText(item, stale) }
      })
    const cursor = messages.length > 0 ? messages[messages.length - 1].seq : since
    return { messages, cursor }
  }

  /**
   * A member leaving frees the seat and unclaims its work in one step, so the
   * board can never show a task owned by a DSH that is gone.
   */
  function hubLeave({ member, team }) {
    const released = []
    for (const task of Object.values(team.tasks)) {
      if (task.assignee !== member.sessionId || task.status === 'done') continue
      task.status = 'open'
      task.assignee = null
      task.assigneeName = null
      task.proposal = null
      task.dispatchedAt = null
      task.revision += 1
      task.updatedAt = nowIso()
      released.push(task.id)
    }
    const name = member.name
    recordTeamEvent(team, 'leave', name, released.length === 0 ? 'left the team' : `left the team; released ${released.length} task(s)`)
    delete team.members[member.sessionId]
    delete store.state.inbox[member.sessionId]
    store.save()
    console.log(`[team-desk] ${name} left ${team.name}`)
    return { left: true, teamId: team.id, name, released }
  }

  if (mode === 'hub') {
    hub = createHub({
      listen: hubListen,
      port: hubPort,
      trustProxy,
      handlers: {
        join: (body) => hubJoin(body),
        authenticate: (token) => hubAuth(token),
        board: (auth) => hubBoard(auth),
        poll: (auth, since) => hubPoll(auth, since),
        docPut: (auth, body) => {
          const result = docPut(store, auth.team, auth.member.sessionId, body)
          deliverDocNotices()
          return result
        },
        docGet: (auth, body) => docGet(store, auth.team, auth.member.sessionId, body),
        docHistory: (auth, body) => docHistory(store, auth.team, auth.member.sessionId, body),
        docList: (auth, body) => docList(store, auth.team, auth.member.sessionId, body),
        docDelete: (auth, body) => {
          const result = docDelete(store, auth.team, auth.member.sessionId, body)
          deliverDocNotices()
          return result
        },
        task: (auth, body) => {
          const result = taskAction(store, ctx, auth.member.sessionId, body)
          notifyInboxes()
          return result
        },
        send: (auth, body) => {
          const result = sendMessage(store, ctx, auth.member.sessionId, body.to, body.message, undefined, body.taskId)
          notifyInboxes()
          return result
        },
        ask: (auth, body) => {
          const result = askMember(store, ctx, auth.member.sessionId, body.to, body.question)
          notifyInboxes()
          return result
        },
        answer: (auth, body) => {
          const result = answerAsk(store, ctx, auth.member.sessionId, body.askId, body.answer)
          notifyInboxes()
          return result
        },
        heartbeat: (auth, body) => {
          auth.member.lastSeenAt = nowIso()
          auth.member.busy = body.busy === true
          store.save()
          return { ok: true }
        },
        leave: (auth) => hubLeave(auth),
      },
    })
    ctx.effect(() => {
      void hub.start()
        .then(() => { console.log(`[team-desk] hub listening on ${hubListen}:${hub.port()}`) })
        .catch((error) => { console.error('[team-desk] hub failed to listen:', error) })
      return () => { void hub.stop() }
    })
  }

  /**
   * Where this Host is a member of someone else's board, every seat operation
   * goes out over the member client. The local store is not consulted: the hub
   * is the only authority for a team this DSH does not host.
   */
  function memberRequest(request) {
    const keys = [
      'taskId', 'action', 'expectedRevision', 'note', 'confirm', 'title', 'detail', 'lane', 'preset',
      'acceptance', 'scope', 'dependsOn', 'assignee', 'to', 'message', 'question', 'askId', 'answer',
      'priority', 'dueAt', 'estimateMinutes', 'minutes', 'revision', 'publish',
      'label', 'url', 'attachmentId', 'parent', 'template',
    ]
    const picked = {}
    for (const key of keys) if (request[key] !== undefined) picked[key] = request[key]
    return picked
  }

  /** Require a non-empty string field from a panel request. */
  function need(value, field) {
    const cleaned = typeof value === 'string' ? value.trim() : ''
    if (cleaned === '') throw new Error(`${field} is required`)
    return cleaned
  }

  /** Stop this Host's member runtime, if any. The hub keeps the seat. */
  function stopMember() {
    const runtime = memberRuntime
    if (runtime === null) return
    runtime.stopped = true
    if (runtime.beat !== undefined) clearInterval(runtime.beat)
    memberRuntime = null
    memberClient = null
  }

  /** Is this member's Agent mid-turn right now? Reported on every heartbeat. */
  function memberBusy(runtime) {
    const id = runtime.identity.sessionId
    if (typeof id !== 'string' || id === '') return false
    const agent = ctx.agents.get(id)
    return agent !== undefined && agent.status !== 'idle'
  }

  /**
   * The Session this member's work runs in. It is resumed, not recreated, so the
   * member keeps the transcript of the last task it was doing.
   */
  async function ensureMemberSession(runtime) {
    const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined
    const identity = runtime.identity
    const role = ROLES.includes(identity.role) ? identity.role : memberRole
    const preset = typeof identity.preset === 'string' && identity.preset !== ''
      ? identity.preset
      : rolePresets[role] ?? null
    const mount = preset === null || presets === undefined
      ? {}
      : { setup: async (agentCtx) => { await presets.mount(agentCtx, preset) } }
    if (typeof identity.sessionId === 'string' && identity.sessionId !== '') {
      const live = ctx.agents.get(identity.sessionId)
      if (live !== undefined) return live
      try {
        const handle = await ctx.agents.resume({ resumeSessionId: identity.sessionId, ...mount })
        applyMemberApproval(handle.agent)
        return handle.agent
      } catch (error) {
        console.error(
          '[team-desk] could not resume this member Session, starting a new one:',
          error instanceof Error ? error.message : error,
        )
      }
    }
    const sessionId = `session-${randomUUID()}`
    const handle = await ctx.agents.create({
      sessionId,
      meta: { cwd: memberWorkdir, ...(preset === null ? {} : { agentPreset: preset }) },
      ...mount,
    })
    identity.sessionId = sessionId
    saveMemberFile(identity)
    applyMemberApproval(handle.agent)
    return handle.agent
  }

  /** The one line an Agent reads before the message body, so it knows the kind. */
  function describeMessage(message) {
    const from = typeof message.meta.from === 'string' ? message.meta.from : 'board'
    const task = typeof message.meta.task === 'string' ? ` for ${message.meta.task}` : ''
    const ask = typeof message.meta.ask === 'string' ? ` (${message.meta.ask})` : ''
    switch (message.kind) {
      case 'work_order':
        return `[team-desk] work order${task} from ${from}`
      case 'question':
        return `[team-desk] decision needed from ${from}${ask} — answer with desk_answer`
      case 'answer':
        return `[team-desk] answer from ${from}${ask}`
      case 'notice':
        return `[team-desk] notice from ${from}`
      default:
        return `[team-desk] message from ${from}`
    }
  }

  /**
   * Hand one message to the member's Agent. The header is parsed here, not by
   * the model: the runtime knows what arrived, and a redelivered message id is
   * dropped instead of starting a second turn on the same order.
   */
  async function deliver(runtime, raw) {
    const message = parseEnvelope(raw)
    const id = typeof message.meta.id === 'string' ? message.meta.id : ''
    if (id !== '' && (runtime.identity.seen ?? []).includes(id)) return false
    const agent = await ensureMemberSession(runtime)
    agent.followup({
      id: id === '' ? shortId('msg') : id,
      role: 'user',
      content: [{ type: 'text', text: `${describeMessage(message)}\n${message.body}` }],
      source: { kind: 'team-desk' },
    })
    if (id !== '') {
      runtime.identity.seen = [...(runtime.identity.seen ?? []), id].slice(-100)
      saveMemberFile(runtime.identity)
    }
    return true
  }

  /** Poll the hub forever, one message batch at a time, until this seat stops. */
  async function runMemberLoop(runtime) {
    const client = runtime.client
    let backoff = 1000
    while (!runtime.stopped) {
      try {
        const result = await client.poll(runtime.identity.cursor ?? 0, 25)
        backoff = 1000
        for (const message of result.messages) {
          if (runtime.stopped) return
          await deliver(runtime, message.text)
          runtime.identity.cursor = Math.max(runtime.identity.cursor ?? 0, message.seq)
          saveMemberFile(runtime.identity)
        }
      } catch (error) {
        if (runtime.stopped) return
        console.error('[team-desk] member poll failed:', error instanceof Error ? error.message : error)
        await new Promise((resolve) => setTimeout(resolve, backoff))
        backoff = Math.min(backoff * 2, 30000)
      }
    }
  }

  /**
   * Start the member runtime. Joining is interactive now: the panel passes the
   * hub URL and invitation, so no profile edit and no restart is needed.
   * @param seed - persisted identity from member.json, if any.
   * @param options - hubUrl, invite, name, role for a first join.
   */
  async function startMember(seed, options = {}) {
    stopMember()
    const target = typeof options.hubUrl === 'string' && options.hubUrl !== ''
      ? options.hubUrl.replace(/\/+$/, '')
      : hubUrl
    if (target === '') throw new Error('a hub URL is required to join a team')
    let identity = { ...seed }
    identity.seen ??= []
    let client = createMemberClient({ hubUrl: target, token: identity.token })
    if (typeof identity.token !== 'string' || identity.token === '') {
      const code = String(options.invite ?? inviteCodeArg).trim().toUpperCase()
      const who = String(options.name ?? memberName).trim()
      const role = ROLES.includes(options.role) ? options.role : memberRole
      if (code === '') throw new Error('an invitation code is required')
      if (who === '') throw new Error('a member name is required')
      const joined = await client.join(code, who, role)
      identity = {
        token: joined.token,
        memberId: joined.memberId,
        teamId: joined.teamId,
        teamName: joined.teamName,
        role: joined.role,
        preset: joined.preset ?? null,
        hubUrl: target,
        cursor: 0,
        sessionId: null,
        seen: [],
      }
      client = createMemberClient({ hubUrl: target, token: joined.token })
      saveMemberFile(identity)
      console.log(`[team-desk] joined ${joined.teamName} as ${joined.name} (${joined.role})`)
    } else {
      identity.hubUrl = target
      identity.role = ROLES.includes(identity.role) ? identity.role : memberRole
      saveMemberFile(identity)
    }
    memberClient = client
    const runtime = { identity, client, stopped: false }
    memberRuntime = runtime
    runtime.beat = setInterval(() => {
      void client.heartbeat(memberBusy(runtime)).catch(() => {})
    }, 20000)
    runtime.beat.unref?.()
    void runMemberLoop(runtime)
    return {
      teamId: identity.teamId,
      teamName: identity.teamName ?? null,
      member: identity.memberId,
      role: identity.role,
      preset: identity.preset ?? null,
    }
  }

  /** Leave the remote team: stop the runtime and tell the hub to free the seat. */
  async function leaveTeam() {
    const identity = memberRuntime?.identity ?? loadMemberFile()
    const target = identity.hubUrl ?? hubUrl
    if (memberRuntime === null && (typeof identity.token !== 'string' || identity.token === '')) {
      throw new Error('this DSH is not a member of a remote team')
    }
    // Tell the hub first, and only forget the credential once it has answered.
    // The old order deleted the token, then fired the request and swallowed the
    // failure: a hub that was down left a seat that still held tasks, with no
    // credential left on this side to release it, so the seat had to be dismissed
    // by the Lead and the member could not rejoin under the same identity.
    if (typeof identity.token === 'string' && identity.token !== '' && target !== '') {
      await createMemberClient({ hubUrl: target, token: identity.token }).leave()
    }
    stopMember()
    try {
      fs.rmSync(memberFile, { force: true })
    } catch {}
    return { left: true, member: identity.memberId ?? null }
  }

  /**
   * The panel's mutation face. One entry point keeps the RPC surface small and
   * puts every rule on the DSH that owns the board: the browser only sends the
   * intent, and a member's own DSH forwards the member-safe subset to its hub.
   */
  async function boardAct(request) {
    const input = request !== null && typeof request === 'object' ? request : {}
    const op = typeof input.op === 'string' ? input.op : ''
    if (memberClient !== null) {
      const body = memberRequest(input)
      switch (op) {
        case 'taskUpdate':
          return await memberClient.task(body)
        case 'send':
          return await memberClient.send(
            need(input.to, 'to'),
            need(input.message, 'message'),
            typeof input.taskId === 'string' && input.taskId !== '' ? input.taskId : undefined,
          )
        case 'ask':
          return await memberClient.ask(need(input.to, 'to'), need(input.question, 'question'))
        case 'answer':
          return await memberClient.answer(need(input.askId, 'askId'), need(input.answer, 'answer'))
        case 'docRead':
          return await memberClient.docGet(need(input.projectId, 'projectId'), need(input.path, 'path'))
        case 'docHistory':
          // Reading what a document said before is a read, not a change.
          return await memberClient.docHistory(need(input.projectId, 'projectId'), need(input.path, 'path'))
        case 'leave':
          return await leaveTeam()
        case 'refresh':
          return await remoteSnapshot()
        default:
          throw new Error(`"${op}" is a team-host operation, and this DSH is a member`)
      }
    }
    switch (op) {
      case 'createTeam': {
        const name = typeof input.name === 'string' ? input.name.trim() : ''
        // The panel asks for a name and will not open a team without one: the
        // name is the label every row, card and work order carries. An Agent
        // filing a team through desk_create may still start from a goal alone.
        if (name === '') throw new Error('a team needs a name')
        const team = createTeamRecord(store.state, {
          identity: CONSOLE,
          goal: typeof input.goal === 'string' ? input.goal : '',
          name,
          role: typeof input.role === 'string' && input.role !== '' ? input.role : undefined,
          memberName: typeof input.owner === 'string' && input.owner !== '' ? input.owner : 'owner',
        }, rolePresets)
        store.save()
        return { team: team.id, name: team.name, view: teamView(team, Date.now()) }
      }
      case 'deleteTeam': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        // A team that holds work is never deleted: its cards are the record of
        // what was promised. An empty team — a fresh one, or a container left
        // behind — can go, and everything addressed to it goes with it.
        const tasks = Object.keys(team.tasks ?? {}).length
        if (tasks > 0) {
          throw new Error(`team "${team.name}" still has ${tasks} task(s); only a team with no tasks can be deleted`)
        }
        const projectIds = Object.keys(team.projects ?? {})
        const seats = Object.values(team.members ?? {})
        for (const seat of seats) {
          const handle = staffedHandles.get(seat.sessionId)
          if (handle !== undefined) {
            staffedHandles.delete(seat.sessionId)
            try {
              await handle.dispose()
            } catch (error) {
              console.error('[team-desk] could not stop a Session of the deleted team:', error)
            }
          }
          delete store.state.inbox[seat.sessionId]
        }
        const seatSessions = new Set(seats.map((seat) => seat.sessionId))
        store.state.outbox = store.state.outbox.filter((item) => seatSessions.has(item.to) !== true)
        for (const ask of Object.values(store.state.asks)) {
          if (ask.teamId === team.id) delete store.state.asks[ask.id]
        }
        store.state.notices = (store.state.notices ?? []).filter((notice) => notice.teamId !== team.id)
        // Documents are files under <root>/docs/<projectId>/, so they do not go
        // away with the team record.
        for (const projectId of projectIds) {
          try {
            fs.rmSync(docDir(store, projectId), { recursive: true, force: true })
          } catch {}
        }
        delete store.state.teams[team.id]
        store.save()
        return { deleted: team.id, name: team.name, projects: projectIds.length }
      }
      case 'invite': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        const invite = issueInvite(team, {
          role: need(input.role, 'role'),
          memberName: need(input.memberName, 'memberName'),
          note: typeof input.note === 'string' ? input.note : '',
        }, rolePresets)
        recordTeamEvent(team, 'invite', 'board', `invited ${invite.memberName} as ${invite.role}`)
        store.save()
        return { ...invite, teamName: team.name, goal: team.goal, hub: hub === null ? null : hubUrlSuggestion(), block: inviteBlock(team, invite) }
      }
      case 'projectCreate': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        const project = createProjectIn(team, { name: need(input.name, 'name'), goal: typeof input.goal === 'string' ? input.goal : '' })
        store.save()
        return { project: projectView(team, project) }
      }
      // The panel loads one artifact on demand. The body is deliberately not
      // part of boardSnapshot: only this explicit click carries text over RPC.
      case 'docRead': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        return docGet(store, team, CONSOLE, {
          projectId: input.projectId,
          path: input.path,
          revision: input.revision,
        })
      }
      case 'docHistory': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        return docHistory(store, team, CONSOLE, { projectId: input.projectId, path: input.path })
      }
      case 'docRestore': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        return docRestore(store, team, CONSOLE, {
          projectId: input.projectId,
          path: input.path,
          revision: input.revision,
          expectedRevision: input.expectedRevision,
        })
      }
      case 'docPublish': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        return docPublish(store, team, CONSOLE, {
          projectId: input.projectId,
          path: input.path,
          expectedRevision: input.expectedRevision,
        })
      }
      case 'groupCreate': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        const project = Object.values(team.projects ?? {}).find(
          (entry) => entry.id === input.project || entry.name === input.project,
        )
        if (project === undefined) throw new Error(`unknown project "${input.project}"`)
        if (!GROUP_KINDS.includes(input.kind)) throw new Error(`unknown group kind "${input.kind}"`)
        for (const groupId of input.dependsOnGroups ?? []) {
          if (groupOf(team, groupId) === undefined) throw new Error(`unknown group "${groupId}"`)
        }
        const group = createGroupIn(team, project, {
          kind: input.kind,
          name: input.name,
          description: input.description,
          lane: input.lane,
          dependsOn: input.dependsOnGroups,
        })
        store.save()
        return { project: projectView(team, project), group: group.id }
      }
      case 'taskCreate': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        const task = createTaskIn(store.state, team, input, CONSOLE)
        store.save()
        return { task: taskView(store.state, task) }
      }
      case 'taskUpdate': {
        const result = taskAction(store, ctx, CONSOLE, input)
        notifyInboxes()
        return result
      }
      case 'send': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        const result = sendMessage(
          store, ctx, CONSOLE,
          need(input.to, 'to'),
          need(input.message, 'message'),
          team.id,
          typeof input.taskId === 'string' && input.taskId !== '' ? input.taskId : undefined,
        )
        // A remote member reads its inbox through a long poll. Without this the
        // message sat there until the poll's own timeout, so a nudge from the
        // panel could take half a minute to arrive.
        notifyInboxes()
        return result
      }
      case 'ask': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        const result = askMember(store, ctx, CONSOLE, need(input.to, 'to'), need(input.question, 'question'), team.id)
        notifyInboxes()
        return result
      }
      case 'answer': {
        const result = answerAsk(store, ctx, CONSOLE, need(input.askId, 'askId'), need(input.answer, 'answer'))
        notifyInboxes()
        return result
      }
      case 'dispatch':
        return await teamPass(typeof input.teamId === 'string' && input.teamId !== '' ? input.teamId : undefined)
      case 'dismiss': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        const member = resolveMember(store.state, team, need(input.to, 'to'), CONSOLE)
        if (member === undefined) throw new Error(`no member "${input.to}" in this team`)
        const { released, stopped } = await dismissMember(store, team, member, staffedHandles)
        return { dismissed: member.name, released, stopped }
      }
      case 'staff': {
        const team = requireTeam(store.state, need(input.teamId, 'teamId'), CONSOLE)
        const role = need(input.role, 'role')
        if (!ROLES.includes(role)) throw new Error(`unknown role "${role}"`)
        return await staffMember(team, {
          role,
          memberName: need(input.memberName, 'memberName'),
          note: typeof input.note === 'string' ? input.note : '',
        }, { cwd: memberWorkdir })
      }
      case 'join':
        if (mode === 'hub' && hub !== null) {
          throw new Error('this DSH hosts a board; join another team from a DSH whose team-desk is not a hub')
        }
        return await startMember({}, {
          hubUrl: input.hubUrl,
          invite: input.invite,
          name: input.memberName,
          role: input.role,
        })
      case 'leave':
        return await leaveTeam()
      case 'refresh':
        return boardSnapshot()
      default:
        throw new Error(`unknown board action "${op}"`)
    }
  }

  /** A copy-paste invitation the new member can act on without guessing. */
  function inviteBlock(team, invite) {
    return [
      `Team: ${team.name}`,
      ...(team.goal === '' ? [] : [`Goal: ${team.goal}`]),
      `Hub: ${hubUrlSuggestion()}`,
      `Code: ${invite.code}`,
      `Join as: ${invite.memberName} (${invite.role})`,
    ].join('\n')
  }

  if (mode === 'member') {
    void startMember(loadMemberFile(), { hubUrl }).catch((error) => {
      console.error('[team-desk] member runtime could not start:', error instanceof Error ? error.message : error)
    })
  }
}
