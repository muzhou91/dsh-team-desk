# Contributing to team-desk

Thanks for taking the time to contribute. This project is a DeepSeek Harness
plugin, so most changes touch either the Host rules (`index.js`), the browser
panel (`client.js`), the network half (`remote.js`) or the documentation.

## Development setup

There are **no third-party runtime dependencies**, and no build step: the
plugin is loaded from source.

```sh
git clone https://github.com/muzhou91/dsh-team-desk.git
cd dsh-team-desk
npm test
```

Requirements: Node.js 20.11 or newer. The test suite uses plain Node scripts and
spins up local HTTP servers on loopback.

To look at the panel without installing it into a profile:

```sh
node test/preview.mjs
open /tmp/td-follow.html /tmp/td-tasks.html
```

`preview.mjs` renders the real `client.js` bundle against a two-project fixture
and writes static HTML pages. It is a design aid, not part of `npm test`.

## What to run before opening a pull request

```sh
npm test
```

If the change touches the architecture document:

```sh
node tools/architecture-html.mjs   # regenerates and verifies docs/ARCHITECTURE.html
```

## Ground rules

- **The Host owns every rule.** The panel sends intent (`{ op, ... }`) and owns
  no state. A new transition belongs in `index.js`, exposed through
  `desk_task_update` first; the page calls the same code path.
- **Remote members are governed by the same code.** Do not add a rule that only
  the local path enforces. `remote.js` should stay a transport (authenticate,
  move JSON, park messages).
- **Every write is durable and atomic.** Mutations go through the store's
  `save()`; a refused plan must leave the board untouched.
- **English only in the UI and docs.** The dictionary in `client.js` is
  English-only; new strings go into `en` and are read through `t()`.
- **No personal data, credentials or absolute user paths** in code, tests,
  fixtures, screenshots or examples. Use synthetic names.
- **Keep the file format stable.** `state.json` has a `version` marker; a
  schema change needs a migration path and a test.

## Tests

The suite is a set of runnable Node scripts, not a framework. Add assertions to
the file that owns the area (`flow`, `remote`, `act`, `confirm`, `panel`,
`project`, `workbench`, `p0`, `docshare`) and to the `test` script in
`package.json` if you add a new file.

Tests must fail for the reason they name: prefer an assertion that would catch
the regression over one that merely exercises the code path.

## Commit messages

- One logical change per commit.
- Use the imperative mood: `Fix the queue row for a double-gate card`.
- Reference the issue when there is one: `Refs #12`.
- Explain the *why* in the body when the diff alone does not.

## Reporting bugs and proposing features

Use the issue templates. For a bug, include the DSH version, the plugin version
(`node -p "require('./package.json').version"`), the mode (`local`, `hub` or
`member`), and the steps that reproduce it. Never paste tokens, invitation
codes or session transcripts that contain private data.

## Security

Please do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).

## License

By contributing you agree that your contribution is licensed under the
[MIT License](LICENSE).
