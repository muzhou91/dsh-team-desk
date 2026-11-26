/**
 * Regenerate docs/ARCHITECTURE.html from docs/ARCHITECTURE.md and verify it.
 *
 * Single-file, no external resources: styles are inlined, the only image is an
 * inline SVG. Run: node team-desk/tools/architecture-html.mjs
 */
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MD = path.join(HERE, '..', 'docs', 'ARCHITECTURE.md')
const OUT = path.join(HERE, '..', 'docs', 'ARCHITECTURE.html')

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Inline formatting. Code spans are placeholdered so bold/links skip them. */
function inline(text) {
  const codes = []
  let s = esc(text).replace(/`([^`]+)`/g, (_m, c) => {
    codes.push(c)
    return `\u0000CODE${codes.length - 1}\u0000`
  })
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" rel="noopener">$1</a>')
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => `<code>${codes[Number(i)]}</code>`)
  return s
}

/** Split a markdown table row, respecting inline-code spans that contain |. */
function cells(line) {
  const out = []
  let cur = ''
  let tick = false
  for (const ch of line.replace(/^\s*\|/, '').replace(/\|\s*$/, '')) {
    if (ch === '`') { tick = !tick; cur += ch; continue }
    if (ch === '|' && !tick) { out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  out.push(cur.trim())
  return out
}

const isSep = (l) => /^\s*\|[\s:|-]+\|\s*$/.test(l)

function markdown(md) {
  const lines = md.split('\n')
  const html = []
  let i = 0
  let para = []

  const flushPara = () => {
    if (para.length === 0) return
    html.push(`<p>${inline(para.join(' '))}</p>`)
    para = []
  }

  while (i < lines.length) {
    const line = lines[i]

    // fenced code block
    if (/^```/.test(line)) {
      flushPara()
      const buf = []
      i++
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++])
      i++ // closing fence
      html.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`)
      continue
    }

    // table
    if (line.trimStart().startsWith('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      flushPara()
      const head = cells(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trimStart().startsWith('|')) rows.push(cells(lines[i++]))
      const th = head.map((c) => `<th>${inline(c)}</th>`).join('')
      const tb = rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')
      html.push(`<div class="tw"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`)
      continue
    }

    // heading — the document's own H1 is omitted because the page header
    // already carries the title; rendering both would duplicate it.
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) {
      flushPara()
      const lvl = h[1].length
      if (lvl === 1 && html.length === 0) { i++; continue }
      const id = h[2].replace(/[`*\[\]()]/g, '').trim().replace(/\s+/g, '-')
      html.push(`<h${lvl} id="${esc(id)}">${inline(h[2])}</h${lvl}>`)
      i++
      continue
    }

    // unordered / ordered list (group consecutive items)
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      flushPara()
      const ordered = /^\s*\d+\.\s+/.test(line)
      const tag = ordered ? 'ol' : 'ul'
      const items = []
      while (i < lines.length) {
        const m = ordered ? lines[i].match(/^\s*\d+\.\s+(.*)$/) : lines[i].match(/^\s*[-*]\s+(.*)$/)
        if (!m) break
        items.push(`<li>${inline(m[1])}</li>`)
        i++
      }
      html.push(`<${tag}>${items.join('')}</${tag}>`)
      continue
    }

    // blockquote
    if (/^>\s?/.test(line)) {
      flushPara()
      const q = []
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''))
      html.push(`<blockquote>${inline(q.join(' '))}</blockquote>`)
      continue
    }

    if (line.trim() === '') { flushPara(); i++; continue }

    para.push(line.trim())
    i++
  }
  flushPara()
  return html.join('\n')
}

const body = markdown(readFileSync(MD, 'utf8'))
const meta = readFileSync(MD, 'utf8')
const title = 'team-desk Technical architecture'
const now = new Date().toISOString().slice(0, 10)
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root{
  --bg:#fbfbfc; --panel:#fff; --ink:#1b2333; --ink-2:#42506a; --ink-3:#5c6a83;
  --line:#e6eaf0; --line-2:#eef1f5; --blue:#2f6bd6; --blue-soft:#eef4ff;
  --code-bg:#f4f6f9; --shadow:0 1px 2px rgba(20,32,56,.05),0 8px 24px rgba(20,32,56,.04);
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--bg);color:var(--ink);font:400 16px/1.72 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB",sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--blue);text-decoration:none;word-break:break-word}
a:hover{text-decoration:underline}
.wrap{max-width:900px;margin:0 auto;padding:0 24px 96px}
header{padding:56px 0 30px;border-bottom:1px solid var(--line)}
.eyebrow{display:inline-flex;align-items:center;gap:8px;color:var(--blue);font:600 12px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;background:var(--blue-soft);border-radius:5em;padding:8px 13px}
header h1{font-size:clamp(28px,4.6vw,42px);line-height:1.25;margin:20px 0 12px;letter-spacing:-.02em}
header p{margin:0;color:var(--ink-2);max-width:62ch}
.meta-line{margin-top:20px;color:var(--ink-3);font-size:13px}
.meta-line code{font-family:var(--mono);font-size:12px}
.toc{margin:28px 0 0;padding:18px 20px;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow)}
.toc b{font-size:13px;color:var(--ink-2);display:block;margin-bottom:10px}
.toc ol{margin:0;padding-left:20px;columns:2;column-gap:28px}
.toc li{margin:4px 0;font-size:14px;break-inside:avoid}
h2{font-size:clamp(21px,2.6vw,27px);line-height:1.35;margin:54px 0 18px;padding-top:10px;letter-spacing:-.01em}
h2::before{content:"";display:block;width:28px;height:3px;background:var(--blue);border-radius:2px;margin-bottom:14px}
h3{font-size:18px;margin:34px 0 12px;color:var(--ink)}
p{margin:0 0 16px;color:var(--ink-2)}
strong{color:var(--ink);font-weight:650}
code{font-family:var(--mono);font-size:.88em;background:var(--code-bg);border:1px solid var(--line-2);border-radius:4px;padding:1px 5px;word-break:break-word}
pre{background:var(--code-bg);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin:0 0 22px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere}
pre code{display:block;background:none;border:0;padding:0;font-size:13px;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere}
ul,ol{margin:0 0 18px;padding-left:22px}
li{margin:7px 0;color:var(--ink-2)}
blockquote{margin:0 0 20px;padding:12px 18px;border-left:3px solid var(--blue);background:var(--blue-soft);border-radius:0 8px 8px 0}
blockquote p{margin:0}
.tw{width:100%;overflow-x:auto;margin:0 0 24px}
table{border-collapse:collapse;width:100%;font-size:14px;background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden;table-layout:fixed;word-break:break-word}
th,td{padding:11px 13px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line-2)}
th{background:#f7f9fc;color:var(--ink);font-weight:600;font-size:13px}
tr:last-child td{border-bottom:0}
td{color:var(--ink-2)}
footer{margin-top:64px;padding-top:22px;border-top:1px solid var(--line);color:var(--ink-3);font-size:13px}
@media (max-width:560px){
  .wrap{padding-left:18px;padding-right:18px}
  .toc ol{columns:1}
  header{padding-top:38px}
  th,td{padding:9px 10px;font-size:13px}
}
</style>
</head>
<body>
<div class="wrap">
<header>
  <span class="eyebrow"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="1" y="1" width="12" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4 7h6M7 4v6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg> Architecture · v${version}</span>
  <h1>${title}</h1>
  <p>Module responsibilities, process boundaries, transports, state model, data flow and extension points. This document describes the code as it stands, and every conclusion comes with a <code>file:line</code> reference you can check.</p>
  <div class="meta-line">Source <code>docs/ARCHITECTURE.md</code> · generated ${now} · produced by <code>tools/architecture-html.mjs</code></div>
</header>
<nav class="toc"><b>Contents</b><ol>${[...meta.matchAll(/^## (.+)$/gm)].map((m) => {
  const raw = m[1]
  const id = raw.replace(/[`*\[\]()]/g, '').trim().replace(/\s+/g, '-')
  const label = raw.replace(/^\d+\.\s*/, '') // ol already numbers the item
  return `<li><a href="#${id}">${label}</a></li>`
}).join('')}</ol></nav>
<main>
${body}
</main>
<footer>team-desk · single-file offline document · every style and diagram is inline, no external requests</footer>
</div>
</body>
</html>
`

// ---- verification before write ----
const external = (html.match(/(?:src|href)\s*=\s*["']https?:\/\//g) || []).length
const markdownLinks = (meta.match(/\]\(https?:\/\//g) || []).length
const headings = (meta.match(/^## /gm) || []).length
const tables = (html.match(/<table>/g) || []).length
const codeBlocks = (html.match(/<pre><code>/g) || []).length
const errors = []
if (external > 0) errors.push(`external resource references: ${external} (markdown source links: ${markdownLinks})`)
if (!html.startsWith('<!DOCTYPE html>')) errors.push('missing doctype')
if (!html.includes('<meta name="viewport"')) errors.push('missing viewport meta')
if (headings === 0 || tables === 0) errors.push('content not rendered')

if (errors.length) {
  console.error('VERIFY FAILED:\n' + errors.join('\n'))
  process.exit(1)
}

writeFileSync(OUT, html)
const st = statSync(OUT)
console.log(`WROTE ${OUT}`)
console.log(`bytes: ${st.size}`)
console.log(`headings: ${headings}, tables: ${tables}, code blocks: ${codeBlocks}`)
console.log(`external resource refs: ${external} (0 required)`)
console.log(`VERIFY PASS`)
