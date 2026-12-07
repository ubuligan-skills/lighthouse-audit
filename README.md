# lighthouse-audit

![lighthouse-audit: an agent skill for Lighthouse performance, SEO and accessibility audits](assets/banner.jpg)

An agent skill that measures any website with Google Lighthouse and turns the result into an actionable Markdown
report: scores, Core Web Vitals, the LCP element and its phases, layout-shift culprits, failing audits ranked by
weight, and a diff against a saved baseline ("fixed" / "new failures").

Works with any frontend stack (Next.js, Vite, React, Vue, Nuxt, SvelteKit, Astro, Angular, static sites) and with
any agent that supports skills (Claude Code, Cursor, Codex, and others).

## Install

```bash
npx skills add ubuligan-skills/lighthouse-audit
```

Then ask your agent things like:

- "How fast is our homepage on mobile?"
- "Run a Lighthouse audit on staging for /, /pricing and /blog."
- "Save a Lighthouse baseline, then check whether my image changes improved LCP."

## Requirements

- Node.js >= 18.20
- Chrome, Chromium or Edge installed locally (or `CHROME_PATH` pointing to one)

Lighthouse itself is **not** added to your project: on first use it is installed once into
`~/.cache/lighthouse-audit` (override with `LH_HOME`).

## Run the script directly

```bash
node skills/lighthouse-audit/scripts/audit.mjs --base http://localhost:3000
node skills/lighthouse-audit/scripts/audit.mjs --base https://staging.example.com --pages .,pricing,blog --preset mobile --runs 3
node skills/lighthouse-audit/scripts/audit.mjs --base https://staging.example.com --fail-under perf=80,a11y=90 --save-baseline
```

| Option | Meaning |
|---|---|
| `--base <url>` | Site origin (required) |
| `--pages <a,b>` | Paths to measure. Default: `.lighthouse/pages.json`, else `/` |
| `--preset` | `mobile`, `desktop` or `both` (default) |
| `--runs <n>` | Runs per page; the median by performance score is reported |
| `--headers <json\|file>` | Extra HTTP headers (Cookie / Authorization) for pages behind a login |
| `--fail-under <list>` | Exit code 2 when a score is below a threshold, e.g. `perf=80,a11y=90,bp=90,seo=90` |
| `--baseline <file>` | Baseline file (default `.lighthouse/baseline-<host>.json`) |
| `--save-baseline` | Store this run as the baseline |
| `--out <dir>` | Folder for the raw Lighthouse JSON |
| `--top <n>` | Offending elements listed per audit (default 4) |

Run it from your project root: `.lighthouse/pages.json` and the baseline are read from and written to the current
directory. See [`skills/lighthouse-audit/examples/pages.json`](skills/lighthouse-audit/examples/pages.json) for the
pages file format.

## Example output

```markdown
| preset | page | perf | a11y | bp | seo | FCP | LCP | TBT | CLS | SI | JS | total | DOM |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| mobile | / | 78 (+12) | 95 | 100 | 92 | 1.8s | 3.1s (-1800) | 210ms | 0.020 | 2.9s | 412KB | 1290KB | 845 |

### mobile /
- **LCP element**: `<img class="hero" src="/hero.jpg">` — TTFB 320ms, Load Delay 900ms, Load Time 1400ms, Render Delay 480ms
- **Layout shift** 0.018: `<div class="cookie-banner">`
- [performance] **unused-javascript** Est savings of 180 KiB
  - `https://example.com/_next/static/chunks/vendor.js`

## Compared with the baseline
Fixed since the baseline (1):
- mobile /: image-alt
New failures (0):
```

## License

[MIT](LICENSE)
