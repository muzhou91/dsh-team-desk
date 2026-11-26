/**
 * The Lead seat, from the command line: append one call to the hub's queue and
 * print the answer.
 *
 *   node test/sim/lead.mjs desk_task_create '{"title":"...","lane":"pm"}'
 *
 * The hub owns the team store; this only speaks to it, the same way a Lead
 * Session would through its tools.
 */
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? '.desk')
const tool = process.argv[3]
const raw = process.argv[4] ?? '{}'

if (tool === undefined) {
  console.error('usage: lead.mjs <state-dir> <tool> [json-args]')
  process.exit(2)
}

let args
try {
  args = JSON.parse(raw)
} catch (error) {
  console.error(`bad json: ${error.message}`)
  process.exit(2)
}

const id = `L${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`
const outFile = path.join(root, 'out.ndjson')
const before = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8').length : 0
fs.appendFileSync(path.join(root, 'in.ndjson'), `${JSON.stringify({ id, tool, args })}\n`)

const deadline = Date.now() + 20000
while (Date.now() < deadline) {
  const text = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : ''
  for (const line of text.slice(Math.min(before, text.length)).split('\n').filter(Boolean)) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry.id !== id) continue
    process.stdout.write(`${JSON.stringify(entry, null, 2)}\n`)
    process.exit(entry.ok === true ? 0 : 1)
  }
  await new Promise((resolve) => setTimeout(resolve, 120))
}

console.error(`timeout waiting for ${id}`)
process.exit(3)
