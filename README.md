# dsh-team-desk

**Team desk** turns DeepSeek Harness Sessions into a small delivery team.

[![version](https://img.shields.io/badge/version-1.0.0-2f6fb3)](CHANGELOG.md)
[![CI](https://github.com/muzhou91/dsh-team-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/muzhou91/dsh-team-desk/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-0b9e83)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20.11-3c873a)](package.json)

One Session per member, one durable board per team, and a dispatch loop that
hands out work without a user turn. Each lane carries an agent preset, so a
member is a main agent with its own subagents rather than one agent doing every
job.

A team has four lanes — **Lead**, **PM**, **Dev**, **Tester** — and a task moves
`open → proposed → claimed → review → verified → done`. The lane, not a name, is
what routes work: a task records the preset it was created for, and the board
hands it to the member composed with that preset.

![The workspace: project follow-up on the left, project detail on the right](docs/img/workspace.jpg)

Documentation: [architecture](docs/ARCHITECTURE.md) ·
[design and behaviour](docs/DETAIL.md) ·
[project-document contract](docs/DOCSHARE.md) ·
[operator manual (single-file HTML)](docs/MANUAL.html) ·
[changelog](CHANGELOG.md)

## Install

Requirements: DeepSeek Harness with the `slots`, `locale` and `connection`
services (the desktop and web apps both provide them), and Node.js 20.11 or
newer. The plugin has no third-party runtime dependencies.

```sh
git clone https://github.com/muzhou91/dsh-team-desk.git ~/.dsh/plugins/dsh-team-desk
```

Then register the bundle in the profile that should host it
(`~/.dsh/profiles/<profile>/package.json`):

```json
{
  "dependencies": {
    "dsh-team-desk": "link:/Users/you/.dsh/plugins/dsh-team-desk"
  },
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-team-desk"]
    }
  }
}
```

Use an absolute path: `link:` does not expand `~`. Restart DSH (or reload the
profile), and **Workspace** appears in the sidebar. The bundle's own
`cordis.patch.yml` adds the Host row, the board service, and the ten agent
presets; `intervalMs` starts at `0`, so installing the plugin does not start
turns in other Sessions until you raise it or call `desk_tick`.

## Quick start

1. Open **Workspace** and press **New team**. A name is enough; the goal can be
   written later. You become the Lead.
2. Add people. **Start a member** creates a Session here with its role preset
   composed; **Invite** gives you a code for someone on another DSH.
3. Press **New project** for the requirement, **Add group** for the kinds of
   work, then **Add task** with an acceptance command and a lane.
4. Press **Dispatch now**. The member claims the brief, does the work, and
   completes it with evidence.
5. The Tester re-runs the acceptance command and passes verification; the Lead
   accepts. A card cannot close any other way.

`proposed` is the intake gate. A dispatched task is an offer, not an order: the
member takes it (`claim`), sends it back with the change it needs (`counter`), or
refuses it with a reason (`decline`). A counter or a refusal goes to a person on
the Lead side — `amend` answers a counter and re-issues the brief; a declined
brief returns to the board and is not offered to the same member again. A brief
with no write scope or no acceptance check cannot be claimed on the agent's own
judgment: `claim` refuses until the caller passes `confirm: true`, which the
panel sends when the person behind the seat presses *take it*.

## What it adds

Twenty board tools, available to every Session in the profile, plus seven project-document tools described under [Project documents](#project-documents):

| Tool | Purpose |
|---|---|
| `desk_create` | Creates a team; the caller joins it as `lead` (the default), `pm`, `dev`, or `tester`. |
| `desk_invite` | Issues an invitation code for one lane; over the network it returns the hub URL and a copy-paste block for the other DSH. |
| `desk_join` | Redeems a code in a Session on this Host; that Session becomes the member. |
| `desk_staff` | Starts a member Session here, with its role preset composed, and hands it the kickoff. |
| `desk_dismiss` | Removes a member; a Session the team started is stopped, unfinished tasks return to the board. |
| `desk_seat_revive` | Brings a seat back after a restart: marks it staffed and resumes the same Session, so its cards keep their owner. |
| `desk_roster` | Team goal, members with preset, origin, and live state. |
| `desk_project_create` | Opens a project: one requirement, with its own goal and progress. |
| `desk_group_create` | Adds a group to a project — `clarify`, `frontend`, `backend`, `test`, `other` — with the lane its tasks inherit and the groups it waits for. |
| `desk_plan` | Opens a project, its groups, and their tasks in one call, with dependencies written as the keys you choose. |
| `desk_task_create` | Adds a task with a lane (or preset), acceptance, owner, dependencies, and write scope. Name a `group` to place it in a project: it inherits the group lane and waits for the group dependencies. |
| `desk_task_list` | Reads the board. |
| `desk_workbench` | Reads the whole workbench compactly — teams, projects, groups, cards, lanes, owners, statuses and dependencies — from any Session, so the Lead can recognise work without duplicating a card. |
| `desk_dispatch` | Files recognised tasks into the workbench in one call, with `key` + `dependsOn` for order, the same planning fields a single card takes (`priority`, `dueAt`, `estimateMinutes`, `template`, `parent`), and optional immediate dispatch. Follow-up stays on the workbench. |
| `desk_task_update` | `claim`, `counter`, `decline`, `complete`, `verify`, `accept`, `release`, `reopen`, `amend`, `assign`, `log`, `withdraw`, `restore`, `attach`, `detach` with revision checks. |
| `desk_template_save` | Save a reusable brief shape for a team; `desk_task_create { template }` starts a card from it. |
| `desk_send` | Sends a message to a member; pass `taskId` to file it on the task's thread. |
| `desk_ask` | Asks a member for a decision and returns immediately. |
| `desk_answer` | Answers a request; the asker receives the answer as a message. |
| `desk_tick` | Runs one pass now: repairs staffed members, then dispatches. |

### Chat-message actions (removed)

The two icons that used to sit at the foot of every assistant message —
"Decompose to workbench" and "Load workbench context" — were removed because
they did not work reliably. Nothing is registered on the
`conversation.chat.assistant-actions` slot anymore. The `teamDesk/messageAction`
Host endpoint still exists for tool-side callers, but it is no longer surfaced
in the chat UI; file work with `desk_dispatch` instead.

On a member Host the board tools proxy to the hub, so an agent cannot tell which
side of the network it is on. The tools that shape the team (`desk_create`,
`desk_invite`, `desk_join`, `desk_staff`, `desk_seat_revive`, `desk_dismiss`, `desk_project_create`,
`desk_group_create`, `desk_plan`, `desk_task_create`, `desk_dispatch`,
`desk_tick`) refuse to run on a member and say where they belong instead.

## The workspace

The bundle ships one browser page, not a board plus a task center. A **Workspace**
entry in the sidebar opens a centered, main-column page styled after the native
automation-task page. **Projects are the unit of follow-up**; a team is just one
attribute of a project, not the thing that organises the page.

- **The project follow-up list** is the constant left pane, not a page you leave.
  A heading carries the *New project* split action (with *New team* / *Join a
  team* behind a more-menu), a row of compact filter pills *All / In progress /
  Awaiting review / Completed*, and a search field. A new team needs only a
  name — the goal is optional and can be written later — and the little *New
  team* tab closes itself once the team is on the board. Below, one row per follow-up
  item — every project plus a row for a team's loose, unprojected work — shows a
  leading progress tile, the name, the goal, the team tag, a bar and a status
  label. Selecting a row opens its detail beside the list; the selected row is
  marked. A manager's *All teams* row opens the whole portfolio.
- **The detail pane** is a card of its own, set off the list by a gap, and
  belongs to the row you picked — the native automation-task master-detail
  pattern. Opening a row narrows the list evenly instead of cutting a column
  off it, and the divider between the panes can be dragged (left/right with the
  keyboard, double-click or `Home` to reset); the width it is left at is
  remembered. Its header is the project's
  name, goal, progress and a small tag strip: the team it belongs to, its group
  count and card count. A project then shows its groups as one compact strip —
  `Clarification` / `Front end` / `Back end` / `Tests` — each with its bar and the
  words that matter: `can run in parallel`, or `waiting on Front end`, plus *Add group*; a team with no
  project says so here instead of hiding it. Five views sit under that
  header, scoped to the selected row, and a close button returns the list to
  full width. A member opens on their own team's detail with the list still
  available; the team is one tag on the list and one view in the detail, never
  the axis that organises the page. The old team rail, project menu,
  project-card strip and the dense six-column board are gone.
- A team is the account and resource group; a project is one requirement;
  groups inside it are the kinds of work; tasks are the cards.
- The queue row expands into the card: the brief text and its write scope, the
  acceptance check, the discussion (the newest three replies, with one control to
  open the rest), and the verbs in the order a card meets them. A card whose
  delivery artifact failed to archive says so on the card.
- *Blocked* is its own switch and its own row on the dashboard: a card keeps its
  status while it waits on a dependency, so a status filter could never find it.
  A timeline bar opens the card it stands for.
- Removing a member and leaving a team ask once before they act, and the
  confirmation names who is about to lose the seat.
- The page remembers what you were looking at — the view, the open project, the
  open card, the verb panel, the queue filters and the drafts you were typing —
  and says so once when it restores them. A reload puts you back where you were
  instead of on the landing page.
- Below 900px the detail takes the whole width, so it carries its own
  *Back to the list* control instead of relying on the corner close button.
- The overview carries a short *Recent activity* trail of roster changes — who
  was invited, who joined, who left, who was removed — so the board answers that
  question itself instead of leaving it in the hub log.
- Surfaces, chips and callouts read the app's alias tokens with a light
  fallback, so the panel keeps the native automation-task look both inside and
  outside the harness. Text is set at 14px and scales through the page's em
  sizes. There is no panel-local appearance switch: the app's own theme
  controls the surrounding chrome, and the board reads whatever the host
  provides.
- Frames and dividers are a full 1px in the l1/l2 border steps so they stay
  legible against a white surface. Cards use the native radius tokens, controls
  are compact, and hover fills come from the interactive token. While the first
  board read is pending the page shows a simple `…` placeholder.
- The detail pane is a surface of the page, not a tinted card: sections inside
  it are outlines, so nothing sits on a grey slab.
- The page polls the board every three seconds. A read that fails keeps the
  board it already had and shows a warning above both panes, so a hub that
  blinks does not blank the page or lose the reader's place; the error page is
  only for a panel that never read anything, and the next good read clears the
  warning on its own.
- **One queue answers "what needs me".** The overview keeps only the rows that
  need a decision: sign-off gates, questions addressed to you and overdue
  cards, longest-waiting first. Status updates and answers belong to the inbox
  instead, and the queue is a plain list that shows ten rows and offers a
  control that opens the rest in place. One card is one row: a late card that is
  also waiting for sign-off carries both facts in a single row, and a question
  appears once — the ask the person answers, never also the notice that
  announced it. A seat only sees the gates it can act on: a tester is shown the
  verification gate, not the acceptance one.
- **Overview** is the dashboard, and it answers three questions in that order.
  *How far along*: four tiles — teams with their people, tasks, work sitting at
  either gate, accepted share. *What needs me*: the final gate, the gate the
  tester passes, questions addressed here and overdue cards — each row a door
  that opens that task in the queue, ten at a time. *What moved last*: the
  newest tasks. With *All teams* it adds one card
  per project (percent, goal, accepted share, who is online, whether a gate is
  waiting); with a project selected it adds a crew strip, and a member seat gets
  *My tasks* pinned above everything else.
- **Tasks** is the queue: one row per task in scope, grouped under a header per
  project and group (the header carries the group's completion and what it is
  waiting for), filtered locally by text,
  state, lane and owner, with three orders. A row opens in place into its
  `TaskCard`, so the verbs, their order and their guards are defined in one
  place: assign, complete, pass verification, accept, send back, release, and the
  task's message thread. Submitting is not acceptance: the owner cannot verify
  its own work, and the tester cannot close it either. The section head carries *Add task* and
  *Dispatch now* — the verbs the old board toolbar held — and the discussion
  thread reads as a conversation: one block per reply with a byline, a time and
  a thin divider, not a wall of text.
- **Timeline** is the same tasks as a Gantt: one row per task, the bar spanning
  its own `createdAt` → `acceptedAt` — or → now while it is still open, so a bar
  that stops short of the now marker is work nobody has touched. Bars are
  coloured by state, ticks land on round clock times (seconds for a burst, hours
  for a day, dates from local midnight once the span passes a day and a half) at
  one step width for the whole axis, so a date is never printed twice, and owner,
  duration and dependencies are in the row's tooltip. A task with no timestamp is
  left out rather than drawn at a guessed position.
- **People** is one section per project: member cards (role, staffed or joined,
  local or remote, a live status dot, Agent status, inbox depth, short Session
  id, heartbeat age, the task it holds) with message, ask and remove; the
  invitation buttons; the invitations still waiting to be redeemed; and, for a
  member seat, the one action it always keeps — leave the team.
- **Inbox** holds the decisions addressed to this profile (with an answer box)
  and the reports members send to the owner, attributed and stripped of the
  envelope and of the Agent-only instruction lines.

Every tab carries the count of what its own view will draw, scoped like the
view, so a project page never advertises work that lives in another project.

Every button is one call to `teamDesk/act` with an intent — `createTeam`,
`deleteTeam`, `invite`, `staff`, `taskCreate`, `taskUpdate`, `send`, `ask`,
`answer`, `dispatch`, `dismiss`, `join`, `leave`, `refresh` — served by `boardAct()` in
`index.js`. The panel owns no rules and no state: it cannot invent a transition
the tools forbid, and a member's own DSH forwards only the member-safe subset
(`taskUpdate`, `send`, `ask`, `answer`, `leave`) to its hub.

The surface follows the native automation-task language: alias theme tokens
with a light fallback, a compact list of rows, and one blue accent used
sparingly. State is carried by a chip or a bar rather than a background wash.
The list and its detail are two panes of one workspace, separated by a gap so
neither eats the other's edge; below 900px the list gives way to the detail so a
narrow panel still reads as one focused page.

```js
// client.js registers one page against the shell's keyed `main` slot…
ctx.slots.register({ name: 'main', key: 'team-desk' }, WorkbenchPage)
// …and one sidebar entry for that key.
```

To look at it without installing the plugin, `node test/preview.mjs` writes
`/tmp/td-{follow,overview,project,project-scoped,tasks,timeline,people,inbox,chat-actions}.html`
from the real bundle and a two-project fixture; open them in a browser. `follow`
is the list-only page, and `project-scoped` shows a selected project with its
detail pane. This is a design aid, not part of `npm test`.

```js
// index.js builds the snapshot and applies the intents from the store it owns…
setBoardSource(() => (memberClient === null ? boardSnapshot() : remoteSnapshot()))
setBoardAct((request) => boardAct(request))
// …service.js serves both, client.js renders and sends them.
```

### Watch a requirement go through two processes

```sh
npm run demo
```

It starts a real hub on `127.0.0.1:28796`, then a second process that is a
`mode: member` DSH. The host creates a team, invites a dev, and orders a signup
form. The member process receives the order as a `[team-desk:v1]` envelope,
parses the kind itself, claims the task, writes `src/signup.js`, reports to the
owner, and completes it. The host rejects the result with a note, re-dispatches,
and the member fixes the file and completes again. The run ends with
`EVIDENCE` — the task id, both revisions, the written file, and the board's
percent — and the same numbers the panel would show.

The page polls `teamDesk/board` every three seconds; a mutation triggers an
immediate re-read, so a click shows its effect without waiting for the tick.

On a `mode: member` DSH the same page shows the host's snapshot as the Host
answers it (narrower: no inbox depth or Agent status, which only the host knows)
with no *All teams* row — a member belongs to one team, so the list holds just
its projects and its loose work, and the detail opens on that team. The views
stay, *Overview* pins **My tasks** on top, *People* drops the invite and remove controls, and the
member's own verbs remain: take an offered brief, counter it, decline it, claim,
complete, verify (the tester), accept (Lead), release, send back, message a teammate
about a task, ask a question, answer one, and **leave the team**.

## The team is a tree of presets

The bundle also declares ten agent presets. A member's main agent holds the
board tools and delegates the part of its job that has its own method:

```
team-lead    ── intake     (team-intake)     requirement doc → goal, constraints
             └─ decompose  (team-decompose)  goal → lanes, deps, acceptance
team-pm      ── clarify    (team-clarify)    requirement interview
             └─ plan_work  (team-plan)       goal → task graph
team-dev     ── frontend   (team-frontend)   interface work
             └─ unit_test  (team-unit-test)  tests the acceptance names
team-tester  ── probe      (team-unit-test)  reproduce a failure, write the check
```

A lane's preset id is configurable (`config.presets`), and the mapping is frozen
into the team when it is created: a task records the preset it was made for, so
remapping a lane later cannot re-route a running team's tester.

Children are narrow on purpose: `team-clarify` and `team-plan` read but cannot
write, and no child sees the board. `desk_staff { role, memberName }` starts a
member in-process with `agentPresets.mount()` before its first turn, which is
how a team grows while nobody is typing. A Session the user opens itself joins
with `desk_join` instead; tell it to start under the role preset, because a
preset cannot be chosen after the first turn.

A Session the team starts is named after its work, through
`sessionTitle.rename()`: `<task title> · <role>` once a card is handed to it
(`Dev`, `Tester`, `PM`, `Lead`), and `<team name> · <role>` before the first
card. Every dispatch renames it to the card it now holds, so the sidebar reads
as the work in flight instead of a row of auto-titles. A Session a person joined
keeps the name its owner gave it, and a remote member has no Session here.

## How a member is woken

A member is a Session, not a process the plugin owns. Each queued message is
delivered with `agent.followup()` through the live Agent registry. When the member
Session is closed, the message stays in a durable outbox and is delivered by the
next `desk_tick` after that Session is live again.

`config.intervalMs` above 1000 runs the dispatch pass on a timer instead of only
when called. It is `0` by default so that installing the plugin cannot start turns
in other Sessions on its own; the shipped profile patch sets `20000` so a team
keeps moving. A pass only wakes a member whose assigned task is ready and who is
live and idle, and re-sends the same work order no more than once a minute.

A task that a member claimed and then lost — its turn was aborted, or the process
took its Agent away — is issued again once the claim has been idle for
`config.claimRetryMs` (5 minutes by default). The owner is the only one who can be
idle while still holding a claim, so a working member is never interrupted; the
re-issue says `You still hold task …` so the member knows to continue rather than
start over.

## Surviving a restart

Every pass first repairs the roster: a member the team started whose Agent is
gone is resumed from its persisted Session with the role preset re-mounted, and
if it still owes work it is told the process restarted. That is what makes an
unattended team self-healing — close the app, come back, and the pass picks the
work up again within one interval.

Repair runs on a cooldown (`60s` per member) instead of once at boot, because at
reload time the previous composition may still hold the old Agents: a single
boot-time pass would skip them and the team would sit idle. A member who joined
by hand is never resumed — that Session belongs to the person who owns it.

A staffed member runs with `memberApproval: never` by default. Nobody is watching
its Session, so the interactive `ask` default would hold the turn open until a
person answers; `never` fails that one request closed and lets the member adapt
in its transcript.

## A whole project, not one task

The board is built for a software-sized effort rather than a single ticket:

1. **The Lead holds the requirement.** A Session creates the team with
   `desk_create` and takes the Lead seat; the person at the panel can do the same
   from the page. Handed a document — a spec, a ticket, a paragraph — the Lead
   reads it (its `intake` subagent), restates the goal with constraints and
   out-of-scope items, then decomposes it (its `decompose` subagent) into tasks
   with a lane, a write scope, an acceptance command, and dependencies.
2. **Lanes route the work, not names.** `desk_task_create { lane: "dev" }` is
   enough: the board picks the member composed with `team-dev`, and keeps doing
   so when a second developer joins. A task also records its preset, so two
   members with the same lane split the load instead of racing for one task.
3. **Each member is another account.** `desk_invite` returns a code; the other
   DSH joins from its own panel or with `mode: member`. Each seat mounts its own
   preset and subagents. Work arrives as a message; claiming it records who took
   it. Set `memberApproval: ask` on a member's DSH to put its human in the loop.
4. **The author submits; the tester verifies.** `complete` moves the task to
   `review` with the owner's evidence and wakes the tester seat, the Lead, and
   the board. The tester re-runs the acceptance command in its own run and files
   `verify` with that command — or `reopen` with the exact failure. The author cannot verify its own
   work.
5. **The Lead accepts or reopens.** Only a manager (Lead, PM, board owner) can
   `accept`, and only from `verified` when a tester seat exists. `reopen` at this
   gate returns the task to its owner still claimed, because the work exists and
   only the last mile does not. Progress counts only accepted work, so the
   percentage cannot be inflated by self-reported completion.
6. **Everyone can talk about the task.** `desk_send { taskId }` puts the message
   on the card's thread as well as in the recipient's inbox; the panel has a
   Discuss box on every card.

A whole application is just more tasks with more edges: phases become
dependencies, parallel work becomes independent roots, and the same six states
and two-gate chain apply. There is no scheduling layer above the project: a team
holds projects, a project holds groups and tasks, and its goal is the brief. The
documents that belong to a project are kept by the board too — see
**Project documents** below.

A team without a tester seat is legal: the chain collapses to one gate, and the
Lead accepts straight from `review`. Dismissing the tester mid-flight has the
same effect, which is the escape hatch when a tester account disappears.

## Human confirmation gate (`needConfirm`)

A brief can be held for a person before the assigned agent may start. Create it
with `needConfirm: true` (`desk_task_create`, `desk_plan`, `desk_dispatch`). At
dispatch the board files an `intake-confirm` decision addressed to the person at
the panel — **not** to the member's agent — and the work order tells the member
not to claim yet. The card shows `Awaiting human confirmation`; the claim is
refused until the Inbox answer arrives.

The Inbox card carries the brief and offers *Approve claim* / *Reject & return*
(or a typed answer beginning with approve/yes/reject). Approval queues a notice
that unlocks the claim; rejection returns the card to `open` unassigned. Both
outcomes are kept on the card with the answerer and timestamp. `counter` and
`decline` stay legal while the gate is pending, so a member can still send a bad
brief back; either one withdraws the stale gate so the amended brief is asked
again on the next dispatch.

This is a board rule, independent of the session approval policy and
`memberApproval`: those gate tool calls that go through `approval/request`,
which `desk_task_update` does not. An unanswered gate expires after
`confirmTimeoutMs` (default 24h): the decision is closed, the card returns to
`open` with a notice, and a 60-second dispatch cooldown prevents an immediate
re-ask in the same pass.

## Teams across accounts

A team is not tied to one DSH. The installation that owns the board runs
`mode: hub`; every other member runs against it in their own account, on their
own machine. Joining is done from the page, so a member account needs the plugin
and nothing else — no profile edit, no restart, no code to paste into a config
file:

1. On the host: open **Workspace**, create a team, press **Invite**, and hand the
   copy-paste block to the other person.
2. On the member's DSH: install `dsh-team-desk`, open **Workspace**, choose
   **Join a team**, paste the hub URL and the code with a name and role.
3. The member's DSH redeems the code, stores its token in
   `<root>/member.json`, and starts long-polling. From then on the same panel is
   its view of the shared board.

A code seats the person it names: the name and lane come from the invitation, so
joining under a different name or for a different role is refused, and a code
older than seven days is refused on every path — the panel join and the local
`desk_join` ask the same rule.

```yaml
# the team host
config:
  mode: hub
  port: 8791
  listen: 127.0.0.1     # this machine only; use 0.0.0.0 (or a TLS tunnel) for other machines
```

The `desktop` profile on this machine is already set up that way, bound to
loopback, so a second DSH account on the same machine can join without any port
being reachable from the network. Flip `listen` to `0.0.0.0` only when a member
lives on another machine, and prefer a tunnel or a reverse proxy with TLS over a
raw port — the invitation code and the member token travel in plain text over
HTTP.

A member that should join headless (a server, a test rig) can still be configured
in advance instead of using the panel:

```yaml
# each member's own DSH
config:
  mode: member
  hubUrl: http://127.0.0.1:8791
  invite: 4F2A9C        # from desk_invite; only needed on the first run
  memberName: Dana
  memberRole: dev
  workdir: ~/work/demo         # where the member's Session runs
```

The member needs the bundle itself, once. Copy this folder (or a tarball from
`npm pack`) to that machine, then either install it from the plugin settings or
add it by hand to the member profile:

```json
{ "dependencies": { "dsh-team-desk": "file:/path/to/team-desk" } }
```

and `dsh-team-desk` in that profile's `dsh.profile.bundles` list.

What happens on the member's DSH: it redeems the code once, stores the token and
its cursor in `<root>/member.json`, then long-polls its inbox. A work order
arrives as a message; the member starts (or resumes) a Session with its role
preset in `workdir` and delivers the order into it, so the agent runs the same
`desk_*` tools as everyone else. Heartbeats every 20 s carry whether it is
mid-turn, which is what the hub's dispatch uses instead of a local Agent lookup.
Leaving from the panel tells the hub to free the seat, unclaims whatever it held,
and forgets the local token.

What stays on the hub: teams, tasks, invitations, decisions, and every rule.
Member and hub call the same board functions, so a remote member cannot be
governed differently from a local one.

## Project documents

A brief that lives in someone's chat scroll does not stay aligned across
accounts. The board therefore keeps the project's Markdown itself, on the host,
under `<root>/docs/<projectId>/`, with an index row per file in `state.json` —
path, revision, sha256, byte count, who wrote it, when. The body never enters the
board snapshot, so no `board` call ships prose to every member.

```
desk_doc_put { projectId, path, body, expectedRevision?, publish? }  lead, pm
desk_doc_get { projectId, path, revision? }                          any seat
desk_doc_list { projectId }                                          any seat
desk_doc_history { projectId, path }                                 any seat
desk_doc_restore { projectId, path, revision, expectedRevision? }     lead, pm
desk_doc_publish { projectId, path, expectedRevision? }               lead, pm
desk_doc_delete { projectId, path, expectedRevision? }               lead, pm
```

A write keeps the version it replaced — up to five, next to the live file.
`desk_doc_history` answers "what did it say before", a `revision` on
`desk_doc_get` reads those bytes back, and `desk_doc_restore` brings one back as
a new revision (the counter never rewinds, so a stale `expectedRevision` still
fails). A user write lands as a **draft** unless it says `publish: true`:
drafts are marked in the panel, can be approved with `desk_doc_publish`, and are
kept out of the work-order digest so no seat builds against a version nobody
approved yet. A task's artifact is evidence and is published by being archived.

A path is one flat lowercase `.md` name (`brief.md`, `api-shape.md`), at most
63 characters; documents are capped at 64KB and 20 per project. `put` is
compare-and-swap: a wrong `expectedRevision` is a `409` and leaves the stored
file and index untouched, so two PMs cannot silently overwrite each other. The
sha256 is computed from the bytes on disk, not from the JS string.

Nobody has to ask for the update. A work order carries a digest of the project's
documents (`brief.md r3 (sha 1a2b3c4d)`, three lines then `+N more`), issued once
per version per card; a write sends one version-only `Docs:` notice to the
assignees of that project's cards. Over the hub the same calls are `PUT`, `GET`,
`DELETE /team-desk/doc` and `GET /team-desk/docs`, on their own rate-limit
bucket. The panel shows the index read-only whenever a project is open: path,
revision, sha prefix, size, and who wrote it last.

See `docs/DOCSHARE.md` for the contract and `docs/DETAIL.md` for how the pieces
fit; there is no revision history behind the current file, so treat the project
directory as the only copy.

## What a message carries

Every message that leaves the board is one envelope: a single machine-readable
header line and then the text an Agent reads.

```
[team-desk:v1]{"team":"team-1f2a","kind":"work_order","task":"task-9c31","revision":2,"from":"board"}
Task task-9c31 is ready: Implement the login form
Detail: …
Acceptance: …
Claim it with desk_task_update { … }, do the work, then complete it …
```

`kind` is `work_order`, `question`, `answer`, `notice`, or `message`. The member
runtime parses the header itself (`parseEnvelope`) instead of asking a model to
classify prose: it knows whether it was handed work or asked a question, it
drops a redelivered message id, and it prefixes the Agent's turn with one line
saying what arrived. The same parse runs on the host when a message is addressed
to the owner, so the panel's feed shows who said what without the header and
without the Agent-only instructions.

A member needs no second machine to be tested: `test/member-live.mjs` runs the
member half of the plugin in a plain Node process against a hub that is already
running, redeems a real invitation, waits for a work order and closes it.

```sh
node test/member-live.mjs --hub http://127.0.0.1:8791 --root /tmp/member \
  --invite <code> --name Dana --role dev --work
```

Delivery is cursor-based and durable: an order is parked in the member's inbox
until its own cursor passes it, so a member who is offline for hours still gets
the work exactly once — and a parked order is revalidated when it is served, so
a card that moved on while the seat was away arrives as a stale notice rather
than as work. Each member gets a single-use invitation and a random token,
stored only as a SHA-256 hash; a stale revision from another machine is
rejected like any other CAS conflict.

## Configuration

```yaml
- insert:
    - id: team-desk
      name: dsh-team-desk
      config:
        root: ~/.dsh/team-desk   # optional; this is the default
        mode: local              # local | hub | member
        intervalMs: 0            # 0 = manual dispatch only
        claimRetryMs: 300000     # re-issue a claim whose owner sits idle this long
        confirmTimeoutMs: 86400000 # expire an unanswered intake gate (24h)
        memberApproval: never     # never | ask | null (inherit the profile)
        port: 8791               # hub only: TCP port to listen on
        listen: 0.0.0.0          # hub only: interface to bind
        trustProxy: false        # hub only: take the client IP from X-Forwarded-For (one TLS proxy)
        hubUrl: ''               # member only: base URL of the team host
        invite: ''               # member only: invitation code, first run only
        memberName: ''           # member only: name inside the team
        memberRole: dev          # member only: lead | pm | dev | tester
        workdir: ''              # member only: cwd for the member's Session
        presets:                 # optional lane → preset override
          lead: team-lead
          pm: team-pm
          dev: team-dev
          tester: team-tester    # "" starts that lane uncomposed
```

## Public deployment

The hub binds `0.0.0.0:8791` by default and authenticates members by token, so
exposing it publicly is a deployment decision, not a code default. Four rules:

- **Terminate TLS at a reverse proxy.** The hub speaks plain HTTP. The proxy
  holds the certificate and forwards only `/team-desk/` to `127.0.0.1:8791`;
  expose no other path.
- **Treat the token as a bearer secret.** Never put it in a query string, an
  access log or a screenshot. A member enters `hubUrl` and the invite code in
  the panel; the token comes back from `join` and is stored locally.
- **Set `trustProxy: true` only behind exactly one proxy.** Then the client IP
  is the left-most `X-Forwarded-For` hop and rate limits count the real client;
  when it is off the header is ignored and the socket address is used. With
  more than one proxy hop, read one more segment — never treat a forgeable
  header as a fact.
- **Rate limits and quotas are per process.** Each bucket (`join`, `doc`) allows
  20 requests per IP per 60 seconds and returns 429 beyond that. A restart
  clears the counters; instances do not share them.

```yaml
        trustProxy: true   # hub only: behind exactly one TLS proxy
```

## State

`<root>/state.json` holds teams, invitations, tasks, decision requests, and the
outbox. It is written atomically after every mutation and is safe to read while the
plugin is loaded.

## Limitations

- **A local member only exists while its Agent does.** A Session that joined by
  hand is reachable only while its Agent runs in this process; staffed members are
  resumed after a restart. Network members are the durable case — their inbox
  outlives both processes.
- **The hub is plaintext HTTP.** Tokens are bearer credentials over the wire, so
  use it on a trusted network or behind a TLS proxy, and do not expose port 8791
  to the internet as is.
- **One hub per team.** A member talks to the hub that issued its token; there is
  no federation, mirroring, or failover between hosts.
- **One team per Session.** A Session joins one team; a second join is rejected.
- **No filesystem isolation.** Members share one working directory; `scope` is
  recorded advice, not a lock. Staffed members inherit the lead's directory; a
  network member uses its own `workdir`.
- **No automatic ownership release.** A member that is dismissed or leaves
  releases its tasks; one that merely goes offline keeps them.
- **Dispatch needs an idle member.** A local Session is skipped while it runs a
  turn; a network member is skipped while its heartbeat says it is busy — and
  only while that heartbeat is fresh, so a member that crashed mid-turn stops
  blocking its own lane after a minute instead of forever.
- **A staffed member is resumed, not re-created.** Its transcript is the durable
  Session, so a restart continues the same conversation instead of starting over.
- **Roles differ by preset and brief; writes differ by seat.** Every Session can
  read a board, and any Session can call the read-only `desk_*` tools. Creating
  projects, planning, filing cards and reviving seats need a manager seat in that
  team — naming a team id is not authority, and the board panel acts as the
  console owner.

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — modules, process boundaries,
  transports, the state model and the data flow, with `file:line` references.
- [`docs/DETAIL.md`](docs/DETAIL.md) — the role model, wake-up semantics, the
  acceptance chain and the rules behind each gate.
- [`docs/DOCSHARE.md`](docs/DOCSHARE.md) — the normative contract for project
  documents.
- [`docs/MANUAL.html`](docs/MANUAL.html) — the operator manual: installation,
  first run, a tour of the workspace, roles, the state machine, documents,
  cross-machine teams, the configuration reference and troubleshooting.

## Versioning

The plugin follows [Semantic Versioning](https://semver.org/). `1.0.0` is the
first public release; every release is listed in [CHANGELOG.md](CHANGELOG.md).
The version in `package.json` is the single source of truth and is asserted by
the test suite.

## Contributing

Issues and pull requests are welcome. Read
[CONTRIBUTING.md](CONTRIBUTING.md) first: it covers the development loop, the
rules a change must respect, and what to run before opening a PR. This project
follows the [Contributor Covenant](CODE_OF_CONDUCT.md). For a vulnerability,
use [SECURITY.md](SECURITY.md) instead of a public issue.

## License

[MIT](LICENSE) © dsh-team-desk contributors.
