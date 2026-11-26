# Team desk

Team desk turns several DSH Sessions into one small delivery team: a Lead, a PM,
a Dev, and a Tester. Each member is an ordinary Session — with its own preset,
its own subagents, and its own model — that joined the team with an invitation
code or was started by the team itself. The plugin adds what a single Session
cannot have on its own: durable shared state, membership by invitation, decision
requests that travel between Sessions, a two-gate acceptance chain, and a
dispatch loop that starts work when a task becomes ready instead of when a user
types.

## The model

```
team (durable board)
├── lead      Session A  ── team-lead
│                          ├─ intake     requirement doc → goal, constraints
│                          └─ decompose  goal → lanes, deps, acceptance
├── pm        Session B  ── team-pm
│                          ├─ clarify    requirement interview
│                          └─ plan_work  goal → task graph
├── dev       Session C  ── team-dev
│                          ├─ frontend   interface work
│                          └─ unit_test  tests the acceptance names
└── tester    Session D  ── team-tester
                           └─ probe     reproduce a failure, write the check
```

The lane a member sits in is the preset it was composed with, not its label.
Every task records the lane and the preset it was created for, so dispatch,
routing, and the acceptance chain compare presets — a profile may rename a lane,
remap it to its own preset id, or run two developers, and the board still hands
the task to a seat that can do it.

The team is not a subagent tree. Every member is a root Session, so each one can
compose its own recursion, model, and tools, and a member going offline never
collapses the others. The board — not a parent Agent — is the shared memory.

The second layer is inside each member: a role preset that mounts
`@deepseek-ai/dsh-tool-subagent` once per child preset. That is what makes a
member a main agent instead of a generalist. `team-clarify` and `team-plan` can
read the repository but cannot write it, and no child preset carries the board
tools, so a child answers its one question and returns.

## Getting a team running

1. In the Session that holds the requirement, under the `team-lead` preset:

   ```
   desk_create { goal: "Ship the login page with tests" }
   ```

   The reply carries the team id and the Lead brief. `role` defaults to `lead`;
   a planner Session may create the team as `pm` instead.

2. Either invite a person or staff the seat:

   ```
   desk_invite { teamId: "team-6f3a91", role: "dev",  memberName: "Dana" }
   desk_invite { teamId: "team-6f3a91", role: "tester", memberName: "Rui" }
   ```

   An invited Session joins from its own window, started under `team-dev` /
   `team-tester`:

   ```
   desk_join { code: "A1B2C3" }
   ```

   Or the Lead starts the member itself, role preset already composed:

   ```
   desk_staff { role: "dev", memberName: "Dana", note: "Own src/login" }
   → { session: "9f0c…", member: "Dana", preset: "team-dev" }
   ```

   A staffed member is a real Session: it appears in the sidebar, its transcript
   is durable, and a person can open it and take over. Nobody had to open it for
   the team to start. The team names that Session after the work it holds —
   `Session endpoint · Dev`, then `Login e2e · Tester` once the tester takes it —
   through the `sessionTitle` service, so a sidebar of members says which card
   each one is on. A Session a person joined keeps the name its owner gave it.

3. The Lead decomposes the work. A requirement is a **project**; inside it, work
   is grouped by kind (`clarify`, `frontend`, `backend`, `test`, `other`), and
   the groups carry the order between them. One call opens the whole tree:

   ```
   desk_plan {
     project: { name: "Login 1.0", goal: "Login page only; signup is next release" },
     groups: [
       { key: "spec", kind: "clarify" },
       { key: "ui", kind: "frontend", dependsOn: ["spec"] },
       { key: "api", kind: "backend", dependsOn: ["spec"] },
       { key: "check", kind: "test", dependsOn: ["ui", "api"] }
     ],
     tasks: [
       { key: "brief", group: "spec", title: "One-page copy and scope", acceptance: "copy.md has the three sections" },
       { key: "form", group: "ui", title: "Build the login form", dependsOn: ["brief"], scope: ["src/login"], acceptance: "GET /login returns 200 with a password field" },
       { key: "token", group: "api", title: "Session endpoint", dependsOn: ["brief"], acceptance: "POST /session with a bad password returns 401" },
       { key: "e2e", group: "check", title: "Login e2e", dependsOn: ["form", "token"], acceptance: "the e2e run prints PASS for all three cases" }
     ]
   }
   ```

   Every plan card must carry an acceptance check. A plan with a card that has
   none is refused **before anything is created**, and the error names the key:
   a brief nobody can verify would otherwise sit in the open queue and reach a
   member as an unanswerable offer.

   A group dependency is satisfied only when **every** task in the upstream
   group is `done`; an empty upstream group counts as satisfied, so a typo
   cannot strand a chain forever. Tasks keep their own `dependsOn` as well, and
   both gates must open before the board offers a card.

   Each task also carries a lane, the acceptance check that decides whether it
   is done, and the tasks it waits for:

   ```
   desk_task_create {
     title: "Implement the login form",
     lane: "dev",
     acceptance: "pnpm test login passes and the form rejects an empty password",
     scope: ["src/login"]
   }
   desk_task_create { title: "Verify the login form", lane: "tester",
                      dependsOn: ["task-19c4e2"], acceptance: "pnpm test login && pnpm e2e" }
   ```

   Naming `lane` instead of `assignee` is what makes the team scale: the board
   routes the task to the least-loaded member composed with `team-dev`.

### From a conversation to the workbench

The Lead usually recognises work while reading a requirement or talking to a
person — in a Session that is not necessarily a team seat. Two tools make that
path short:

```
desk_workbench { teamId: "team-6f3a91" }   // both filters are optional
→ { kind: "workbench", teams: [...], counts: {...}, next: "..." }
```

`desk_workbench` reads every team, project, group and card in one compact
snapshot: lanes with the members composed for them, owners, statuses,
acceptance checks, dependencies and the blocked flag. It is read-only and works
from any Session, including one with no team seat. Read it before filing work
so a recognised task is not a duplicate and lands in the right project or
group.

```
desk_dispatch {
  teamId: "team-6f3a91",          // optional when the profile has one team
  dispatch: true,                 // optional: send work orders right away
  tasks: [
    { key: "copy", title: "Write the signup copy", lane: "pm",
      acceptance: "copy.md has headline, subhead and the out-of-scope list" },
    { key: "form", title: "Build the signup form", group: "frontend",
      dependsOn: ["copy"], scope: ["src/signup"],
      acceptance: "pnpm test signup exits 0" }
  ]
}
→ { team, created: [{ key, id, ready }], dispatch: { queued, delivered },
    workbench: {...}, next: "..." }
```

`desk_dispatch` files recognised tasks in one call. `key` is a local alias: a
later task names it in `dependsOn` without knowing the generated id. A card
named into a group inherits that group's lane, and the same owner-routing,
dependency and intake rules as the panel apply. Every card is drafted against a
copy of the team first, so a bad dependency or unknown group leaves the board
untouched. With `dispatch: true` the Host runs one dispatch pass after the
cards are written, so ready work reaches an idle member without waiting for the
timer.

Everything after the cards exist is workbench follow-up: members claim and
complete them, the tester verifies, the Lead accepts, and counters and decisions are
answered on the board. The Lead returns to `desk_workbench` to watch progress,
and uses `desk_answer` only when a member asks for a decision.

A Session that holds a seat must be that team's Lead or PM to dispatch. Reading
a named board stays open to any Session — a Lead can look before joining — but a
write is a seat's right: a window that belongs to no team cannot create a
project, plan one, file cards or revive a seat by naming the team id. Without a
seat there is nobody the board could hold responsible for the card, and treating
"no seat" as the console's authority made a window *outside* every team the most
powerful caller in the profile. The board panel is the exception and not a
parallel rule: it speaks as the console, which owns the local board.

The same identity applies to planning: `desk_project_create`, `desk_group_create`
and `desk_plan` accept a window when it names the team explicitly, provided it
holds a manager seat in that team, so the Session that files the work can also
lay out the project it files into.

The same two moves are available without typing a tool call. Two icons sit at
the foot of every assistant message (the `conversation.chat.assistant-actions`
client slot):

```
teamDesk/messageAction { op: "context",   sessionId, messageId }
teamDesk/messageAction { op: "decompose", sessionId, messageId, teamId? }
→ { ok, workbench, created?, team?, next? }
```

`context` opens a popover with the compact digest. `decompose` reads the message
through the optional `sessionQuery` Host service (`inspectSession` +
`deriveMessages`), parses its markdown checklist or bullets into cards, and
files them through the same `dispatchTasks` rules `desk_dispatch` uses. A
free-form message becomes one card carrying the text. It is a text parse, not an
LLM call: the button files what the message already says. The action is read-only
on a member DSH and refuses there for `decompose`, just like the tools. The
handler is installed once per Host through `setMessageAction` in `bridge.js` and
served by the `teamDesk/messageAction` Remote method in `service.js`.

4. Wake the team, or let the timer do it:

   ```
   desk_tick {}
   ```

   A ready task whose owner is live and idle receives a work order message. The
   owner claims it, does the work, and completes it with evidence:

   ```
   desk_task_update { taskId: "task-19c4e2", action: "claim", expectedRevision: 1 }
   ...
   desk_task_update { taskId: "task-19c4e2", action: "complete",
                      note: "pnpm test login: 12 passed" }
   ```

5. The tester verifies independently, then the Lead closes or sends it back:

   ```
   desk_task_update { taskId: "task-19c4e2", action: "verify",
                      note: "pnpm test login: 12 passed, empty password rejected" }
   desk_task_update { taskId: "task-19c4e2", action: "accept",
                      note: "matches the acceptance check" }
   ```

   The tester can reject instead, with the failing command:

   ```
   desk_task_update { taskId: "task-19c4e2", action: "reopen",
                      note: "pnpm test login fails on empty password" }
   ```

## Who starts the work

Nothing in the loop needs a user turn. With `intervalMs: 20000` the Host runs a
pass on a timer; each pass first repairs the roster (see below), then queues a
work order for every ready task whose owner is live and idle, then flushes the
outbox into the members' inboxes with `agent.followup()`. A member that finishes
a task completes it, which makes the next task ready, which the next pass
dispatches. The chain stops when no ready task has an idle owner — a member still
working, a dependency unfinished, or a Session that belongs to a person and is
closed.

A task that is `claimed` is normally in flight, so the pass leaves it alone. It is
picked up again only when the claim is older than `claimRetryMs` (5 minutes) *and*
the owner is idle, which cannot happen while the member is actually working. That
covers the case a completed-turn-only rule would strand: a turn that was aborted
mid-task, or an Agent that the process took away and later restored, leaves the
task claimed with nobody driving it. The re-issue opens with `You still hold task
…` so the member continues from its own transcript instead of starting over.

The person stays in the loop through two channels: a member can `desk_ask` them
(or another member) a decision, and the answer arrives as a message; and every
member Session is open to its owner, who can read the transcript and type into it
like any other Session.

## Decisions that need a person

A member does not block on a question. It records the request and keeps working:

```
desk_ask { to: "Dana", question: "Password reset in scope? If yes the form needs an email field." }
→ { ask: "ask-77c1d0", delivered: true }
```

The question appears in Dana's Session as a message. Dana answers, and the answer
comes back to the asker as another message:

```
desk_answer { askId: "ask-77c1d0", answer: "Out of scope; ship without it." }
```

## The page is a participant

The board panel is not a monitor. `teamDesk/act` takes one intent at a time and
runs it through `boardAct()` in `index.js`, so the page and the tools share one
set of rules — the panel cannot reach a state a `desk_*` call would refuse:

| Intent | What it does | Who may send it |
|---|---|---|
| `createTeam` | New team owned by the person at the page; no Session is created | any host |
| `deleteTeam` | Delete a team that holds no tasks, with its docs, asks and notices; a team with cards is refused | host |
| `invite` / `staff` | Issue a code, or start a member Session here with its preset composed | host |
| `taskCreate` / `taskUpdate` | Add work; `assign`, `complete`, `verify`, `accept`, `reopen`, `release` as the manager | host |
| `send` / `ask` / `answer` | Message, question, answer — the person speaks as the team owner | host |
| `dispatch` | Run one pass now, and report `{ queued, delivered }` | host |
| `dismiss` | Remove a member, stop a staffed Session, return its tasks | host |
| `join` / `leave` | Redeem an invitation over HTTP, or give the seat back | any DSH without a hub |
| `taskUpdate` / `send` / `ask` / `answer` / `leave` | The same verbs, forwarded to the hub with the member token | member |

One page sits on that endpoint. `team-desk` is a master-detail workspace in the
native automation-task shape: a project list that stays put on the left and a
detail pane that opens beside the row you pick. The detail is drawn as its own
card with a gap to the list, so opening a row narrows the list evenly rather
than slicing a column off its edge; the divider between the panes is a drag
handle (`--td-detail-w`, bounded by `DETAIL_MIN_PX` and `DETAIL_MAX_RATIO`,
remembered in `localStorage`), which is how the reader decides how much of the
panel the detail deserves. The list is the only
navigation — one row per project (the team is a tag on it), one per team for
loose unprojected work, and an *All teams* row for the whole portfolio. The
old team-first rail, project menu, project-card strip and the dense six-column
board are gone; a team is a tag in the detail header and one view among five.

The detail is scoped to the selected row. Over one project or team it offers
*Overview*, *Tasks*, *Timeline* (the Gantt), *People* and *Inbox*; over the
whole profile *Overview* becomes the portfolio dashboard (KPI tiles, a queue
of everything waiting on a person, one card per project) and *Tasks* becomes
the cross-project queue. The queue deliberately owns no new rule: an open row
renders a `TaskCard`, so every verb is the same call with the same guards, and
cas (`expectedRevision`) still comes from the row's revision. The create and
dispatch verbs the board held now sit on the queue's section head. A view's tab
badge counts what that view will draw in the current scope, so a project detail
never advertises another project's work.

The task table sizes itself against the pane it is drawn in, not the window.
`container-type: inline-size` on `.td-table` and `@container` rules drop the
acceptance and lane columns as the pane narrows, and every column is either
`auto` or `minmax(0, 1fr)`, so a row can never outgrow the table. Viewport
media queries were wrong here: the detail pane is 46% of a 960px column, so a
1400px window still left a 400px table whose trailing columns were clipped —
the update age (`updated`) was not on screen at all.

Because the console has no Session, it is a synthetic identity (`CONSOLE`): the
manager of every team on this Host, named `team.owner` in messages, never a
member in storage and never "online". Work addressed to it is not queued for an
Agent — `flush` parses the envelope and appends a notice the page shows:

```
from: "Ash"   kind: "question"   text: "Is 300ms debounce acceptable?"
```

That is also how a member reports back: `desk_send { to: "owner" }` resolves to
the person looking at the board instead of failing as an unknown name, and
`desk_ask { to: "owner" }` puts a decision into the same panel section that
answers questions asked of members.

## Wake semantics

`desk_send`, `desk_ask`, and the dispatch pass all deliver through the live Agent
registry. A message to a live Session is a `followup`, so it opens a turn on its
own. A message to a closed Session stays in `state.json` and is delivered by the
next dispatch pass after that Session is live again. Nothing is lost, but nothing
is delivered to a Session that is not running in this process.

The exception is a network member: it has no Agent here at all, so `flush` parks
the message in that member's inbox instead of the outbox, and the member's own
DSH picks it up (see below). A parked order is checked against the board again
at serve time, not only when it was queued: the card may have moved while the
inbox waited, and serving the original snapshot would make a returning seat redo
work that is already in review.

`desk_roster` separates "away" from "unreachable": a joined seat whose Session
is closed has no Agent the team can start, so its row carries `needsSession` and
`desk_send` returns that hint instead of a silent `delivered: false`.

## Across accounts

`mode: hub` starts an HTTP surface on the team host; `mode: member` points a
different DSH at it. The split is deliberately narrow:

```
POST /team-desk/join      code + name + role -> token, member key
GET  /team-desk/board     the team, its tasks, my open questions
GET  /team-desk/poll      messages after my cursor, long-polled up to 30 s
POST /team-desk/task      claim / complete / release / reopen / amend
POST /team-desk/send      message another member
POST /team-desk/ask       open a decision request
POST /team-desk/answer    answer one addressed to me
POST /team-desk/heartbeat lastSeenAt + whether I am mid-turn
POST /team-desk/leave     free my seat and release what I hold

PUT    /team-desk/doc     create or replace one document
GET    /team-desk/doc     read one document with its body
DELETE /team-desk/doc     remove one document
GET    /team-desk/docs    list a project's documents (metadata only)
```

The hub never trusts a caller's claim about who it is: the bearer token is
resolved to a member key, and that key is passed to the same `taskAction`,
`sendMessage`, `askMember`, `answerAsk`, `docPut`, `docGet`, `docList`, and
`docDelete` functions a local Session uses. A remote member therefore cannot
complete someone else's task, amend with the wrong role, skip a revision check,
or write a project document from a dev seat.

Two details make it survive a network rather than merely work on one:

- **The cursor belongs to the member.** `poll` serves everything after `since`
  and the member persists its own cursor in `<root>/member.json`. A dropped
  connection, a crash, or a laptop closed overnight re-reads from the last
  acknowledged seq; the hub keeps the tail so a reconnect is not a loss. The
  cursor is also an acknowledgement: rows at or below it are pruned from the
  durable inbox on the next poll, so the queue holds only what is still unread.
  The 500-row cap is a corruption backstop rather than the working limit — with
  the prune in place, hitting it means a seat stopped polling for good.
- **A write wakes the poll.** Anything that puts a message in a member's inbox —
  a tool call, a panel action, an answer — pokes the long poll, so a person who
  sends from the board does not wait out the poll's own timeout.
- **Liveness is a heartbeat, not a registry lookup.** A local member is idle when
  `ctx.agents.get(...).status === 'idle'`; a remote member says `busy` in its
  20-second beat, and the dispatch pass uses that instead. Without it, dispatch
  would either never fire for a remote member or interrupt one mid-turn.

A member Host starts a Session only when an order arrives, with the role preset
from `presets`, in `workdir`. It resumes that Session for every later order, so
the member keeps one continuous transcript rather than one Session per task.

## Project documents

A team's understanding of a project is the part that usually travels by
copy-paste: the brief, the constraints, the API shape, the acceptance wording.
Handing those files to each seat works once and then drifts, because the copy in
a member's `workdir` is not the copy the PM edited this morning. The board
therefore owns the documents themselves.

The bytes are plain Markdown under the state root, one directory per project:

```
<root>/docs/<projectId>/<path>
```

and the board holds only an index row per file — path, revision, sha256, byte
count, who wrote it, when. The body is never part of the board snapshot, so a
`board` call or a re-dispatch does not carry 60KB of prose to every member. Four
tools sit on top:

```
desk_doc_put     create or replace; returns path, revision, sha256, bytes
desk_doc_get     read one document: index row plus body
desk_doc_list    metadata for every document in a project
desk_doc_delete  remove one document
```

The gate is the seat, not the tool registration. Lead and PM write; every seat
reads; a Session with no seat in the team can do neither, and the console — which
has no seat — speaks as the Lead, so a person at the panel is not locked out of
their own project. That is the same asymmetry as acceptance: the people who own
the plan own its text.

A write is deliberately narrow:

- **One flat name.** `^[a-z][a-z0-9._-]{0,59}\.md$` — lowercase, no directories,
  at most 63 characters, always `.md`. A name that could climb out of the
  project's directory is rejected as a name, not sanitised into a different one,
  so the index can never point somewhere the reader would not look.
- **A revision you can hold.** `expectedRevision` is compared before anything
  touches the disk; a mismatch is a `409` and leaves the file, its mtime and the
  index exactly as they were. Pass `0` to create; omit it to overwrite.
- **Bytes on disk are the truth.** The body goes to `<path>.<pid>.tmp` and is
  renamed into place, then re-read to compute sha256 and length. Hashing the JS
  string instead would disagree with the file for a BOM or a lone surrogate.
- **Quotas.** 64KB per document, 20 documents per project. A document is a
  brief, not an artefact store; anything larger belongs in the project's own
  repository.

Two things reach members without anyone asking. A work order carries a digest of
the project's documents — at most three lines of `path rN (sha xxxxxxxx)`, then
`+N more` — and the task remembers the digest it last issued in `docsSeen`, so a
re-dispatch that changes nothing does not repeat it, while a document that moved
appears with its new revision. A write also sends one `Docs: …` notice, again
version-only, to the assignees of that project's cards, and that notice goes
through the same staleness check as any other queued message. Nobody has to poll,
and nobody gets a whole document pushed into their inbox.

Over HTTP the same calls are `PUT`, `GET` and `DELETE /team-desk/doc` plus
`GET /team-desk/docs`, authenticated by the member token exactly like the board
routes. They are charged to their own rate-limit bucket: a member long-polling for
messages must not spend the allowance it needs to read a brief. Before a write the
hub compares real paths on both sides of the docs root, so a symlinked project
directory is refused rather than allowed to put the file outside the tree the
index describes.

Two counters decide whether a caller gets in at all. `clientIp()` uses the socket
address unless `trustProxy` is on, in which case it takes the first hop of
`X-Forwarded-For` — turn that on only behind a proxy you control, because the
header is otherwise spoofable. Requests then fall into two buckets, `join` and
`doc`, each 20 per IP per 60 seconds; the request past that is a `429` and the
host logs one `limit <bucket> ip=… n=…` line. `limitCounters(bucket)` exposes the
per-IP tally, which is how a test proves the buckets are separate instead of
trusting the constant. The whole surface — tools, routes, digest, notices,
`trustProxy` — shipped in 1.0.0.

What this is not: there is no history. `put` replaces the bytes and bumps the
revision, the old text is gone, and `docs/<projectId>/` is the only copy. There is
no cross-project copy either — a document belongs to the project it was written
in, and a new project starts with an empty set.

## Coming back after a restart

A staffed member has no owner holding its window open, so the plugin keeps it
alive across process restarts. Every pass calls `repairStaffed` first: for each
member the team started whose Agent is gone it calls

```
ctx.agents.resume({ resumeSessionId, setup: (agentCtx) => presets.mount(agentCtx, rolePreset) })
```

which reloads the persisted transcript of the same Session and re-mounts the role
composition, because a preset is never durable. A member that still owns open
work is then told the process restarted and that it should re-read the board.

Repair is cooldown-based (`60s` per member) rather than a one-shot boot pass on
purpose. At reload time the previous composition may still hold the old Agents;
a one-shot pass would see them live, skip them, and then the teardown would leave
the team offline with nobody to restart it. Running it on every pass makes the
team heal itself after a crash, a reload, or a member that dropped out.

A member that joined by hand is never resumed: that Session belongs to its owner,
who opens it when they want to work.

Staffed members also run with `memberApproval: never` (configurable). Their turn
must never sit on an approval prompt nobody will answer; with `never` the single
request fails closed and the member adapts in its transcript. A member that needs
a decision asks a person with `desk_ask` instead, which is a message, not a modal.

## A gate before the work: `needConfirm`

The two gates below close a delivery. `needConfirm` opens one at intake: a
person must approve the brief before the assigned member's agent may claim it.
It deliberately reuses the existing decision seam instead of adding a second
approval system. On dispatch the board files an ask with
`kind: 'intake-confirm'` addressed to `CONSOLE` (the person at the panel); its
task carries `confirmState: 'pending'` and the work order says not to claim.
`taskAction`'s `claim` refuses any state other than `approved`, while `counter`
and `decline` remain available. `answerAsk` interprets the reply (approve words
unlock and queue a notice; anything else returns the card to `open`), records
the answerer and timestamp on the card, and closes the ask. A sweep in
`dispatch` expires asks older than `confirmTimeoutMs` (default 24h), returns the
card to `open`, and leaves a notice; a 60-second cooldown stops the same pass
from re-asking immediately. The panel renders the gate as an Inbox card with
two buttons and as a chip on `TaskCard`; every rule stays in `index.js`.

## What "done" means here

A task has two gates, and neither is the author:

```
claimed ──complete──▶ review ──verify──▶ verified ──accept──▶ done
              ▲          │                  │
              └──reopen──┘                  └──reopen──▶ claimed
```

`complete` is the owner's submission: it moves the task to `review` with its
evidence and wakes the tester seat, the Lead, and the board. `verify` is the
tester's own run — it requires the tester preset, refuses the author, and records
the command it ran. `accept` closes the task, and is allowed only to a manager
(Lead, PM, team creator, board owner) and only from `verified` while a tester
seat exists.

`reopen` is stage-aware. A rejection at verification returns the task to `open`
so it can be picked up again; a rejection at the Lead's gate returns it to `claimed`, because
the work exists and only the last mile does not, so the owner fixes it and
resubmits. A card that was already `done` is a rejected delivery, so it goes back
to `open` for re-triage.

`release` is the one verb for "I am handing this back", and it only applies before
submission: `review`, `verified` and `done` refuse it and point at `reopen`, so a
verification verdict or an acceptance cannot be discarded by re-queueing the
card. Because
the card goes back to the open queue, `release` also clears the recorded
verification, so the audit view never shows a verdict on a card nobody verified.

A team with no tester seat (the two-person case, or after the tester is
dismissed) collapses the chain: `accept` is allowed straight from `review`, and
the board shows the single remaining gate. That is also the recovery path when a
tester account disappears mid-project.

A dependency is satisfied only by an accepted task, so later work cannot be built
on output that passed verification but was never signed off.

A card also carries what is attached to it (`attachments`: a label and an
http(s) link — the board references files rather than storing binaries, because
the document store is deliberately text), its `parentId` when it is a subtask
(a parent cannot be accepted while a child is open), and a saved `template` on
the team that `desk_task_create` can start from.

A card also carries what is attached to it (`attachments`: a label and an
http(s) link — the board references files rather than storing binaries, because
the document store is deliberately text), its `parentId` when it is a subtask
(a parent cannot be accepted while a child is open), and the team's saved
`templates`, which `desk_task_create { template }` can start a card from.

A card also carries its plan — `priority`, `dueAt` and `estimateMinutes`, with
`workedMinutes` accumulated by `log` — because a deadline that only exists in a
message cannot be sorted, counted or reported late. A card past its deadline is
*overdue*, which leads the decision queue and the risk section. A card is one row
in that queue: when it is both late and at a gate, the row names the gate and
carries "overdue" beside it, and a question is listed once — as the ask, never as
the notice that announced it. `withdraw` takes
a card out of play for everyone (`readyToDispatch` refuses it, `progressOf`
skips it) while keeping it on the board with its reason and history; `restore`
puts it back. Neither is a status: the lifecycle the gates read is unchanged.
Two rules keep that safe. A card others depend on cannot be withdrawn — a
withdrawn dependency is never `done`, so its dependents would stay blocked for
ever while the board could only say "blocked" — and setting aside a card in
`review` or `verified` resets its stage exactly the way `reopen` does, so the
old verdict cannot be accepted later. `delete` refuses a `done` card (its
artifact would point at a task nobody can open) and promotes a deleted parent's
subtasks to cards of their own, recording why on each.

`desk_dispatch` and `desk_plan` take the same planning fields as
`desk_task_create` — `priority`, `dueAt`, `estimateMinutes`, `template` and
`parent` — so a batch filed in one call carries its deadlines, and
`desk_workbench` reports `priority`, `dueAt`/`overdue`, effort, `subtasks`,
`blocks`/`waitsOn` and the attachment count next to each card.

A task therefore has one live revision at a time, and a stale `expectedRevision`
is rejected instead of silently overwriting newer work. `claim` is the member's
own confirmation that it takes the work; on an account that wants its user in
that loop, `memberApproval: ask` makes each `desk_*` write wait for that person.

Progress is derived from those states on every read (`progressOf` in
`index.js`): percent accepted, `done/total`, awaiting-verification,
awaiting-the-Lead, in-progress, open, plus `blocked`
(unfinished tasks whose dependencies are not done) and `unassigned` (unfinished
tasks with no owner). Nothing is cached, so adding scope visibly lowers the
percentage — which is the honest answer, not a bug.

`npm run demo` walks exactly this path across two processes: order, claim, a
file on disk, a report to the owner, a rejection with a note, a second pass, and
`EVIDENCE` with both revisions and the final percent.

## Configuration

```yaml
- insert:
    - id: team-desk
      name: dsh-team-desk
      config:
        root: ~/.dsh/team-desk   # state directory
        mode: local              # local | hub | member
        intervalMs: 0            # > 1000 enables automatic dispatch
        claimRetryMs: 300000     # re-issue a claim whose owner sits idle this long
        memberApproval: never     # never | ask | null (inherit)
        port: 8791               # hub: TCP port
        listen: 0.0.0.0          # hub: interface to bind
        hubUrl: ''               # member: base URL of the team host
        invite: ''               # member: code, first run only
        memberName: ''           # member: name inside the team
        memberRole: dev          # member: lead | pm | dev | tester
        workdir: ''              # member: cwd for its Session
        presets:                 # lane → preset id; "" leaves that lane uncomposed
          lead: team-lead
          pm: team-pm
          dev: team-dev
          tester: team-tester
```

Turn `intervalMs` on only when you want the team to start work by itself. With the
default `0`, nothing runs until a member or a user calls `desk_tick`.

## Limits worth knowing before you rely on it

- A local member must run in this DSH process; a staffed one is resumed after a
  restart, and a hand-joined one is not. A team across accounts uses `mode: hub`
  and `mode: member`, which is the durable path.
- The hub speaks plaintext HTTP with bearer tokens. Put it on a trusted network or
  behind TLS; do not expose the port directly.
- One hub per team. There is no federation, mirroring, or failover.
- A Session belongs to one team at a time.
- Write scope is advice. Two members editing one file is a review problem, not a
  blocked write. A network member writes in its own `workdir`, so scope means the
  same path relative to two different checkouts.
- A member that goes offline keeps its task; `desk_dismiss` releases its open
  work back to the board and stops the Session the team started.
- A remote inbox is capped at 200 messages. An order can be dropped for a member
  that stays away long enough to overflow it.
- Project documents are plaintext on the team host under `<root>/docs`, readable
  by every seat in the team, and there is no revision history behind the current
  file. Write them for that audience.
- Roles are presets and briefs, not sandboxes. A tester Session still holds every
  tool its preset gave it, and the board tools are registered Host-wide, so a
  child or an unrelated Session can call `desk_*` too. The chain is enforced by
  the board's rules (who may verify, who may accept), not by withholding tools.
- A preset cannot be swapped after a Session's first turn, so a member opened by
  hand must be started under its role preset, not opened first and corrected
  later.
