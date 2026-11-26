/**
 * Projects, groups, and the order they impose.
 *
 * The claim under test: one requirement becomes a project, the project splits
 * into typed groups, and a group dependency is what decides whether its tasks
 * can be offered. Siblings that wait on nothing run in parallel; a group that
 * waits on two others is not offered until both are done.
 *
 *   node test/project.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-project-'))
const registry = new Map()
const live = new Map()

function agent(id) {
  return {
    session: { id },
    status: 'idle',
    inbox: [],
    followup(message) { this.inbox.push(message) },
  }
}

function spawn(id) {
  const a = agent(id)
  live.set(id, a)
  return a
}

const ctx = {
  tools: { register(def) { registry.set(def.name, def) } },
  agents: {
    get(id) { return live.get(id) },
    async create(options) {
      const a = spawn(options.sessionId)
      await options.setup?.({}, a)
      return { agent: a, async dispose() {} }
    },
  },
  get(service) {
    if (service === 'approval') return { setPolicy() {} }
    if (service !== 'agentPresets') return undefined
    return { async mount() { return {} } }
  },
  effect(fn) { return fn() },
  inject(_deps, callback) { callback(this) },
}

apply(ctx, { root, intervalMs: 0, memberApproval: 'never' })

const call = (name, args, sessionId) => {
  const tool = registry.get(name)
  assert.ok(tool, `missing tool ${name}`)
  return tool.execute(args, { agent: live.get(sessionId) })
}

// --- 1. The tree exists as one call -----------------------------------------
spawn('sess-lead')
const created = await call('desk_create', { goal: 'Ship a personal site', name: 'Site' }, 'sess-lead')
for (const name of ['desk_project_create', 'desk_group_create', 'desk_plan']) {
  assert.ok(registry.has(name), `the plan is built with ${name}`)
}

const seats = {}
for (const [role, name] of [['pm', 'Pam'], ['dev', 'Dee'], ['tester', 'Quinn']]) {
  const staffed = await call('desk_staff', { role, memberName: name }, 'sess-lead')
  seats[role] = staffed.session
}

// A plan card with no acceptance check is refused before anything is created:
// an unverifiable brief must never reach the open queue.
assert.throws(
  () => call('desk_plan', {
    project: { name: 'Refused project', goal: 'No acceptance' },
    groups: [{ key: 'spec', kind: 'clarify' }],
    tasks: [
      { key: 'good', group: 'spec', title: 'Has a check', acceptance: 'file.md exists' },
      { key: 'bad', group: 'spec', title: 'No check' },
    ],
  }, 'sess-lead'),
  /task "bad" has no acceptance check/,
)
assert.equal((await call('desk_roster', {}, 'sess-lead')).projects.length, 0, 'a refused plan leaves no project behind')

const plan = await call('desk_plan', {
  project: { name: 'Personal site 1.0', goal: 'Turn the resume into three openable pages; no backend' },
  groups: [
    { key: 'spec', kind: 'clarify', description: 'Compress the resume into one page of copy and acceptance checks' },
    { key: 'ui', kind: 'frontend', dependsOn: ['spec'] },
    { key: 'api', kind: 'backend', dependsOn: ['spec'], description: 'This iteration only leaves a static placeholder' },
    { key: 'check', kind: 'test', dependsOn: ['ui', 'api'] },
  ],
  tasks: [
    { key: 'brief', group: 'spec', title: 'Compress the resume into page copy', acceptance: 'copy.md has three sections' },
    { key: 'hero', group: 'ui', title: 'Build the hero and the project list', dependsOn: ['brief'], scope: ['personal-site/index.html'], acceptance: 'index.html has a #hero node' },
    { key: 'api-spec', group: 'api', title: 'Write the static data contract', dependsOn: ['brief'], acceptance: 'data/contract.json parses' },
    { key: 'e2e', group: 'check', title: 'Run the three-page check', dependsOn: ['hero', 'api-spec'], acceptance: 'the three pages return 200' },
  ],
}, 'sess-lead')

assert.equal(plan.project.groups.length, 4)
assert.deepEqual(plan.project.groups.map((group) => group.kind), ['clarify', 'frontend', 'backend', 'test'])
const laneOfKind = Object.fromEntries(plan.project.groups.map((group) => [group.kind, group.lane]))
assert.deepEqual(laneOfKind, { clarify: 'pm', frontend: 'dev', backend: 'dev', test: 'tester' })
assert.equal(plan.project.tasks, 4)
assert.equal(plan.tasks.find((task) => task.key === 'hero').group, plan.groups.find((group) => group.kind === 'frontend').id)

// --- 2. Only the first group is offered -------------------------------------
const first = await call('desk_tick', {}, 'sess-lead')
assert.equal(first.queued, 1, 'one task is dispatchable: the clarification')
assert.match(live.get(seats.pm).inbox.at(-1).content[0].text, /Compress the resume/)

// --- 3. A group dependency is satisfied only by done -------------------------
const board = await call('desk_roster', {}, 'sess-lead')
const brief = board.tasks.find((task) => task.title === 'Compress the resume into page copy')
const claimed = await call('desk_task_update', { taskId: brief.id, action: 'claim', expectedRevision: brief.revision, confirm: true }, seats.pm)
const completed = await call('desk_task_update', { taskId: brief.id, action: 'complete', expectedRevision: claimed.task.revision, note: 'copy.md written' }, seats.pm)
const verified = await call('desk_task_update', { taskId: brief.id, action: 'verify', expectedRevision: completed.task.revision, note: 'headings match' }, seats.tester)
await call('desk_task_update', { taskId: brief.id, action: 'accept', expectedRevision: verified.task.revision }, 'sess-lead')

// An accepted task leaves a categorized artifact. The body is written once,
// on acceptance, from the evidence the gate collected; the index row is what
// the panel sees.
const archivedPath = `${brief.id}.md`
const archived = await call('desk_doc_get', { projectId: plan.project.id, path: archivedPath }, 'sess-lead')
assert.equal(archived.source, 'task', 'task output is tagged apart from user documents')
assert.equal(archived.label, brief.title, 'the artifact carries a readable name, not just a file name')
assert.equal(archived.taskId, brief.id)
assert.match(archived.body, /## Acceptance\ncopy\.md has three sections/, 'acceptance criteria are archived')
assert.match(archived.body, /## Delivery notes\ncopy\.md written/, 'the owner note is archived')
assert.match(archived.body, /## Verification record\nheadings match/, 'the verification note is archived')
const listed = await call('desk_doc_list', { projectId: plan.project.id }, 'sess-lead')
assert.ok(listed.docs.some((row) => row.path === archivedPath && row.source === 'task'), 'the task artifact is listed')

// --- 4. Two siblings start in parallel; the test group still waits ----------
const second = await call('desk_tick', {}, 'sess-lead')
assert.equal(second.queued, 2, 'front end and back end are both free once clarification is done')

const after = await call('desk_roster', {}, 'sess-lead')
const taskOf = (title) => after.tasks.find((task) => task.title === title)
const hero = taskOf('Build the hero and the project list')
const api = taskOf('Write the static data contract')
const e2e = taskOf('Run the three-page check')
assert.notEqual(hero.status, 'open', 'the front-end card was offered')
assert.notEqual(api.status, 'open', 'the back-end card was offered in the same pass')
assert.equal(e2e.status, 'open', 'the test group waits for both')
assert.deepEqual(e2e.blockedGroups.map((group) => group.kind).sort(), ['backend', 'frontend'])

// A card that is not in a group behaves as before: task dependencies only.
const loose = await call('desk_task_create', { title: 'Loose card', lane: 'dev' }, 'sess-lead')
assert.equal(loose.task.projectId, null)
assert.equal(loose.task.blockedGroups.length, 0)

// A card may be filed under the project before anyone knows its group: the
// project must stick, or the card disappears from the project's counts.
const filed = await call('desk_task_create', { title: 'File this under the project', project: 'Personal site 1.0', lane: 'pm' }, 'sess-lead')
assert.equal(filed.task.groupId, null)
assert.equal(filed.task.projectId, plan.project.id, 'the project is kept even without a group')

// --- 5. The panel groups by project, and the project carries progress ------
const view = (await call('desk_roster', {}, 'sess-lead')).projects[0]
assert.equal(view.name, 'Personal site 1.0')
assert.equal(view.groups.length, 4)
assert.equal(view.percent, 20, 'one of five project cards is done; the card outside any project is not counted')
const front = view.groups.find((group) => group.kind === 'frontend')
assert.equal(front.tasks, 1)
assert.deepEqual(front.waitingOn, [], 'clarification is done, so the group is free')
const tests = view.groups.find((group) => group.kind === 'test')
assert.equal(tests.waitingOn.length, 2, 'the test group still names both upstream groups')

// --- 6. Planning is a seat's right: no seat, no project -------------------
// Reading a board stays open to any window, but a plan commits projects, groups
// and cards together, so the caller must be a manager who holds a seat here.
spawn('sess-outside')
await assert.rejects(
  async () => call('desk_plan', {
    teamId: created.team,
    project: { name: 'Project opened from an outside window', goal: 'Prove a seatless window can plan' },
    groups: [{ key: 'impl', kind: 'backend' }],
    tasks: [{ key: 'one', group: 'impl', title: 'A card from outside', acceptance: 'the command exits 0' }],
  }, 'sess-outside'),
  /has no seat in/,
  'a window with no seat cannot commit a plan into a team',
)

// A seated non-manager is refused as well: planning is not a dev's call.
assert.throws(
  () => call('desk_plan', {
    teamId: created.team,
    project: { name: 'Must not exist', goal: 'x' },
    tasks: [{ title: 'nope', acceptance: 'the command exits 0' }],
  }, seats.dev),
  /only the Lead, the PM, or the team creator/,
)

// The same plan from the Lead commits, so the gate is the seat and not a
// broken planner.
const outside = await call('desk_plan', {
  teamId: created.team,
  project: { name: 'Project opened from an outside window', goal: 'Prove a seated manager can plan' },
  groups: [{ key: 'impl', kind: 'backend' }],
  tasks: [{ key: 'one', group: 'impl', title: 'A card from the Lead', acceptance: 'the command exits 0' }],
}, 'sess-lead')
assert.equal(outside.project.name, 'Project opened from an outside window')
assert.equal(outside.tasks.length, 1, 'the plan is committed, not just accepted')

// --- 7. A refused plan commits nothing ------------------------------------
// A plan is one writing act: project, groups and cards land together or not at
// all. Building straight into the live team meant a plan that failed its last
// check was persisted by the next successful call anywhere, which is how a
// half-built project appeared out of an unrelated action.
const before = await call('desk_workbench', {}, 'sess-lead')
for (const [label, args, expected] of [
  [
    'a card that points at a task nobody filed',
    {
      teamId: created.team,
      project: { name: 'Half-built project', goal: 'Must not exist' },
      groups: [{ key: 'impl', kind: 'backend' }],
      tasks: [{ key: 'one', group: 'impl', title: 'A card that points nowhere', acceptance: 'exits 0', dependsOn: ['nowhere'] }],
    },
    /depends on unknown task/,
  ],
  [
    'a dependency cycle between two cards of the same plan',
    {
      teamId: created.team,
      project: { name: 'Cyclic project', goal: 'Must not exist' },
      tasks: [
        { key: 'a', title: 'First', acceptance: 'exits 0', dependsOn: ['b'] },
        { key: 'b', title: 'Second', acceptance: 'exits 0', dependsOn: ['a'] },
      ],
    },
    /cycle/,
  ],
]) {
  assert.throws(() => call('desk_plan', args, 'sess-lead'), expected, `${label} is refused`)
  const after = await call('desk_workbench', {}, 'sess-lead')
  assert.deepEqual(after.counts, before.counts, `${label}: the board is untouched`)
}

// Nothing was persisted either: the next successful write must not flush a
// rejected plan's leftovers to disk.
const onDiskAfter = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'))
const names = Object.values(onDiskAfter.teams[created.team].projects).map((project) => project.name)
assert.equal(names.includes('Half-built project'), false, 'the rejected project never reached the state file')
assert.equal(names.includes('Cyclic project'), false, 'the cyclic project never reached the state file')

// --- 8. A reopen marks the artifact it already left behind -----------------
// Accepting writes the delivery artifact. Reopening the card must not leave a
// document behind that still says "accepted": the project would show a
// delivered result for work that is back in someone's hands.
const reopenedBit = await call('desk_task_update', { taskId: brief.id, action: 'reopen', note: 'copy lost the pricing line' }, 'sess-lead')
assert.equal(reopenedBit.task.status, 'open', 'a rejected delivery returns to the open queue')
const marked = await call('desk_doc_get', { projectId: plan.project.id, path: archivedPath }, 'sess-lead')
assert.match(marked.body, /reopened/, 'the artifact stops claiming it was accepted')
assert.match(marked.body, /## Reopen reason[\s\S]*copy lost the pricing line/, 'and says why it came back')

// Put the reopened card back through the gates: the downstream cards wait on it,
// and the acceptance is what re-stamps its own artifact at the same path.
const reclaimBit = await call('desk_task_update', { taskId: brief.id, action: 'claim', confirm: true }, seats.pm)
const resubmitBit = await call('desk_task_update', { taskId: brief.id, action: 'complete', expectedRevision: reclaimBit.task.revision, note: 'pricing line restored' }, seats.pm)
const reverifyBit = await call('desk_task_update', { taskId: brief.id, action: 'verify', expectedRevision: resubmitBit.task.revision, note: 'the line is there' }, seats.tester)
const reclosedBit = await call('desk_task_update', { taskId: brief.id, action: 'accept', expectedRevision: reverifyBit.task.revision }, 'sess-lead')
assert.equal(reclosedBit.task.status, 'done')
const restamped = await call('desk_doc_get', { projectId: plan.project.id, path: archivedPath }, 'sess-lead')
assert.match(restamped.body, /accepted/, 're-accepting re-stamps the same artifact instead of leaving the reopen mark')
assert.doesNotMatch(restamped.body, /reopened/, 'and the reopen mark is gone once it is accepted again')

// --- 9b. Versions are kept, and one can be brought back -------------------
// A document used to have only its current bytes: `put` overwrote them, so
// "what did the acceptance criteria say before" had no answer at all.
const specId = plan.project.id
await call('desk_doc_put', { projectId: specId, path: 'spec.md', body: 'v1\n' }, 'sess-lead')
const draftList = await call('desk_doc_list', { projectId: specId }, 'sess-lead')
assert.equal(draftList.docs.find((row) => row.path === 'spec.md').status, 'draft', 'a user write lands as a draft')
await call('desk_doc_put', { projectId: specId, path: 'spec.md', body: 'v2\n', expectedRevision: 1 }, 'sess-lead')
await call('desk_doc_put', { projectId: specId, path: 'spec.md', body: 'v3\n', expectedRevision: 2 }, 'sess-lead')
const history = await call('desk_doc_history', { projectId: specId, path: 'spec.md' }, 'sess-lead')
assert.deepEqual(history.entries.map((row) => row.revision), [2, 1], 'the kept versions come back newest first')
assert.equal(history.entries[0].sha256.length, 64, 'each version carries the hash it had')
const oldBody = await call('desk_doc_get', { projectId: specId, path: 'spec.md', revision: 1 }, 'sess-lead')
assert.equal(oldBody.body, 'v1\n', 'an old revision reads back exactly as it was')
assert.equal(oldBody.historical, true, 'and says it is not the current one')
const restoredDoc = await call('desk_doc_restore', { projectId: specId, path: 'spec.md', revision: 1 }, 'sess-lead')
assert.equal(restoredDoc.restoredFrom, 1)
assert.equal(restoredDoc.revision, 4, 'a restore is a new revision, not a rewind of the counter')
assert.equal((await call('desk_doc_get', { projectId: specId, path: 'spec.md' }, 'sess-lead')).body, 'v1\n')
const published = await call('desk_doc_publish', { projectId: specId, path: 'spec.md' }, 'sess-lead')
assert.equal(published.status, 'published', 'a draft can be approved')
const publishedList = await call('desk_doc_list', { projectId: specId }, 'sess-lead')
const publishedRow = publishedList.docs.find((row) => row.path === 'spec.md')
assert.equal(publishedRow.status, 'published')
assert.equal(publishedRow.versions, 4, 'and the row counts what it kept')
// Deleting takes the kept versions with it, so nothing readable is left behind.
await call('desk_doc_delete', { projectId: specId, path: 'spec.md', expectedRevision: 4 }, 'sess-lead')
assert.equal((await call('desk_doc_list', { projectId: specId }, 'sess-lead')).docs.some((row) => row.path === 'spec.md'), false)

// --- 9c. Delivery evidence is not a document you can roll back ------------
// The artifact records what was accepted. Restoring an older revision would
// rewrite the record while the card still says done, so it is refused and the
// way back is reopening the task.
await assert.rejects(
  async () => call('desk_doc_restore', { projectId: plan.project.id, path: archivedPath, revision: 1 }, 'sess-lead'),
  /archived task output/,
  'a task artifact cannot be rolled back',
)
const artifactNow = await call('desk_doc_get', { projectId: plan.project.id, path: archivedPath }, 'sess-lead')
assert.equal(artifactNow.historical === true, false, 'and its current revision is untouched')

// --- 9d. A row whose file was lost can be repaired by writing it again ----
// Keeping history must not be a precondition for fixing a broken document: the
// version snapshot is skipped when the old file is gone, and the put succeeds.
await call('desk_doc_put', { projectId: plan.project.id, path: 'repair.md', body: 'first\n' }, 'sess-lead')
const repairPath = path.join(root, 'docs', plan.project.id, 'repair.md')
fs.rmSync(repairPath, { force: true })
const repaired = await call('desk_doc_put', { projectId: plan.project.id, path: 'repair.md', body: 'second\n', expectedRevision: 1 }, 'sess-lead')
assert.equal(repaired.revision, 2, 'the rewrite goes through even though the old bytes were gone')
assert.equal((await call('desk_doc_get', { projectId: plan.project.id, path: 'repair.md' }, 'sess-lead')).body, 'second\n')
await call('desk_doc_delete', { projectId: plan.project.id, path: 'repair.md', expectedRevision: 2 }, 'sess-lead')

// --- 10. A delivery that cannot be archived says so on its card ------------
// The quota is a real limit; a card that reached "done" without its artifact is
// a fact the board must show, not a line in the hub log.
for (let index = 1; index <= 19; index += 1) {
  await call('desk_doc_put', {
    projectId: plan.project.id,
    path: `fill-${String(index).padStart(2, '0')}.md`,
    body: `# Filler ${index}`,
  }, 'sess-lead')
}
const full = await call('desk_doc_list', { projectId: plan.project.id }, 'sess-lead')
assert.equal(full.docs.length, 20, 'the project is at its document quota')
// A card that never archived before needs a NEW path, which is the only way the
// quota can bite: re-accepting the same card would rewrite its own artifact.
const specCard = (await call('desk_roster', {}, 'sess-lead')).tasks.find((task) => task.title === 'Write the static data contract')
assert.ok(specCard, 'the second project card is on the board')
const specClaim = await call('desk_task_update', { taskId: specCard.id, action: 'claim', confirm: true }, seats.dev)
const specDone = await call('desk_task_update', { taskId: specCard.id, action: 'complete', expectedRevision: specClaim.task.revision, note: 'contract.json written' }, seats.dev)
const specVerified = await call('desk_task_update', { taskId: specCard.id, action: 'verify', expectedRevision: specDone.task.revision, note: 'it parses' }, seats.tester)
const specClosed = await call('desk_task_update', { taskId: specCard.id, action: 'accept', expectedRevision: specVerified.task.revision }, 'sess-lead')
assert.equal(specClosed.task.status, 'done', 'acceptance still closes the card when the archive cannot be written')
const afterQuota = await call('desk_roster', {}, 'sess-lead')
const failedCard = afterQuota.tasks.find((task) => task.id === specCard.id)
assert.match(String(failedCard.archiveError), /quota/, 'the card carries the reason its delivery is missing')
const stillFull = await call('desk_doc_list', { projectId: plan.project.id }, 'sess-lead')
assert.equal(stillFull.docs.length, 20, 'a failed archive adds no document')
assert.equal(stillFull.docs.some((row) => row.path === `${specCard.id}.md`), false, 'the missing delivery is provably absent, not silently replaced')

// --- 11. An indexed document replaced by a symlink is refused --------------
// The write path guards the directory; a read that trusted path.join would
// follow a file symlink planted inside it and hand back anything on the host.
// The document has to be in the index first: that is the state an attacker who
// can write the docs directory actually leaves behind.
const docsDir = path.join(root, 'docs', plan.project.id)
const secretFile = path.join(root, 'outside-secret.md')
fs.writeFileSync(secretFile, 'this is not a project document')
fs.rmSync(path.join(docsDir, 'fill-01.md'), { force: true })
fs.symlinkSync(secretFile, path.join(docsDir, 'fill-01.md'))
await assert.rejects(
  async () => call('desk_doc_get', { projectId: plan.project.id, path: 'fill-01.md' }, 'sess-lead'),
  /symlink/,
  'a linked file is refused, not followed',
)

console.log('PASS  project → group → task tree, group dependencies gate dispatch, parallel siblings, lane inheritance, panel project view, plan atomicity (a refused plan commits nothing), a reopen that marks its artifact, a symlinked document refused, an unarchived delivery reported on its card, seatless planning is refused')
console.log('state file:', path.join(root, 'state.json'))
