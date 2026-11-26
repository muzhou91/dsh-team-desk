/**
 * The two wires between the Host plugin and its RPC face.
 *
 * `apply()` owns the store; `service.js` is only a naming layer over these two
 * functions. They are separate modules because the service must subclass the
 * harness' protocol class, which a unit test running outside the app cannot
 * resolve — the board itself has no such dependency.
 *
 * Both are installed once per Host and replaced on reload, so the panel always
 * reads and writes the live store rather than a copy.
 */

/** @type {undefined | (() => unknown)} */
let source
/** @type {undefined | ((request: object) => unknown)} */
let act
/** @type {undefined | ((request: object) => unknown)} */
let messageActionHandler

/**
 * Install the current Host's snapshot source.
 * @param read - builds one snapshot; may return a promise.
 * @returns a disposer that clears it when this Host goes away.
 */
export function setBoardSource(read) {
  source = read
  return () => {
    if (source === read) source = undefined
  }
}

/**
 * Read the installed snapshot source.
 * @returns the source, or undefined when the team-desk plugin is not loaded.
 */
export function boardSource() {
  return source
}

/**
 * Install the current Host's mutation handler.
 * @param handler - applies one panel request and returns its result.
 * @returns a disposer that clears it when this Host goes away.
 */
export function setBoardAct(handler) {
  act = handler
  return () => {
    if (act === handler) act = undefined
  }
}

/**
 * Read the installed mutation handler.
 * @returns the handler, or undefined when the team-desk plugin is not loaded.
 */
export function boardAct() {
  return act
}

/**
 * Install the current Host's assistant-message action handler. The two buttons
 * at the foot of a chat message (decompose to the workbench, load workbench
 * context) call it through the RPC face; every rule stays on the Host.
 * @param handler - applies one `{ op, sessionId, messageId, ... }` request.
 * @returns a disposer that clears it when this Host goes away.
 */
export function setMessageAction(handler) {
  messageActionHandler = handler
  return () => {
    if (messageActionHandler === handler) messageActionHandler = undefined
  }
}

/**
 * Read the installed message-action handler.
 * @returns the handler, or undefined when team-desk is not loaded.
 */
export function messageAction() {
  return messageActionHandler
}
