# Security policy

## Supported versions

Only the latest release receives security fixes.

| Version | Supported |
| ------- | --------- |
| 1.x     | yes       |

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting on this repository
(**Security → Report a vulnerability**) rather than a public issue. Include the
affected version, the mode (`local`, `hub` or `member`), a description of the
impact and, when possible, a minimal reproduction.

You can expect an acknowledgement within a few days. Please give us a chance to
ship a fix before any public disclosure.

## Scope and design notes

The plugin is designed to run inside a DeepSeek Harness profile on a machine its
owner controls. A few properties are intentional and are still worth knowing:

- **The hub speaks plaintext HTTP.** TLS is expected to be terminated by a
  reverse proxy in front of it. Do not expose the hub port to the internet
  directly.
- **Member tokens are bearer credentials.** They are random, returned once at
  join, and persisted only as a SHA-256 hash on the hub. Anything that can read
  a member's `<root>/member.json` can act as that member.
- **The board console has no extra authentication beyond the local profile.**
  Any Session or page instance in the same DSH profile can call the board, by
  design: the profile is the trust boundary.
- **`scope` is advisory.** Write scope recorded on a card is not a filesystem
  lock.
- **Project documents are files on the host.** The document routes validate
  paths and confine them to `<root>/docs/<projectId>/`; a report about path
  traversal or symlink escapes is a security issue.
- **Rate limits are per process and in memory.** Restarting the hub clears
  them.

Please report, in particular: path traversal or symlink escapes in document
storage, token forgery or reuse of a redeemed invitation, privilege escalation
between lanes, and any way a member can change another team's board.
