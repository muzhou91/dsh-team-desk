/**
 * P0 regressions that need no server.
 *
 * Each block pins one rule that a review found broken, at the seam the rule
 * lives on, so a future change cannot quietly restore the old behaviour:
 *
 *   1. an invitation ages out after a week, and cannot be redeemed without a
 *      readable timestamp to age (the hub path used to skip both);
 *   2. a member that crashed mid-turn stops counting as busy once its heartbeat
 *      goes stale (that flag used to block its whole lane forever).
 *
 * The end-to-end halves of the same two findings live where the transport is:
 * `remote.test.mjs` for the join rules over HTTP, `flow.test.mjs` for the
 * answered-vs-waiting question, `project.test.mjs` for plan atomicity and
 * `panel.test.mjs` for a poll failure that must not empty the board.
 */
import assert from 'node:assert/strict'
import { inviteExpired, remoteBusy, remoteOnline, PRESENCE_TTL_MS } from '../index.js'

const now = Date.parse('2026-11-25T12:00:00.000Z')
const iso = (ms) => new Date(ms).toISOString()
const DAY = 24 * 3600 * 1000

// --- 1. An invitation is good for a week, on every path --------------------
assert.equal(inviteExpired({ createdAt: iso(now - 6 * DAY) }, now), false, 'a six-day-old code is still good')
assert.equal(inviteExpired({ createdAt: iso(now - 8 * DAY) }, now), true, 'a code older than a week is refused')
assert.equal(inviteExpired({ createdAt: iso(now) }, now), false, 'a fresh code is good')

// Fail closed: an invitation that cannot be aged cannot be trusted. A record
// with no timestamp used to be redeemable forever on the hub path.
assert.equal(inviteExpired({}, now), true, 'an invitation with no createdAt is refused')
assert.equal(inviteExpired({ createdAt: 'not-a-date' }, now), true, 'an unparseable createdAt is refused')
assert.equal(inviteExpired(undefined, now), true, 'a missing invitation is refused')

// --- 2. A stale heartbeat is not a busy member -----------------------------
const fresh = { busy: true, lastSeenAt: iso(now - 5_000) }
const crashed = { busy: true, lastSeenAt: iso(now - 10 * 60_000) }
const idleFresh = { busy: false, lastSeenAt: iso(now - 5_000) }

assert.equal(remoteOnline(fresh, now), true, 'a heartbeat inside the window is online')
assert.equal(remoteOnline(crashed, now), false, 'a heartbeat older than the window is offline')
assert.equal(remoteOnline({ busy: false }, now), false, 'a member that never reported is not online')

assert.equal(remoteBusy(fresh, now), true, 'a member that is really mid-turn is busy')
assert.equal(
  remoteBusy(crashed, now),
  false,
  'busy expires with the heartbeat: a crashed member must not block its lane forever',
)
assert.equal(remoteBusy(idleFresh, now), false, 'an idle member is not busy')
assert.equal(remoteBusy({ busy: true, lastSeenAt: iso(now - PRESENCE_TTL_MS) }, now), false, 'the flag dies exactly at the window')

// A busy flag with no heartbeat at all is a member that never existed on this
// host; it must not hold work.
assert.equal(remoteBusy({ busy: true }, now), false, 'busy without a heartbeat holds nothing')

console.log('PASS  P0 rules: invitation ageing fails closed after a week, and a busy remote member stops blocking its lane once its heartbeat goes stale')
