# Changelog

All notable changes to this project are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Nothing yet.

## [1.0.0] - 2026-11-26

The first public release. The plugin was developed privately before this
release; this entry describes the state that is published, not the intermediate
versions that led to it.

### Added

- **Teams of Sessions across accounts.** A team is a durable board; one
  installation runs `mode: hub`, every other member runs `mode: member` against
  it over HTTP, with single-use invitation codes and per-member bearer tokens
  (stored only as a SHA-256 hash).
- **Four lanes, four presets.** Lead, PM, Dev and Tester, each composed from
  dedicated subagents (`intake`, `decompose`, `clarify`, `plan_work`,
  `frontend`, `unit_test`, `probe`). Work is routed by lane, so adding a second
  developer to a lane needs no re-planning.
- **Twenty-seven tools.** Twenty board tools: team lifecycle (`desk_create`, `desk_invite`,
  `desk_join`, `desk_staff`, `desk_dismiss`, `desk_seat_revive`, `desk_roster`),
  planning (`desk_project_create`, `desk_group_create`, `desk_plan`,
  `desk_task_create`, `desk_task_list`, `desk_workbench`, `desk_dispatch`),
  execution (`desk_task_update`, `desk_send`, `desk_ask`, `desk_answer`,
  `desk_tick`) and templates (`desk_template_save`). Seven project-document
  tools (`desk_doc_put`, `desk_doc_get`, `desk_doc_list`, `desk_doc_history`,
  `desk_doc_publish`, `desk_doc_restore`, `desk_doc_delete`).
- **A two-gate acceptance chain.** The author submits with evidence, the tester
  re-runs the acceptance command and passes verification, and only a manager
  accepts. A task cannot close on its own author's word.
- **Intake negotiation.** A dispatched brief is an offer: the member can claim,
  counter (send it back with the change it needs) or decline with a reason.
- **Human confirmation gate.** `needConfirm` holds a brief for a person in the
  Inbox before the member may claim it, with approval, rejection and timeout
  paths.
- **One workspace page.** A project follow-up list beside a project detail with
  five views — Overview, Tasks, Timeline (Gantt), People and Inbox — driven
  entirely from the page and polling the board every three seconds.
- **Project documents.** Markdown documents owned by a project, stored on the
  host under `<root>/docs/<projectId>/`, with revisions, sha256, drafts,
  publish/restore, compare-and-swap writes and a per-card digest in work orders.
- **Dispatch loop and recovery.** A timer or `desk_tick` hands ready work to
  live, idle members; a staffed member whose Agent is gone is resumed from its
  persisted Session; queued messages survive restarts.
- **English-only UI** with a template-based dictionary registered on the
  `locale` service.
- Tests covering the board lifecycle, the remote hub, the panel renderer, the
  document contract, the workbench digest and the acceptance chain
  (`npm test`).

### Security

- Member tokens are random, returned once, and stored as SHA-256 hashes.
- The hub is plaintext HTTP by design; TLS termination, proxy trust and rate
  limiting are documented in the README and `docs/DOCSHARE.md`.

[Unreleased]: https://github.com/muzhou91/dsh-team-desk/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/muzhou91/dsh-team-desk/releases/tag/v1.0.0
