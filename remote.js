/**
 * The network half of team-desk: an HTTP board that one DSH hosts, and a client
 * that a member's own DSH runs against it.
 *
 * Nothing here decides what a team may do. It authenticates a member, moves JSON,
 * and parks messages durably; every rule stays in the board functions in
 * index.js so a remote member is governed by the same code as a local one.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import http from 'node:http'

const PREFIX = '/team-desk'
const MAX_BODY = 256 * 1024
/** One bucket per surface: a join attempt must not spend the doc allowance. */
const RATE_WINDOW_MS = 60000
const RATE_LIMIT = 20

/**
 * The only place a client address is derived. Behind one reverse proxy the
 * socket address is the proxy itself, so every client would share a bucket;
 * with `trustProxy` off the header is ignored on purpose — it is spoofable.
 */
export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const header = req.headers['x-forwarded-for']
    const raw = Array.isArray(header) ? header[0] : header
    if (typeof raw === 'string') {
      const first = raw.split(',').map((part) => part.trim()).find((part) => part !== '')
      if (first !== undefined) return first
    }
  }
  return req.socket?.remoteAddress ?? 'unknown'
}

export function mintToken() {
  return randomBytes(24).toString('base64url')
}

export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

export function tokenMatches(token, expectedHash) {
  const actual = Buffer.from(hashToken(token), 'hex')
  let expected
  try {
    expected = Buffer.from(String(expectedHash), 'hex')
  } catch {
    return false
  }
  if (expected.length !== actual.length) return false
  return timingSafeEqual(actual, expected)
}

function json(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('request body is not JSON')
  }
}

function bearer(req) {
  const header = req.headers.authorization ?? ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : ''
}

/**
 * Start the board server.
 * @param listen - interface to bind; `0.0.0.0` lets other machines reach it.
 * @param port - TCP port; 0 picks a free one, which tests use.
 * @param handlers - the board logic; see index.js for the implementation.
 */
export function createHub({ listen = '0.0.0.0', port = 8791, handlers, trustProxy = false, log = console.error }) {
  /** memberKey -> resolvers waiting for that member's next message. */
  const waiters = new Map()
  /** bucket -> ip -> [timestamps], so a bad actor cannot grind invite codes or doc writes. */
  const buckets = new Map()
  let server

  function notify(memberKey) {
    const list = waiters.get(memberKey)
    if (list === undefined) return
    waiters.delete(memberKey)
    for (const resolve of list) resolve()
  }

  function allow(bucket, ip) {
    const now = Date.now()
    let table = buckets.get(bucket)
    if (table === undefined) {
      table = new Map()
      buckets.set(bucket, table)
    }
    const recent = (table.get(ip) ?? []).filter((at) => now - at < RATE_WINDOW_MS)
    recent.push(now)
    table.set(ip, recent)
    if (recent.length <= RATE_LIMIT) return true
    log(`[team-desk] limit ${bucket} ip=${ip} n=${recent.length}`)
    return false
  }

  /**
   * Read-only per-IP counts, for a test that has to prove the bucket keyed on
   * the forwarded address rather than on the proxy's. Never sent over HTTP: an
   * address must not reach the board or a message body.
   */
  function limitCounters(bucket) {
    const table = buckets.get(bucket)
    if (table === undefined) return {}
    return Object.fromEntries([...table].map(([ip, list]) => [ip, list.length]))
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://hub.invalid')
    if (!url.pathname.startsWith(PREFIX)) return json(res, 404, { ok: false, error: 'not found' })
    const route = url.pathname.slice(PREFIX.length).replace(/^\/+|\/+$/g, '')
    const ip = clientIp(req, trustProxy)

    if (route === 'health') return json(res, 200, { ok: true, data: { service: 'team-desk', version: 1 } })

    if (route === 'join') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST only' })
      if (!allow('join', ip)) return json(res, 429, { ok: false, error: 'too many requests: join' })
      let body
      try {
        body = await readBody(req)
      } catch (error) {
        return json(res, 400, { ok: false, error: error.message })
      }
      try {
        return json(res, 200, { ok: true, data: handlers.join(body) })
      } catch (error) {
        return json(res, 400, { ok: false, error: error.message })
      }
    }

    // Everything below is addressed to one member and must carry its token.
    const token = bearer(req)
    const member = token === '' ? undefined : handlers.authenticate(token)
    if (member === undefined) return json(res, 401, { ok: false, error: 'missing or invalid token' })

    try {
      // Document traffic gets its own bucket, charged only for an authenticated
      // caller: a member polling the board must not spend the write allowance.
      if (route === 'doc' || route === 'docs') {
        if (!allow('doc', ip)) return json(res, 429, { ok: false, error: 'too many requests: doc' })
      }
      switch (route) {
        case 'board':
          return json(res, 200, { ok: true, data: handlers.board(member) })
        case 'doc': {
          if (req.method === 'GET') {
            const query = { projectId: url.searchParams.get('projectId') ?? '', path: url.searchParams.get('path') ?? '' }
            // `?history=1` lists the kept versions; `&revision=N` reads one of
            // them. Both live on the same route so a member needs no new grant.
            if (url.searchParams.get('history') === '1') {
              return json(res, 200, { ok: true, data: handlers.docHistory(member, query) })
            }
            const revision = url.searchParams.get('revision')
            if (revision !== null && revision !== '') query.revision = revision
            return json(res, 200, { ok: true, data: handlers.docGet(member, query) })
          }
          if (req.method !== 'PUT' && req.method !== 'DELETE') {
            return json(res, 405, { ok: false, error: 'GET, PUT or DELETE' })
          }
          let body
          try {
            body = await readBody(req)
          } catch (error) {
            return json(res, 400, { ok: false, error: error.message })
          }
          const fn = req.method === 'PUT' ? handlers.docPut : handlers.docDelete
          return json(res, 200, { ok: true, data: fn(member, body) })
        }
        case 'docs': {
          if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'GET only' })
          return json(res, 200, { ok: true, data: handlers.docList(member, { projectId: url.searchParams.get('projectId') ?? '' }) })
        }
        case 'poll': {
          const since = Number(url.searchParams.get('since') ?? '0')
          const waitMs = Math.min(Math.max(Number(url.searchParams.get('wait') ?? '0') || 0, 0), 30000)
          let data = handlers.poll(member, Number.isFinite(since) ? since : 0)
          if (data.messages.length === 0 && waitMs > 0) {
            await new Promise((resolve) => {
              const timer = setTimeout(resolve, waitMs)
              const list = waiters.get(member.key) ?? []
              list.push(() => { clearTimeout(timer); resolve() })
              waiters.set(member.key, list)
            })
            data = handlers.poll(member, since)
          }
          return json(res, 200, { ok: true, data })
        }
        case 'task':
        case 'send':
        case 'ask':
        case 'answer':
        case 'leave':
        case 'heartbeat': {
          if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST only' })
          let body
          try {
            body = await readBody(req)
          } catch (error) {
            return json(res, 400, { ok: false, error: error.message })
          }
          const fn = handlers[route]
          return json(res, 200, { ok: true, data: fn(member, body) })
        }
        default:
          return json(res, 404, { ok: false, error: `unknown route "${route}"` })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // A document rule decides its own status (403 role, 404 project, 409
      // conflict, 413 too large); everything else keeps the old 400.
      const status = Number.isInteger(error?.status) ? error.status : 400
      log(`[team-desk] hub ${route} failed: ${message}`)
      return json(res, status, { ok: false, error: message })
    }
  }

  return {
    get url() {
      const address = server?.address()
      if (address === null || address === undefined || typeof address === 'string') return undefined
      return `http://${listen === '0.0.0.0' ? '127.0.0.1' : listen}:${address.port}`
    },
    port() {
      const address = server?.address()
      return address === null || address === undefined || typeof address === 'string' ? undefined : address.port
    },
    start() {
      return new Promise((resolve, reject) => {
        server = http.createServer((req, res) => {
          handle(req, res).catch((error) => {
            log('[team-desk] hub request crashed:', error)
            try {
              json(res, 500, { ok: false, error: 'internal error' })
            } catch {}
          })
        })
        server.on('error', reject)
        server.listen(port, listen, () => resolve())
      })
    },
    stop() {
      for (const list of waiters.values()) for (const resolve of list) resolve()
      waiters.clear()
      return new Promise((resolve) => {
        if (server === undefined) return resolve()
        server.close(() => resolve())
      })
    },
    notify,
    limitCounters,
  }
}

/** A member's own DSH talking to the hub. */
export function createMemberClient({ hubUrl, token }) {
  const base = hubUrl.replace(/\/+$/, '')

  async function call(route, { body, token: useToken = token, timeoutMs = 40000, method } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(`${base}${PREFIX}/${route}`, {
        method: method ?? (body === undefined ? 'GET' : 'POST'),
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(useToken === undefined || useToken === '' ? {} : { authorization: `Bearer ${useToken}` }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      const text = await response.text()
      let payload
      try {
        payload = JSON.parse(text)
      } catch {
        throw new Error(`hub returned ${response.status} with a non-JSON body`)
      }
      if (payload.ok !== true) throw new Error(payload.error ?? `hub returned ${response.status}`)
      return payload.data
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    join(code, name, role) {
      return call('join', { body: { code, name, role }, token: '' })
    },
    board() {
      return call('board')
    },
    poll(since, waitSeconds) {
      return call(`poll?since=${encodeURIComponent(String(since))}&wait=${encodeURIComponent(String(waitSeconds))}`)
    },
    task(args) {
      return call('task', { body: args })
    },
    docPut(args) {
      return call('doc', { body: args, method: 'PUT' })
    },
    docGet(projectId, path, revision) {
      const suffix = revision === undefined || revision === null ? `` : `&revision=${encodeURIComponent(revision)}`
      return call(`doc?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}${suffix}`)
    },
    docHistory(projectId, path) {
      return call(`doc?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}&history=1`)
    },
    docList(projectId) {
      return call(`docs?projectId=${encodeURIComponent(projectId)}`)
    },
    docDelete(args) {
      return call('doc', { body: args, method: 'DELETE' })
    },
    send(to, message, taskId) {
      return call('send', { body: { to, message, ...(taskId === undefined || taskId === null ? {} : { taskId }) } })
    },
    ask(to, question, taskId) {
      return call('ask', { body: { to, question, ...(taskId === undefined || taskId === null ? {} : { taskId }) } })
    },
    answer(askId, answer) {
      return call('answer', { body: { askId, answer } })
    },
    heartbeat(busy) {
      return call('heartbeat', { body: { busy } })
    },
    leave() {
      return call('leave', { body: {} })
    },
  }
}
