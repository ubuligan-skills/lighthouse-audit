#!/usr/bin/env node
// Lighthouse audit of a website's pages: category scores, Core Web Vitals, LCP phases, layout shifts, failing audits
// (heaviest first) and the difference from a saved baseline. Prints a Markdown report on stdout.
//
// Lighthouse is NOT added to the project: it is installed once into a cache folder outside the repository
// (`~/.cache/lighthouse-audit`, override with LH_HOME) and run with the local Chrome / Chromium / Edge
// (override with CHROME_PATH). Only Node.js >= 18.20 is required.
//
// Run `node audit.mjs --help` for the options.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const cwd = process.cwd()

const LH_VERSION = '12'
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo']
const CATEGORY_ALIASES = { perf: 'performance', performance: 'performance', a11y: 'accessibility', accessibility: 'accessibility', bp: 'best-practices', 'best-practices': 'best-practices', seo: 'seo' }
const METRICS = {
  FCP: 'first-contentful-paint',
  LCP: 'largest-contentful-paint',
  TBT: 'total-blocking-time',
  CLS: 'cumulative-layout-shift',
  SI: 'speed-index',
}
const FAIL_THRESHOLD = 0.9
const RUN_TIMEOUT_MS = 180_000

const HELP = `Usage: node audit.mjs --base <url> [options]

  --base <url>          Site origin to measure, e.g. http://localhost:3000 or https://staging.example.com (required)
  --pages <a,b>         Comma-separated paths. Default: .lighthouse/pages.json in the current directory, else "/"
  --preset <p>          mobile | desktop | both (default: both)
  --runs <n>            Runs per page; the median run by performance score is reported (default: 1, use 3 to decide)
  --headers <json|file> Extra HTTP headers (JSON string or path to a JSON file), e.g. a Cookie or Authorization header
  --fail-under <list>   Exit with code 2 when a score is below a threshold, e.g. perf=80,a11y=90,bp=90,seo=90
  --baseline <file>     Baseline file (default: .lighthouse/baseline-<host>.json in the current directory)
  --save-baseline       Store this run as the baseline
  --out <dir>           Folder for raw Lighthouse JSON (default: <os tmp>/lighthouse-audit/reports/<host>-<time>)
  --top <n>             Elements listed per failing audit (default: 4)

Environment: CHROME_PATH (browser binary), LH_HOME (Lighthouse cache folder).`

// Pages may be given with or without the leading slash (`blog/post`): Git Bash rewrites a bare `/blog/...` argument
// into a Windows path, which is recognised here instead of being measured as a URL.
function normalizePage(raw) {
  const page = String(raw).trim()
  if (!page) return null
  if (page === '.') return '/'
  if (/^[A-Za-z]:[\\/]/.test(page)) {
    throw new Error(`"${page}" looks like a path Git Bash converted: write pages without the leading slash (blog/post, "." for the home page) or set MSYS_NO_PATHCONV=1`)
  }
  return page.startsWith('/') ? page : `/${page}`
}

function parseFailUnder(value) {
  const thresholds = {}
  for (const part of value.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [key, num] = part.split('=')
    const cat = CATEGORY_ALIASES[key?.trim()]
    const n = Number(num)
    if (!cat || !Number.isFinite(n)) throw new Error(`--fail-under: cannot read "${part}" (use perf=80,a11y=90,bp=90,seo=90)`)
    thresholds[cat] = n
  }
  return thresholds
}

function readHeaders(value) {
  const text = fs.existsSync(value) ? fs.readFileSync(value, 'utf8') : value
  let headers
  try {
    headers = JSON.parse(text)
  } catch {
    throw new Error('--headers must be a JSON object or the path to a JSON file')
  }
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) throw new Error('--headers must be a JSON object')
  return JSON.stringify(headers)
}

function defaultPages() {
  const file = path.join(cwd, '.lighthouse', 'pages.json')
  if (!fs.existsSync(file)) return ['/']
  const pages = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(pages) || !pages.length) throw new Error(`${file} must be a non-empty JSON array of paths`)
  return pages.map(normalizePage).filter(Boolean)
}

function parseArgs(argv) {
  const args = { preset: 'both', runs: 1, top: 4, saveBaseline: false, failUnder: null, headers: null }
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    const next = () => {
      const value = argv[++i]
      if (value === undefined || value.startsWith('--')) throw new Error(`${key} needs a value`)
      return value
    }
    if (key === '--help' || key === '-h') {
      console.log(HELP)
      process.exit(0)
    } else if (key === '--base') args.base = next().replace(/\/+$/, '')
    else if (key === '--pages') args.pages = next().split(',').map(normalizePage).filter(Boolean)
    else if (key === '--preset') args.preset = next()
    else if (key === '--runs') args.runs = Math.max(1, Math.floor(Number(next())) || 1)
    else if (key === '--top') args.top = Math.max(1, Math.floor(Number(next())) || 4)
    else if (key === '--headers') args.headers = readHeaders(next())
    else if (key === '--fail-under') args.failUnder = parseFailUnder(next())
    else if (key === '--baseline') args.baseline = path.resolve(next())
    else if (key === '--save-baseline') args.saveBaseline = true
    else if (key === '--out') args.out = path.resolve(next())
    else throw new Error(`Unknown argument ${key}\n\n${HELP}`)
  }
  if (!args.base) throw new Error(`--base is required\n\n${HELP}`)
  let url
  try {
    url = new URL(args.base)
  } catch {
    throw new Error(`--base "${args.base}" is not a URL (include the scheme, e.g. http://localhost:3000)`)
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('--base must be an http(s) URL')
  if (!['mobile', 'desktop', 'both'].includes(args.preset)) throw new Error('--preset must be mobile, desktop or both')
  args.pages ??= defaultPages()
  if (!args.pages.length) throw new Error('No pages to measure')
  const host = url.host.replace(/[^\w.-]/g, '_')
  args.baseline ??= path.join(cwd, '.lighthouse', `baseline-${host}.json`)
  args.out ??= path.join(os.tmpdir(), 'lighthouse-audit', 'reports', `${host}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  return args
}

function checkNode() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 18 || (major === 18 && minor < 20)) throw new Error(`Lighthouse ${LH_VERSION} needs Node.js >= 18.20 (found ${process.versions.node})`)
}

// Returns a browser path, or null to let Lighthouse's chrome-launcher look for Chrome itself.
function findBrowser() {
  if (process.env.CHROME_PATH) {
    if (!fs.existsSync(process.env.CHROME_PATH)) throw new Error(`CHROME_PATH does not exist: ${process.env.CHROME_PATH}`)
    return process.env.CHROME_PATH
  }
  const local = process.env.LOCALAPPDATA
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    local && path.join(local, 'Google/Chrome/Application/chrome.exe'),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
  ].filter(Boolean)
  return candidates.find((p) => fs.existsSync(p)) ?? null
}

async function ensureLighthouse() {
  const home = process.env.LH_HOME ?? path.join(os.homedir(), '.cache', 'lighthouse-audit')
  const cli = path.join(home, 'node_modules/lighthouse/cli/index.js')
  if (fs.existsSync(cli)) return cli
  fs.mkdirSync(home, { recursive: true })
  if (!fs.existsSync(path.join(home, 'package.json'))) fs.writeFileSync(path.join(home, 'package.json'), '{"private":true}')
  console.error(`Installing lighthouse@${LH_VERSION} into ${home} (once) ...`)
  const npmArgs = ['install', `lighthouse@${LH_VERSION}`, '--no-audit', '--no-fund', '--prefix', home]
  // npm ships next to node; running its JS entry avoids spawning `npm.cmd` through a shell on Windows.
  const npmCli = [
    path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    path.join(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
  ].find((p) => fs.existsSync(p))
  try {
    if (npmCli) await run(process.execPath, [npmCli, ...npmArgs], { maxBuffer: 1 << 24 })
    else await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', npmArgs, { maxBuffer: 1 << 24, shell: process.platform === 'win32' })
  } catch (error) {
    throw new Error(`Installing Lighthouse failed (behind a corporate proxy set NODE_EXTRA_CA_CERTS): ${String(error.stderr || error.message).trim().split('\n').slice(-3).join(' ')}`)
  }
  if (!fs.existsSync(cli)) throw new Error(`Lighthouse was not found at ${cli} after installing`)
  return cli
}

const slugOf = (p) => p.replace(/^\//, '').replace(/[^\w-]+/g, '_') || 'root'

async function lighthouse(cli, browser, url, preset, file, headers) {
  const chromeFlags = ['--headless=new', '--no-first-run', '--no-default-browser-check']
  // Chrome refuses to start its sandbox as root (Docker, CI containers).
  if (process.getuid?.() === 0) chromeFlags.push('--no-sandbox')
  const args = [cli, url, '--quiet', '--output=json', `--output-path=${file}`, `--only-categories=${CATEGORIES.join(',')}`,
    `--chrome-flags=${chromeFlags.join(' ')}`]
  if (preset === 'desktop') args.push('--preset=desktop')
  if (headers) args.push(`--extra-headers=${headers}`)
  const env = { ...process.env }
  if (browser) env.CHROME_PATH = browser
  await run(process.execPath, args, { env, timeout: RUN_TIMEOUT_MS, maxBuffer: 1 << 26 })
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

const scoreOf = (lhr, cat) => {
  const score = lhr.categories[cat]?.score
  return score === null || score === undefined ? null : Math.round(score * 100)
}

function itemLabel(item) {
  return item.node?.snippet ?? item.url ?? item.source?.url ?? item.label ?? item.reason ?? item.group ?? null
}

// Most audits list table rows; the insight checklists (document-latency-insight) give an object of checks, of which the failed ones matter.
const listItems = (items) => (Array.isArray(items) ? items : Object.values(items ?? {}).filter((check) => check?.value === false))

function summarize(lhr, top) {
  const a = lhr.audits
  const metrics = Object.fromEntries(Object.entries(METRICS).map(([k, id]) => [k, a[id]?.numericValue ?? null]))
  const failing = []
  for (const cat of CATEGORIES) {
    for (const ref of lhr.categories[cat]?.auditRefs ?? []) {
      const audit = a[ref.id]
      if (!audit || audit.score === null || audit.score >= FAIL_THRESHOLD) continue
      if (['informative', 'notApplicable', 'manual'].includes(audit.scoreDisplayMode)) continue
      const items = listItems(audit.details?.items).map(itemLabel).filter(Boolean).slice(0, top)
      failing.push({ category: cat, id: audit.id, title: audit.title, value: audit.displayValue ?? '', weight: ref.weight, items })
    }
  }
  failing.sort((x, y) => y.weight - x.weight)
  const lcpEl = a['largest-contentful-paint-element']?.details?.items ?? []
  const lcp = {
    element: lcpEl[0]?.items?.[0]?.node?.snippet ?? null,
    phases: (lcpEl[1]?.items ?? []).map((p) => `${p.phase} ${Math.round(p.timing)}ms`),
  }
  const shifts = (a['layout-shifts']?.details?.items ?? []).slice(0, top).map((s) => ({ score: s.score ?? 0, node: s.node?.snippet ?? null }))
  const bytes = {
    total: a['total-byte-weight']?.numericValue ?? null,
    script: a['resource-summary']?.details?.items?.find((i) => i.resourceType === 'script')?.transferSize ?? null,
    domSize: a['dom-size']?.numericValue ?? null,
  }
  const scores = Object.fromEntries(CATEGORIES.map((c) => [c, scoreOf(lhr, c)]))
  return { finalUrl: lhr.finalDisplayedUrl ?? lhr.finalUrl ?? null, scores, metrics, lcp, shifts, bytes, failing }
}

// The run whose performance score is the median, as Lighthouse's own computeMedianRun does for repeated runs.
function medianRun(runs) {
  const sorted = [...runs].sort((x, y) => (x.scores.performance ?? 0) - (y.scores.performance ?? 0))
  return sorted[Math.floor(sorted.length / 2)]
}

const fmtScore = (v) => (v === null || v === undefined ? '–' : String(v))
const fmtMs = (v) => (v === null ? '–' : v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${Math.round(v)}ms`)
const fmtCls = (v) => (v === null ? '–' : v.toFixed(3))
const fmtKb = (v) => (v === null ? '–' : `${Math.round(v / 1024)}KB`)
const delta = (now, then, digits = 0) => {
  if (then === undefined || then === null || now === null || now === undefined) return ''
  const d = now - then
  if (Math.abs(d) < 10 ** -digits / 2) return ''
  return ` (${d > 0 ? '+' : ''}${digits ? d.toFixed(digits) : Math.round(d)})`
}
const rel = (p) => {
  const r = path.relative(cwd, p)
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : p
}

function failUnderBreaches(results, thresholds) {
  const breaches = []
  for (const r of results) {
    for (const [cat, min] of Object.entries(thresholds)) {
      const score = r.summary.scores[cat]
      if (score === null || score < min) breaches.push(`${r.preset} ${r.page}: ${cat} ${fmtScore(score)} < ${min}`)
    }
  }
  return breaches
}

function report(args, results, baseline, failed, breaches) {
  const lines = []
  lines.push(`# Lighthouse — ${args.base}`, '')
  lines.push(`${new Date().toISOString()} · Lighthouse ${results[0]?.lhVersion ?? '?'} · ${args.runs} run(s) per page, median by performance`)
  lines.push(baseline ? `Baseline: ${rel(args.baseline)} (${baseline.date})` : 'Baseline: none (pass --save-baseline to store this run)', '')
  lines.push('| preset | page | perf | a11y | bp | seo | FCP | LCP | TBT | CLS | SI | JS | total | DOM |')
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const r of results) {
    const b = baseline?.results?.find((x) => x.preset === r.preset && x.page === r.page)?.summary
    const s = r.summary
    lines.push(`| ${r.preset} | ${r.page} | ${fmtScore(s.scores.performance)}${delta(s.scores.performance, b?.scores.performance)}`
      + ` | ${fmtScore(s.scores.accessibility)}${delta(s.scores.accessibility, b?.scores.accessibility)}`
      + ` | ${fmtScore(s.scores['best-practices'])}${delta(s.scores['best-practices'], b?.scores['best-practices'])}`
      + ` | ${fmtScore(s.scores.seo)}${delta(s.scores.seo, b?.scores.seo)}`
      + ` | ${fmtMs(s.metrics.FCP)} | ${fmtMs(s.metrics.LCP)}${delta(s.metrics.LCP, b?.metrics.LCP)}`
      + ` | ${fmtMs(s.metrics.TBT)}${delta(s.metrics.TBT, b?.metrics.TBT)} | ${fmtCls(s.metrics.CLS)}${delta(s.metrics.CLS, b?.metrics.CLS, 3)}`
      + ` | ${fmtMs(s.metrics.SI)} | ${fmtKb(s.bytes.script)} | ${fmtKb(s.bytes.total)} | ${s.bytes.domSize ?? '–'} |`)
  }
  const redirected = results.filter((r) => r.summary.finalUrl && r.summary.finalUrl.replace(/\/$/, '') !== (args.base + r.page).replace(/\/$/, ''))
  if (redirected.length) {
    lines.push('', 'Redirected (the measured page is the final URL):')
    for (const r of redirected) lines.push(`- ${r.preset} ${r.page} → ${r.summary.finalUrl}`)
  }
  if (failed.length) {
    lines.push('', 'Could not be measured:')
    for (const f of failed) lines.push(`- ${f}`)
  }
  lines.push('', '## Details per page (failing audits: score < 0.9, heaviest first)', '')
  for (const r of results) {
    const s = r.summary
    if (!s.failing.length && !s.shifts.length && !s.lcp.element) continue
    lines.push(`### ${r.preset} ${r.page}`)
    if (s.lcp.element) lines.push(`- **LCP element**: \`${s.lcp.element}\`${s.lcp.phases.length ? ` — ${s.lcp.phases.join(', ')}` : ''}`)
    for (const sh of s.shifts) lines.push(`- **Layout shift** ${sh.score.toFixed(3)}: \`${sh.node ?? '?'}\``)
    for (const f of s.failing) {
      lines.push(`- [${f.category}] **${f.id}** ${f.value}`.trimEnd())
      for (const it of f.items) lines.push(`  - \`${String(it).replace(/`/g, "'").slice(0, 200)}\``)
    }
    lines.push('')
  }
  if (baseline) {
    const gone = []
    const added = []
    for (const r of results) {
      const b = baseline.results?.find((x) => x.preset === r.preset && x.page === r.page)
      if (!b) continue
      const was = new Set(b.summary.failing.map((f) => f.id))
      const now = new Set(r.summary.failing.map((f) => f.id))
      for (const id of was) if (!now.has(id)) gone.push(`${r.preset} ${r.page}: ${id}`)
      for (const id of now) if (!was.has(id)) added.push(`${r.preset} ${r.page}: ${id}`)
    }
    lines.push('## Compared with the baseline', '')
    lines.push(`Fixed since the baseline (${gone.length}):`, ...gone.map((x) => `- ${x}`), '')
    lines.push(`New failures (${added.length}):`, ...added.map((x) => `- ${x}`), '')
  }
  if (breaches) {
    lines.push('## Thresholds (--fail-under)', '')
    lines.push(breaches.length ? `FAILED (${breaches.length}):` : 'All scores meet the thresholds.', ...breaches.map((x) => `- ${x}`), '')
  }
  lines.push(`Raw reports: ${args.out}`)
  return lines.join('\n')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  checkNode()
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:|\/|$)/.test(args.base)) {
    console.error('Note: measure a production build (e.g. `npm run build` + `npm start` / `vite preview`), not a dev server; dev numbers are meaningless.')
  }
  const browser = findBrowser()
  if (!browser) console.error('No browser found in the usual places; letting Lighthouse search (set CHROME_PATH if it fails).')
  const cli = await ensureLighthouse()
  fs.mkdirSync(args.out, { recursive: true })
  const presets = args.preset === 'both' ? ['mobile', 'desktop'] : [args.preset]
  const results = []
  const failed = []
  for (const preset of presets) {
    for (const page of args.pages) {
      const runs = []
      let lhVersion
      let lastError
      for (let i = 0; i < args.runs; i++) {
        const file = path.join(args.out, `${preset}-${slugOf(page)}-${i + 1}.json`)
        try {
          const lhr = await lighthouse(cli, browser, args.base + page, preset, file, args.headers)
          lhVersion = lhr.lighthouseVersion
          if (lhr.runtimeError) {
            lastError = `${lhr.runtimeError.code} ${lhr.runtimeError.message}`
            console.error(`  ${preset} ${page}: ${lastError}`)
            continue
          }
          runs.push(summarize(lhr, args.top))
        } catch (error) {
          lastError = String(error.stderr || error.message).trim().split('\n').pop()
          console.error(`  ${preset} ${page} run ${i + 1} failed: ${lastError}`)
        }
      }
      if (!runs.length) {
        failed.push(`${preset} ${page}: ${lastError ?? 'unknown error'}`)
        continue
      }
      results.push({ preset, page, lhVersion, summary: medianRun(runs) })
      console.error(`done ${preset} ${page}`)
    }
  }
  if (!results.length) throw new Error(`No page could be measured:\n${failed.join('\n')}`)
  const baseline = fs.existsSync(args.baseline) ? JSON.parse(fs.readFileSync(args.baseline, 'utf8')) : null
  const summary = { base: args.base, date: new Date().toISOString().slice(0, 10), lighthouse: results[0].lhVersion, runs: args.runs, results }
  fs.writeFileSync(path.join(args.out, 'summary.json'), JSON.stringify(summary, null, 1))
  const breaches = args.failUnder ? failUnderBreaches(results, args.failUnder) : null
  console.log(report(args, results, baseline, failed, breaches))
  if (args.saveBaseline) {
    if (failed.length) console.error(`Warning: the baseline is saved without ${failed.length} page(s) that could not be measured.`)
    fs.mkdirSync(path.dirname(args.baseline), { recursive: true })
    fs.writeFileSync(args.baseline, JSON.stringify(summary, null, 1) + '\n')
    console.error(`Baseline saved: ${args.baseline}`)
  }
  if (breaches?.length) process.exit(2)
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
