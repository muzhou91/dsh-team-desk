# team-desk technical architecture

This document answers "how is this plugin put together": module responsibilities, process boundaries, transport protocol, state model, data flow, and extension points. It describes the current state of the code (1.0.0), not a usage tutorial.

Division of labor with the other documents:

| Document | Question it answers |
|---|---|
| `README.md` | What this is, how to use it, what configuration options exist |
| `docs/DETAIL.md` | Behavioral semantics: role model, wake-up semantics, acceptance chain |
| `docs/DOCSHARE.md` | Implementation spec and acceptance clauses for project document sharing |
| `docs/MANUAL.html` | operator manual (HTML) |
| **This document** | The structure of modules / processes / protocol / state / data flow, and why it is split this way |

All references use the `file:line` form and can be checked directly against the source.

---

## 1. One-sentence summary

team-desk is a set of **Cordis plugins + one HTTP hub + one browser panel**: it organizes several independent DSH Sessions into a team, uses a persistent board (rather than a parent Agent) as shared memory, uses a scheduled dispatch loop instead of the user typing to start work, and uses two acceptance gates to guarantee delivery.

The whole package has **zero third-party runtime dependencies** (`package.json` has no `dependencies`); transport uses only `node:http` / `node:crypto` / the global `fetch` (`remote.js:9-10`, `remote.js:287`). There is no orchestration framework such as superagent — orchestration is implemented by the board rules themselves.

---

## 2. Module map

```
team-desk/
├── index.js          Host plugin: state, tools, dispatch, messages, documents, member management (5480 lines)
├── remote.js         HTTP hub + member-side client (no business rules; only tokens / moving JSON / parking messages durably)
├── bridge.js         the two "wires" between Host and RPC (snapshot source + action handlers)
├── service.js        TypertRemoteService subclass: the RPC surface the browser reads and writes
├── client.js         browser-side React panel (main pane + sidebar entry)
├── cordis.patch.yml  plugin lines injected into the host: 1 Host line + 1 service + 10 presets
├── locale/*.json     panel copy (English)
└── docs/             this document, DETAIL, DOCSHARE
```

Responsibility boundaries:

- **`index.js` owns all the rules**. The code comments state it explicitly: the hub does not decide what a team can do; it only "authenticates members, moves JSON, and parks messages durably" (`remote.js:5-7`). Remote members are therefore governed by the same code as local members.
- **`remote.js` is the network half**: `createHub()` (`:92`) starts the service, `createMemberClient()` (`:280`) issues requests.
- **`service.js` is only a wire**: all three methods `board()` / `act()` / `messageAction()` delegate to the handlers installed in `bridge.js` (`service.js:52-56`, `66-71`, `81-86`) and contain no rules of their own.
- **`bridge.js` is assembled through module-level variables**: the three setters `source` / `act` / `messageActionHandler` each return a disposer (`bridge.js:25-80`). It is a separate module because the service must extend a protocol class that lives inside the host app, and unit tests running outside the app cannot resolve it — the board itself has no such dependency.

### 2.1 Why the service does not import the protocol class by package name

`protocolSpecifier()` at `service.js:23-33` first looks for `process.resourcesPath/app.asar/dsh/node_modules/@deepseek-ai/dsh-typert-protocol/lib/index.js` (then falls back to the `app/` path), and imports it via `pathToFileURL().href` when found; only if that fails does it fall back to the bare package name. The goal is to **use the same file URL as the Host** and thereby keep the Service identity consistent; this matches the local-plugin mechanism of not importing the root directly through the `@deepseek-ai` package name.

---

## 3. Deployment shapes: three modes

`apply(ctx, config)` is at `index.js:3064`. `mode` takes `local | hub | member` and defaults to `local` (`:3135`, defined at `:3131-3134`).

```
local (default)              hub                         member
┌───────────────┐        ┌────────────────┐          ┌──────────────┐
│ this process  │        │ this process   │          │ this process │
│ board + all   │        │ board + hub :8791│  HTTP  │member Session│
│ member Session│        │ + local members│◄────────►│ memberClient │
└───────────────┘        └────────────────┘ long-poll└──────────────┘
  memberClient=null        memberClient=null          memberClient≠null
  tools write local store  tools write local store    tools via HTTP proxy
```

**What they share**: all three modes run the same `index.js` rules; they differ only in whether a `desk_*` tool writes to the local `Store` or calls `memberClient` when it lands (`index.js:4224`, `:4244`, `:4449`, and many other `if (memberClient !== null) return …` sites).

- **local**: `memberClient` is always `null` (`:3151`), and every tool operates on `store` directly.
- **hub**: the `mode === 'hub'` branch constructs `handlers` inline at `:4940` (`:4945-4990`), calls `createHub(...)` (`:4941`), and an effect calls `hub.start()` (`:4992-4997`). There is no function named `startHub`.
- **member**: on startup it runs `void startMember(loadMemberFile(), { hubUrl })` (`:5475-5479`); the panel's `join` action also goes through `startMember` (`:5445-5454`). Member identity is stored in `<root>/member.json` (`:3400`), with the fields `{ token, memberId, teamId, teamName, role, preset, hubUrl, cursor, sessionId, seen }` (`:5169-5180`).

### 3.1 Member-side runtime

`startMember()` (`:5153-5204`) does four things: creates the `createMemberClient`, joins with an invite code (when there is no token), assigns `memberClient` to a module variable, and starts a 20-second heartbeat (`:5192-5195`) and `runMemberLoop()` (`:5196`).

`runMemberLoop()` (`:5125-5145`) long-polls with `client.poll(cursor, 25)`, backing off from 1000 to 30000 ms; `deliver()` (`:5106-5122`) de-duplicates by `message.meta.id` against `identity.seen`, then resumes/creates the Session via `ensureMemberSession()` (`:5046-5080`) and injects the message as `agent.followup({ role:'user', source:{ kind:'team-desk' } })` (`:5111-5116`).

**Key constraint**: when the team starts a member Session itself, nobody is watching, so `memberApproval` defaults to `never` (`:3103-3107`) and `memberSandbox` defaults to `null` (`:3124-3125`). `TOOL_RULE` (`:86-87`) is written into the role brief and explicitly forbids members from calling any tool with the `workbuddy:` prefix — such tools always raise an approval prompt, nobody answers it, and the whole turn is cancelled. This approval policy and the `needConfirm` gate in section 5.4 below are two independent things.

---

## 4. State model and persistence

### 4.1 Top-level structure

`emptyState()` (`:160-162`) returns a fixed shape:

```
{ version: 1, teams: {}, asks: {}, outbox: [], inbox: {}, notices: [], events: [], seq: 0 }
```

| Key | Contents |
|---|---|
| `version` | schema marker; must be `1` (validated by `Store.load()`, `:190`) |
| `teams` | team records indexed by team id; each contains `members` / `tasks` / `projects` / `invites` / `templates` |
| `asks` | requests awaiting a human decision (both `desk_ask` and `needConfirm` land here) |
| `outbox` | messages awaiting delivery by `flush()` |
| `inbox` | durable mailbox for remote members, indexed by member session id |
| `notices` | panel message stream, capped at 100 entries (`:1309-1317`) |
| `events` | team event log |
| `seq` | monotonic cursor for the inbox |

The task state machine has six fixed states: `open → proposed → claimed → review → verified → done` (`:169`).

### 4.2 Store and persistence

`class Store` (`:172-231`): the file is `<root>/state.json`, and the default root is `~/.dsh/team-desk` (`:3066-3068`).

- `load()` (`:180-223`): a missing file returns `emptyState()`; reading older state backfills fields (`projects ??= {}`, `projectId ??= null` on every task, etc., `:193-206`); if the JSON/schema is corrupt it writes a backup to `<file>.corrupt-<timestamp>` and then returns an empty state (`:216-218`) — **a corrupt board is never silently overwritten by the next save**.
- `save()` (`:225-230`): writes `<file>.<pid>.tmp` and then publishes it atomically with `renameSync`.

**Body and index are separate**: the state stores only document metadata; the body lives separately under `<root>/docs/<projectId>/<path>` (`docDir()` `:639`, `writeDoc()` `:819-837`). This is why a 60KB document adds less than 2KB to a snapshot. Document paths are validated by `DOC_PATH = /^[a-z][a-z0-9._-]{0,59}\.md$/`, `DOC_MAX_BYTES = 65536`, `DOC_QUOTA = 20` (`:595-597`); `writeDoc()` also uses `realpathSync` to reject symlinked directories that escape the docs root (`:825-828`).

---

## 5. Control plane: tools, permissions, and the panel

### 5.1 The 27 Host tools

The tool array is at `index.js:3516` and is registered by `for (const tool of tools) ctx.tools.register(tool)` (`:4513`). Grouped by responsibility into five groups:

| Group | Tools (line numbers) |
|---|---|
| Team/seats | `desk_create` :3518, `desk_invite` :3558, `desk_join` :3597, `desk_staff` :3655, `desk_dismiss` :3683, `desk_seat_revive` :3721 |
| Read the board | `desk_roster` :3779, `desk_task_list` :4063, `desk_workbench` :4092 |
| Planning/dispatch | `desk_project_create` :3821, `desk_group_create` :3844, `desk_plan` :3880, `desk_task_create` :4024, `desk_dispatch` :4110, `desk_template_save` :4319 |
| Task state machine | `desk_task_update` :4192 (action enum at `:4199`), `desk_tick` :4491 |
| Documents/messages | `desk_doc_put` :4229, `desk_doc_get` :4254, `desk_doc_list` :4275, `desk_doc_delete` :4295, `desk_doc_history` :4365, `desk_doc_restore` :4386, `desk_doc_publish` :4411, `desk_send` :4435, `desk_ask` :4454, `desk_answer` :4473 |

Administrative tools (create / invite / project / group / plan / task_create / dispatch / template / tick, etc.) throw immediately in member mode — the mode check is uniformly `if (memberClient !== null) throw new Error('... this runs on the team host; ...')` (e.g. `:3533`, `:3835`, `:4502`). On the member side only whitelisted operations such as reading and writing task state, documents, and messages are available.

### 5.2 A lane is not a label; it is a preset route

`ROLES = ['lead','pm','dev','tester']` (`:31`), and `ROLE_PRESET` maps them to `team-lead` / `team-pm` / `team-dev` / `team-tester` (`:61-66`). `presetFor()` (`:254`) reads the mapping frozen at team creation, so a profile can remap a lane to its own preset and can put two people in the same lane, and routing still hands tasks to a seat that can do the work (`DETAIL.md:29-33`). At dispatch time `ownerForLane()` (`:290`) picks the owner from `task.lane` (`index.js:1483-1486`).

A sub-project kind can also determine the lane: five `GROUP_KINDS` (`:42`), with `KIND_LANE` mapping clarify→pm, frontend/backend→dev, test→tester, other→null (`:51`).

### 5.3 Browser panel

`client.js` is a client bundle loaded through `window.__ModuleLoader__.load()` (`:21`), and React is resolved via `require('react')` (`:28`). It is a **global panel** (the `main` key `team-desk`), not a Session view: it is opened from `sidebar.panellist` (`client.js:4825-4840`), so a person can run a whole project loop to completion without opening the chat at all.

The panel has only two RPC endpoints, carried over the `/api` carrier of the ordinary Connection (`client.js:10-14`):

- `teamDesk/board` → one snapshot, polled every 3 seconds;
- `teamDesk/act` → one mutation, with positional parameters.

The panel only sends intents `{ op, ... }`, and all rules stay in the Host; on the member side, DSH forwards only the "member-safe" subset to its hub (`client.js:13-14`, `index.js:5233-5262`). There are five fixed views: overview / tasks / timeline / people / inbox (`client.js:46-52`).

### 5.4 Assembly chain of the RPC surface

```
client.js (browser)
   │  teamDesk/board | teamDesk/act | messageAction
   ▼
service.js  TeamDeskService extends TypertRemoteService
   │  board() / act() / messageAction()  →  bridge.boardSource() / boardAct() / messageAction()
   ▼
bridge.js   module-level source / act / messageActionHandler
   ▲
   │  ctx.effect(() => setBoardSource(...)) and two more install sites
index.js    boardSnapshot() / boardAct() / runMessageAction() in apply()
```

The three effects are at `index.js:4591-4600`: in member mode the snapshot source goes through `remoteSnapshot()`, otherwise through the local `boardSnapshot()`. This assembly guarantees that reloading either half of the panel never reads a stale copy (`bridge.js:9-10`). `markRemote()` (`service.js:95-106`) stamps `Remote` onto the three methods using non-decorator syntax (`:108-110`).

---

## 6. Network layer

### 6.1 Hub routes

`createHub()` (`remote.js:92`) binds `0.0.0.0:8791` (the default, `index.js:3136-3137`). The prefix is `/team-desk` (`remote.js:12`), the body limit is 256KB (`:13`), and JSON responses carry `cache-control: no-store` (`:55-63`).

Route table (`remote.js:132-231`):

| route | method | notes |
|---|---|---|
| `health` | GET | no auth; returns `{ service:'team-desk', version:1 }` (`:138`) |
| `join` | POST | no token; separate rate-limit bucket (`:140-154`) |
| everything else | — | checks `Authorization: Bearer <token>` first; missing/invalid yields 401 (`:157-159`) |
| `board` | GET | `handlers.board(member)` (`:168`) |
| `doc` | GET/PUT/DELETE | `?history=1` lists versions, `&revision=N` reads one version; writes get their own rate-limit bucket (`:164-193`) |
| `docs` | GET | lists metadata (`:194-197`) |
| `poll` | GET | long poll with `wait` capped at 30 seconds; parks when there is no message and re-queries after being woken by `notify()` (`:198-212`) |
| `task`/`send`/`ask`/`answer`/`leave`/`heartbeat` | POST | forwarded to the handler of the same name (`:213-228`) |

### 6.2 Authentication and rate limiting

- Tokens are generated with `randomBytes(24).toString('base64url')` (`:35-37`) and **only the sha256 is stored** (`:39-41`); verification uses `timingSafeEqual` (`:43-53`).
- Rate limiting is keyed `bucket -> ip -> [timestamps]` (`:93-96`, `:106-119`), 20 requests per 60 seconds; join and doc each have their own bucket, so fetching documents cannot consume the join quota and polling cannot consume the write quota (`:162-165`).
- The IP comes from a single function, `clientIp()` (`:23-33`). The first segment of `X-Forwarded-For` is read only when `trustProxy: true`; `index.js:3141` disables it by default, because behind a reverse proxy the socket address is the proxy itself, and forging a header is worse than a coarse-grained bucket. `limitCounters(bucket)` (`:126-130`) is for tests only and **is never sent over HTTP**.

### 6.3 Hub handlers

`handlers` is constructed at `index.js:4945-4990` and maps HTTP routes onto pure board functions:

| handler | lines | lands in |
|---|---|---|
| `join` / `authenticate` / `board` / `poll` / `leave` | 4946-4949, 4989 | `hubJoin` :4789 / `hubAuth` :4772 / `hubBoard` :4848 / `hubPoll` :4884 / `hubLeave` :4918 |
| `docPut` / `docGet` / `docHistory` / `docList` / `docDelete` | 4950-4962 | same-named pure functions (call `deliverDocNotices()` after writing) |
| `task` / `send` / `ask` / `answer` | 4963-4982 | `taskAction` :1957 / `sendMessage` :2527 / `askMember` :2570 / `answerAsk` :2614 (all followed by `notifyInboxes()`) |
| `heartbeat` | 4983-4988 | updates `lastSeenAt` / `busy` and calls `store.save()` |

---

## 7. Data flow

### 7.1 From requirement to card

1. After claiming a requirement, the Lead first uses `desk_workbench` to see what is already on the board, then uses `desk_dispatch` to create cards in one call, ordering them with `key` + `dependsOn` (`ROLE_BRIEF.lead`, `:93-94`).
2. `dispatchTasks()` (`:1882`) writes the cards; `desk_plan` (`:3880`) does atomic planning on `structuredClone(team)` and commits once after validation passes (`:4011-4013`).
3. `createTaskIn()` (`:2882`) writes fields such as `lane` / `scope` / `acceptance` / `needConfirm` on every card.
4. The dispatch loop turns a card into a work order in the member's Session (see 7.2).

### 7.2 Dispatch loop

`teamPass(onlyTeamId)` (`:4693-4707`) = `repairStaffed()` (repair staffed seats) → `dispatch()` → `notifyInboxes()`. It is triggered in two ways: when `intervalMs > 0` it runs automatically via `setInterval` (`:4719-4728`, default `intervalMs: 0`, i.e. manual `desk_tick`), or `desk_tick` runs it manually (`:4491`).

`dispatch(ctx, store, onlyTeamId, claimRetryMs=300000, confirmTimeoutMs=86400000)` (`:1460-1527`) algorithm:

1. `sweepExpiredConfirmations()` (`:2747`) clears expired confirmation gates first;
2. iterate over the team's tasks, skipping counter proposals, cards not in `open|proposed|claimed`, and cards still inside the confirmation-gate cooldown (`:1470-1478`);
3. when there is no owner, pick one by `lane` via `ownerForLane()` (`:1483-1486`), then check `readyToDispatch()` (`:486`) and the dependencies;
4. liveness check: remote members are checked via heartbeat, local members must satisfy `ctx.agents.get() !== undefined` and `status === 'idle'` (`:1495-1498`); skip while the confirmation gate is still `pending` (`:1502`);
5. claim retry throttle: skip if less than 60 seconds have passed since the last `dispatchedAt` (`open`) or less than `claimRetryMs` (others) (`:1503-1504`);
6. for a `needConfirm` card, on the first dispatch call `createIntakeConfirm()` to create the ask and set `confirmState: 'pending'` (`:1513-1516`, see 7.4 for details);
7. generate `workOrder()` (`:1405`) and `retitleMember()` (`:1390`), then `store.save()` → `flush()` → `save()` again (`:1523-1525`).

A work order carries the document digest `docsDigest()` (`:670`) and a reminder about missing acceptance/scope (`:1442`). Message ids look like `offer-<taskId>-r<revision>` / `resume-…` (`:1452`) — the revision is included so that expired notifications can be recognized.

### 7.3 Message delivery and expiry

`queue()` (`:1119-1147`) puts a message into `outbox` and de-duplicates pending notices for the same task. The envelope format is built from `ENVELOPE = '[team-desk:v1]'` (`:1149`) and `envelope()` (`:1156-1169`):

```
[team-desk:v1] {"team":…,"kind":…,"to":…,"from":…,"task"?,"ask"?,"id"?,"revision"?}\n<body>
```

`flush(ctx, state)` (`:1259-1364`) is the single delivery exit; it splits three ways by recipient:

- **Expired messages**: `staleReason()` (`:1205-1224`) checks whether the task is still on the board, whether it is already `done`, and whether the revision changed. If a message is stale and the recipient is still alive (`staleHasLiveReader()` `:1237-1242`), it is dropped directly rather than disturbing them — this is the noise reduction for "expired queued notifications"; otherwise `staleText()` (`:1250-1253`) rewrites the header with `kind:'stale'` and delivers it.
- **CONSOLE** (`:1281-1320`): the panel has no Agent, so after stripping the instruction lines meant only for Agents the message is written to `state.notices` instead of being sent.
- **Remote members** (`:1323-1335`): increment `seq` and write to `state.inbox[to]` (capped at 500), from where hub `/poll` takes it.
- **Local members** (`:1336-1360`): inject directly into the Session with `agent.followup()`; on failure record `lastError` / `lastAttemptAt` and leave it in `outbox` for retry.

### 7.4 The human confirmation gate needConfirm

This is a **board rule** independent of the session approval policy. The key invariant: **an AI cannot approve its own confirmation question**.

- At dispatch time `createIntakeConfirm()` (`:2689`) creates the ask, with `toSession` hard-wired to `CONSOLE` and `to` set to the team owner; the brief's title/body/acceptance/scope all go into the question, and it is filed on the task thread.
- `answerAsk()` (`:2614`) rejects on the first check `ask.toSession !== identity` (`:2617`); the snapshot is filtered by recipient (`:3257-3258`), so the card is not visible in the member's inbox at all.
- Approval goes through the `intake-confirm` branch (`:2634-2651`): set `confirmState:'approved'` and record `confirmedBy` / `confirmAnswer`, then `queue()` a `notice` to `task.assignee` — the member **waits for the notification** instead of going to the panel to check.
- Claiming is hard-blocked (around `:2026`): `needConfirm === true && confirmState !== 'approved'` throws immediately and claim is forbidden.
- `sweepExpiredConfirmations()` (`:2747`) returns the card to `open`, clears the owner, and leaves a notice after the timeout (24 hours by default); counter/decline closes the old ask via `closeIntakeAsk()` (`:2727`) so that the card can be dispatched again.

### 7.5 The two acceptance gates

The action enum of the member-side `desk_task_update` is at `:4199`; the core chain is `claim → complete → verify → accept`:

- `complete` only moves the card into `review`; it **is not the same as done**, and the note must carry acceptance evidence.
- `verify` is performed by the tester, who reruns the acceptance command in their own run; the author cannot verify their own work.
- `accept` can only be done by the Lead/manager; only verified cards can be accepted.

If this team has no tester seat, the manager can verify on its behalf via the fallback at `index.js:2125`; this is the path we exercised in Team Nano.

### 7.6 Document archiving

When a task is `accept`ed, `archiveTaskDoc()` (`:882`) automatically writes a `<taskId>.md` into the project document area, with `source:'task'` and `status:'published'`. Note that what it archives is the **task card text** (title/acceptance criteria/note/verifyNote/acceptNote, `:894-913`), not an artifact file in the workspace — the board does not scan the filesystem, so a workspace `report.md` must be written explicitly with `desk_doc_put` (`source:'user'` and `status:'draft'` by default, unless `publish: true` is passed). See `DOCSHARE.md` for details.

---

## 8. Lifecycle and extension points

### 8.1 Startup and cleanup

`apply()` has no single `return` disposer; cleanup relies entirely on effect scopes:

- the three bridge setters each return a disposer (`bridge.js:27-30`, `:47-50`, `:69-72`);
- the `setInterval` disposer is `clearInterval` (`:4727`);
- the hub disposer is `hub.stop()` (`:4996`).

`ctx.inject(['sessionPersistence'], ...)` (`:4712-4716`) runs `repairStaffed(force)` and then one more dispatch when the host restores sessions, so that after a restart cards do not get stuck because the member Sessions have disappeared.

### 8.2 Configuration

All of these come from `apply(ctx, config)` (`:3065-3148`):

| Config | Default | Purpose |
|---|---|---|
| `root` | `~/.dsh/team-desk` | root directory for state and documents |
| `intervalMs` | `0` | automatic dispatch interval; 0 = manual tick |
| `claimRetryMs` | `300000` | how long a claimed card may sit idle before the work order is resent |
| `confirmTimeoutMs` | `86400000` | confirmation-gate timeout |
| `presets` | four built in | role → preset id remapping; `''` means "do not compose automatically" |
| `memberApproval` | `'never'` | session approval policy for self-started members |
| `memberSandbox` | `null` (inherit) | sandbox mode for self-started members; bridge environments need `danger-full-access` |
| `mode` / `port` / `listen` | `local` / `8791` / `0.0.0.0` | deployment shape and hub address |
| `trustProxy` | `false` | whether to trust `X-Forwarded-For` |
| `hubUrl` / `invite` / `memberName` / `memberRole` / `workdir` | — | parameters for joining in member mode |

`cordis.patch.yml` installs the plugin lines into the profile: 1 Host line (`config.intervalMs: 0`), 1 `team-desk-board` service line, and 10 preset lines (4 main roles + 6 subagents). The comment says a profile patch can raise `intervalMs` so the team advances without a user turn (`cordis.patch.yml:10-11`).

### 8.3 Subagent layer

Each main role's preset mounts subagents with `@deepseek-ai/dsh-tool-subagent` (`cordis.patch.yml`): lead→intake/decompose, pm→clarify/plan_work, dev→frontend/unit_test, tester→probe. All subagents have `maxDepth: 1`, and **none of them carries board tools** — they answer a single question and return, and cannot change the board. This matches the model in which "a member is an independent root Session, not a subagent tree" (`DETAIL.md:35-43`).

---

## 9. Design invariants (read before changing anything)

1. **Rules live only in `index.js`**. The hub, service, and client are all transport or view; adding business judgement to the hub would fork the behavior of remote and local members.
2. **Bodies never enter the state snapshot**. Document bodies are stored separately (`writeDoc()` `:791-864`), and snapshots carry only metadata; breaking this would make a 60KB document blow up every poll.
3. **Validate before writing, and use a temp file + rename**. A rejected write must not change bytes, mtime, or revision (`:805-814`, `:832-834`).
4. **Expired notifications must not mislead the Agent**. `staleReason()` / `staleHasLiveReader()` are the boundary between noise reduction and correctness; removing them would make members act on an old revision.
5. **The right to approve belongs to humans**. The recipient of a `needConfirm` ask is CONSOLE, and members cannot approve it themselves; the session approval policy and this gate do not substitute for each other.
6. **Authors do not verify their own work**. `verify` must be done by a separate run that is not the author's; when there is no tester seat the manager may verify on its behalf, but acceptance evidence is still required.
7. **Member Sessions run unattended**. `workbuddy:` tools are forbidden and approval defaults to `never`; in a bridge environment the sandbox must be set to `danger-full-access` so that tool calls are not rejected one by one.

---

## 10. Test entry points

`npm test` chains nine suites (`package.json:68`):

```
flow / remote / act / confirm / panel / project / workbench / p0 / docshare-dev
```

There are also `npm run test:live` (`test/member-live.mjs`) and `npm run demo` (`test/live-cycle.mjs`) for exercising the real member session path. For transport changes see `remote.test.mjs`; for board rules see `flow/act/confirm.project/workbench`; for the panel see `panel.test.mjs`.
