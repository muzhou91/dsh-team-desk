/**
 * The browser's window into a running team: one read, one write.
 *
 * The panel does not own team state: `apply()` in index.js builds every
 * snapshot from the store and the live Agent registry it already holds, and
 * installs both builders through bridge.js. This class only names the endpoints
 * (`teamDesk/board`, `teamDesk/act`) and refuses politely when this DSH has no
 * team-desk loaded.
 *
 * The protocol base class lives inside the application bundle, not in this
 * package's resolution root, so it is imported from the running app's own copy;
 * the same file URL as the Host uses keeps Service identity intact.
 *
 * @module dsh-team-desk/service
 */
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { boardAct, boardSource, messageAction } from './bridge.js'

/**
 * @returns an import specifier for `@deepseek-ai/dsh-typert-protocol`.
 */
function protocolSpecifier() {
  const resources = typeof process.resourcesPath === 'string' ? process.resourcesPath : ''
  const candidates = resources === ''
    ? []
    : [
        `${resources}/app.asar/dsh/node_modules/@deepseek-ai/dsh-typert-protocol/lib/index.js`,
        `${resources}/app/dsh/node_modules/@deepseek-ai/dsh-typert-protocol/lib/index.js`,
      ]
  const found = candidates.find((candidate) => existsSync(candidate))
  return found === undefined ? '@deepseek-ai/dsh-typert-protocol' : pathToFileURL(found).href
}

const { Remote, TypertRemoteService } = await import(protocolSpecifier())

/** Read-only board face served to the browser half. */
export class TeamDeskService extends TypertRemoteService {
  /**
   * @param ctx - Host context; the service needs nothing else.
   */
  constructor(ctx) {
    super(ctx, 'teamDesk')
  }

  /**
   * One snapshot of every team this Host owns, or the member's own view when
   * this DSH joined someone else's board.
   * @returns the snapshot, or a reason the panel cannot be served here.
   */
  async board() {
    const read = boardSource()
    if (read === undefined) {
      return { ok: false, reason: 'team-desk is not loaded in this profile' }
    }
    return await read()
  }

  /**
   * Run one panel action: create a team, invite, add a task, claim or complete
   * it, send a message, answer a decision, dispatch now, dismiss, or join/leave
   * a remote team. The rules stay in `boardAct`; this is only the wire.
   * @param request - `{ op, ...fields }` straight from the panel.
   * @returns the action's result, or the reason it could not run here.
   */
  async act(request) {
    const run = boardAct()
    if (run === undefined) {
      throw new Error('team-desk is not loaded, so the board cannot act')
    }
    return await run(request)
  }

  /**
   * One of the two actions offered under an assistant chat message: `context`
   * loads the workbench digest, `decompose` files the message's task list on
   * the board. The handler owns every rule; this is only the wire.
   * @param request - `{ op, sessionId, messageId, teamId? }` from the message.
   * @returns the action's result, or a reason it could not run here.
   */
  async messageAction(request) {
    const run = messageAction()
    if (run === undefined) {
      throw new Error('team-desk is not loaded, so the message action cannot run')
    }
    return await run(request)
  }
}

/**
 * Apply a `Remote` marker to a plain method without decorator syntax.
 * @param Class - service class owning the method.
 * @param method - public instance method name.
 */
function markRemote(Class, method) {
  const instance = Object.create(Class.prototype)
  Remote(method)(Class.prototype[method], {
    kind: 'method',
    name: method,
    static: false,
    private: false,
    addInitializer(initializer) {
      initializer.call(instance)
    },
  })
}

markRemote(TeamDeskService, 'board')
markRemote(TeamDeskService, 'act')
markRemote(TeamDeskService, 'messageAction')

export default TeamDeskService
