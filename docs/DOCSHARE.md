# Project document sharing (A+B) implementation spec

Scope A: the hub hosts project-level Markdown documents; bodies are written to disk, the index lives in state, every write produces a revision and a sha256, and members read and write through `desk_doc_*`.
Scope B: a work order carries only a one-line digest, a document update sends only a one-line notice, and snapshots and panels receive metadata only.
Explicitly out of scope C: do not export documents into the repository as `AGENTS.md`; do not do binary attachments; do not do cross-team sharing; do not implement the reverse proxy itself, only give deployment constraints.

## Storage layout

The body is a file, not a field in state — a large document must not bloat `state.json`, and every `save()` must not copy tens of thousands of characters.

- MUST the body path is `<stateRoot>/docs/<projectId>/<path>`; `stateRoot` is the store's `root` (default `~/.dsh/team-desk`), a sibling of `state.json` in that directory.
- MUST `<path>` allows only a single-level file name, matching `^[a-z][a-z0-9._-]{0,59}\.md$`: the first character is a lowercase letter, after which only lowercase letters, digits, dots, underscores and hyphens are allowed, and the total length including the suffix is ≤ 63 characters (1 + 59 + 3, i.e. the leading letter + the quantifier upper bound + `.md`; ASCII, bytes = characters); the suffix must be `.md`; `a/b.md`, `../x.md`, `/etc/passwd`, `x.txt`, `A.md` are all rejected (an uppercase leading letter is rejected too, to avoid two index entries pointing at one file on a case-insensitive filesystem). This character set adds one more lowercase constraint on top of the whitelist `[A-Za-z0-9._-]+\.md`, so `A.md`, `.md`, `-.md`, `a.mdx` are rejected while `a.md`, `brief.md`, `a_b.md`, `v1.2.md`, `a.b.c.md` pass.
- MUST before writing to disk, resolve the real path and verify that its parent directory is still `<stateRoot>/docs/<projectId>`; when rejecting, no directory or file may be created.
- MUST the body is written as-is in UTF-8, without line-ending normalization and without a BOM; both `bytes` and `sha256` are computed from the bytes on disk, not from the JS string length.
- MUST the upper bound for a single body is 65536 bytes (inclusive); exceeding it returns 413, and neither the disk nor the index changes.
- MUST at most 20 documents per project; the 21st returns 409 `doc quota exceeded: 20 per project`, and the content of the existing 20 documents is unaffected.
- MUST `state.json` stores the index only; taking a string unique to one document body and grepping `state.json` for it must yield 0 matches.

## Index structure

The index is the single source of truth: a file on disk that is not in the index does not exist; an index record whose file is missing makes the read endpoint report 404, visible in the note.

- MUST the index hangs off the project: `team.projects[projectId].docs` is an object `path -> { path, revision, sha256, bytes, updatedAt, updatedBy }`; `updatedBy` is the seat name, not a sessionId.
- MUST `revision` starts at 1 and increases by 1 on every successful put; recreating the same name after delete starts again at 1; a failed write must not change `revision`.
- MUST `sha256` is the full lowercase hexadecimal string of the bytes on disk; when only the first 8 characters are shown externally, the document must state that they are truncated.
- MUST `updatedAt` is an ISO 8601 string taken from the time after a successful disk write, not the request arrival time.
- MUST `projectView` exposes a `docs` array: sorted ascending by `path`, each element containing only `path, revision, sha256, bytes, updatedAt, updatedBy`, without `body`.
- MUST index reads and writes and file reads and writes complete inside the same synchronous code block (serial within one process); inserting an `await` between "write to disk first, update the index after" is not allowed, since that would let a second request read a half state.

## Tool interface

The four tools are registered in the Host; remote members and the panel go through HTTP routes of the same name; the tools are thin wrappers whose semantics are exactly those of HTTP, with no separate rule set.

- MUST `desk_doc_put({ projectId, path, body, expectedRevision? })` → `{ path, revision, sha256, bytes }`.
- MUST `desk_doc_get({ projectId, path })` → `{ path, revision, sha256, bytes, body }`; the body is returned as-is, without rewriting line endings.
- MUST `desk_doc_list({ projectId })` → `{ docs: [{ path, revision, sha256, bytes, updatedAt, updatedBy }] }`, sorted ascending by `path`, never containing the body under any circumstances.
- MUST `desk_doc_delete({ projectId, path, expectedRevision? })` → `{ path, deleted: true }`; it deletes the file and the index entry, and the `revision` of other documents is unaffected.
- MUST HTTP mapping: `PUT /team-desk/doc` (body is JSON), `GET /team-desk/doc?projectId=…&path=…`, `DELETE /team-desk/doc`, `GET /team-desk/docs?projectId=…`; all require `Authorization: Bearer <token>`.
- MUST the response envelope is uniformly `{ ok: true, data }` / `{ ok: false, error }`; the tool return value is `data`, errors use `throw new Error(...)` and are rendered by the existing tool layer.
- MUST an unknown `projectId` returns 404 `unknown project: <id>`; a project that exists but has no index entry for the path returns 404 `doc not found: <path>`.

## Permission matrix

Write permission is decided by seat role, not by the owner on the task card — documents belong to the project, not to a card.

| Operation | Lead | PM | dev | tester | No seat |
| --- | --- | --- | --- | --- | --- |
| `desk_doc_get` / `desk_doc_list` | yes | yes | yes | yes | no |
| `desk_doc_put` | yes | yes | no | no | no |
| `desk_doc_delete` | yes | yes | no | no | no |

- MUST PM/Lead can write: a seat whose `role` is `pm` or `lead` can perform put and delete, and the panel console (`role: 'lead'`) can write as well.
- MUST dev/tester are read-only: a seat whose `role` is `dev` or `tester` can only get/list; put returns 403, and the error string starts with `not allowed` and includes the tool name and the seat name, for example `desk_doc_put not allowed for dev`.
- MUST no seat means no write: when there is no token, the token does not belong to this team, or the seat has been dismissed, any document route returns 401 `missing or invalid token` at the authentication stage, does not enter permission checking, and must not read either.
- MUST delete is PM/Lead only: delete and put share the same role check; there is no such exception as "a dev can delete what it wrote itself".
- MUST permission is checked again inside the tool implementation, not only on the HTTP route or in the panel; a member calling the tool directly cannot bypass it.

## Conflict semantics

`expectedRevision` is an optimistic lock, not a required field; its purpose is to make "a change based on r2" fail when someone has already written r3, rather than overwrite it.

- MUST `expectedRevision` is optional and a non-negative integer; omitting it means unconditional overwrite (still incrementing `revision` by 1), and when supplied it must equal the current index.
- MUST on mismatch return 409, with an error string of the form `revision conflict: expected 1, current 3`, giving both the expected and the current number.
- MUST the conflict decision happens before writing to disk: after a failure, the disk file's `sha256`, `mtime`, and the index's `revision` must all be byte-for-byte and field-for-field identical to before the failure.
- MUST puts to the same `(projectId, path)` execute serially within one process; when two concurrent requests carry the same `expectedRevision`, exactly one succeeds and one gets 409.
- MUST delete also accepts `expectedRevision`, with the same semantics as put: on mismatch it does not delete and does not change the index.
- MUST a conflict produces no `Docs:` notice and does not update the digest record — no write happened, so there is no fact to notify.

## Work order dispatch and notices

A work order only needs to let the person taking over know "which version this project's documents are at right now"; there is no need to stuff the body into the ticket.

- MUST workOrder inserts the document digest before the `Acceptance:` line, one line per document, with the fixed format `Project docs: <path> r<revision> (sha <sha8>)`, where `sha8` is the first 8 characters of sha256; multiple documents are sorted ascending by `path`, at most 3 lines, and the rest are merged into `Project docs: +N more`.
- MUST a project without documents contains no `Project docs:` line at all; a project that exists but has an empty index likewise contains none.
- MUST when the digest is identical to the record from the last dispatch to this card (`task.docsSeen`, which stores a hash of the digest or the whole string), it does not appear again; only after the documents change does the next dispatch carry new lines. `task.docsSeen` stores only the digest, never the body.
- MUST one successful put or delete produces exactly 1 notice, with the body format `Docs: <projectName> <path> r<revision> (sha <sha8>, <bytes>B) by <member>`, UTF-8 length < 400 bytes, and containing no fragment of that document's body.
- MUST the notice recipients are the deduplicated seats of "any task owner under that project"; when the project has no tasks yet or no owner, no notice is sent, and nothing is broadcast to the whole team.
- MUST notices go through the existing outbox and `enqueue` channel, with a unique `id`; a notice failure must not roll back the write, but a failure must be logged.

## Public-network deployment

The hub listens on `0.0.0.0:8791` by default, and the token is the credential; exposing it to the public network is a deployment decision, not default code behavior.

- MUST `trustProxy` is a host configuration option, defaulting to `false`; when `true`, the client IP is the leftmost non-empty segment of `X-Forwarded-For`, and when `false` that header is ignored and `req.socket.remoteAddress` is always used.
- MUST the IP extraction logic has exactly one implementation (`clientIp(req, trustProxy)`), shared by join and document writes; writing a separate copy each is not allowed.
- MUST rate limiting: `join` and `doc` each get one bucket, window 60s, 20 requests per IP; over the limit returns 429 `too many requests: <bucket>` and writes one log line `[team-desk] limit <bucket> ip=<ip> n=<n>`.
- MUST `createHub` returns a read-only counter `limitCounters(bucket)` (called in-process, without exposing the IP over HTTP); tests use it to assert "two different X-Forwarded-For values each count 1" and "with trustProxy off, both are recorded under the same IP".
- MUST the IP only enters in-memory counters and logs; it is not written to `state.json`, not included in the board snapshot, and not included in the notice body.
- MUST the README gains a "Public-network deployment" section: the reverse proxy terminates TLS, forwards only `/team-desk/`, the token is treated as a bearer secret and does not go into the URL, and `trustProxy` must match the real number of proxy layers (one more proxy layer means one more XFF segment to read).

## Limits and errors

- MUST error codes are fixed: 400 invalid argument or path, 401 unauthenticated, 403 role not allowed, 404 project or document not found, 409 revision conflict or quota full, 413 body over 65536 bytes, 429 rate limited.
- MUST every 4xx carries a readable `error` string, containing no stack trace, absolute path, or token.
- MUST `board()` and the panel snapshot carry document metadata only; after placing a 60KB document, the byte-size growth of the JSON returned by `board()` is < 2048.
- MUST the panel project detail has a "Documents" section: it lists each document's `r<revision>`, the first 8 characters of sha, and the byte count; clicking one fetches the body on demand through the `docRead` action of `teamDesk/act`, opening a read-only reader inside the program, with the body still not entering the snapshot and no editing entry point provided; each row also has a download button that saves the same body as a `.md` file as a Blob.
- MUST documents carry a `source` classification: `user` (written by PM/Lead through `desk_doc_put`), `task` (auto-archived after a task passes acceptance), `program` (generated by the program itself). The panel displays them grouped by `Task output / User documents / Program output`, showing only non-empty groups; task output uses `label` (the task title) as the display name, while `path` and `taskId` remain in the metadata.
- MUST when a task is accepted as done, if that task belongs to some project, write its acceptance criteria, delivery notes, verification records and acceptance conclusion as `<taskId>.md` (`source: task`); an archive failure (quota/size) is only logged and does not change the acceptance state. Reopening the same task and accepting it again overwrites the same path and increments the revision.
- MUST the version number is bumped (`node -p "require('./package.json').version"`, currently `1.0.0`), and all nine suites — flow / remote / act / confirm / panel / project / workbench / p0 / docshare — pass under `npm test`.
- MUST existing behavior does not regress: the snapshot and work-order text of a project without documents are unchanged character for character, and the `task-*` state machine, the acceptance gate and the existing HTTP routes keep the same semantics.
- MUST revision record: this file was changed once by pm at 15:25:11 (10137 B, sha256 first 8 characters `aefc2f2d`), and the change was the character set and leading-letter constraint of the path regex on line 12; the acceptance evidence is based on this version, and the 9765 B / `387c9d1e` in the `task-685bc5` note is the older version before the change.
