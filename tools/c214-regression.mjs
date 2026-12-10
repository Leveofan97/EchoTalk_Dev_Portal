// Run from Dev Portal. No package install, no source modification, no network tests.
import { run } from 'node:test'
import { readdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve, relative, basename } from 'node:path'
import { spawnSync } from 'node:child_process'

const baseline = new Map([
  ['botOAuthFlow.test.mjs', ['start request must contain valid bot-initiated state and safe HTTPS callback']],
  ['documentationOnboarding.test.mjs', [
    'Guide mode does not import heavy Stoplight or Scalar SDKs synchronously',
    'Docs do not present generic OAuth errors as voice error envelope',
    'OAuth local E2E walkthrough is self-contained for external developers',
    'OAuth state documentation matches the server input rule and secure client generation',
  ]],
  ['documentationQuickstartCompleteness.test.mjs', [
    'OAuth errors are documented as the real API error field, not Voice/Media envelope',
    'Security guidance never teaches putting OAuth secrets in browser or logging callback codes',
  ]],
  ['publicOAuthDemo.test.mjs', ['@module:missing-oauth-demo']],
])
const targetNames = ['sessionLifecycle.test.mjs', 'passwordLoginFlow.test.mjs', 'httpClient.test.mjs', 'appIcons.test.mjs']
const root = process.cwd()
if (JSON.parse(readFileSync('package.json', 'utf8')).name !== 'echotalk-dev-portal') throw new Error('Run in echotalk-dev-portal')
const testOnly = process.argv.includes('--tests-only')
const report = { stage: 'C2.1.4', time: new Date().toISOString(), checks: [], knownFailures: [], unexpectedFailures: [], browser: 'NOT_RUN' }
function check(name, ok, extra = {}) {
  report.checks.push({ name, status: ok ? 'PASS' : 'FAIL', ...extra })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
}
function classify(file, name, err) {
  if (file === 'publicOAuthDemo.test.mjs' && name.replaceAll('\\', '/').endsWith('tests/publicOAuthDemo.test.mjs') &&
      err?.code === 'ERR_TEST_FAILURE' && !existsSync('public/examples/oauth-demo/main.go')) {
    // The test module cannot load the missing published Go example. Confirm the
    // exact error using a separate subprocess, not just the missing file.
    const p = spawnSync(process.execPath, ['--experimental-strip-types', '--test', 'tests/publicOAuthDemo.test.mjs'], { encoding: 'utf8', timeout: 30000 })
    const text = `${p.stdout ?? ''}\n${p.stderr ?? ''}`.replaceAll('\\\\', '/').replaceAll('\\', '/')
    if (p.status === 1 && /ENOENT: no such file or directory, open '[^'\n]*public\/examples\/oauth-demo\/main\.go'/.test(text)) return '@module:missing-oauth-demo'
  }
  const cause = err?.cause ?? err
  if (cause?.code !== 'ERR_ASSERTION') return null
  if (file === 'botOAuthFlow.test.mjs' && cause.operator === 'deepStrictEqual' && cause.actual === null &&
      cause.expected?.redirectUri === 'https://bot.example.com/oauth/callback?tenant=22' &&
      cause.expected?.state === 'e4A_H2cXqNwghB9WQp17iz7N_bfF4m3e') return name
  const signatures = new Map([
    ['Guide mode does not import heavy Stoplight or Scalar SDKs synchronously', String.raw`/defineAsyncComponent\(\(\) => import\('@\/components\/docs\/StoplightReference'\)\)/`],
    ['Docs do not present generic OAuth errors as voice error envelope', '/Ответы OAuth и Dev Portal могут иметь другой формат/'],
    ['OAuth local E2E walkthrough is self-contained for external developers', String.raw`/доступ к\s*исходникам EchoTalk не требуется/`],
    ['OAuth state documentation matches the server input rule and secure client generation', '/при отзыве установки оба токена|При отзыве установки оба токена/'],
    ['OAuth errors are documented as the real API error field, not Voice/Media envelope', '/refresh token у бота уже истёк/'],
    ['Security guidance never teaches putting OAuth secrets in browser or logging callback codes', '/не следует записывать целиком в access-логи/'],
  ])
  if (cause.operator === 'match' && signatures.get(name) === String(cause.expected)) return name
  return null
}
async function suite(name, files, allowBaseline, expectedMinimum) {
  const failures = []
  let counts = null
  const stderrCodes = new Map()
  for await (const event of run({ files: files.map(f => resolve('tests', f)), concurrency: 1, timeout: 60000 })) {
    const d = event.data
    if (event.type === 'test:stderr') {
      // A child failing before test registration only emits its real cause to
      // stderr. Keep fixed error categories, never entire stack traces/bodies.
      const file = basename(d.file ?? '')
      const codes = stderrCodes.get(file) ?? new Set()
      const matches = String(d.message ?? '').match(/\b(?:ERR_[A-Z0-9_]{2,64}|ENOENT|EACCES|EPERM|SyntaxError|TypeError|ReferenceError|RangeError)\b/g) ?? []
      for (const code of matches) if (codes.size < 8) codes.add(code)
      stderrCodes.set(file, codes)
    }
    if (event.type === 'test:fail') {
      const file = basename(d.file ?? '')
      const key = allowBaseline ? classify(file, d.name, d.details?.error) : null
      const known = key !== null && baseline.get(file)?.includes(key) && !failures.some(f => f.file === file && f.key === key)
      failures.push({ file, name: d.name.replaceAll('\\', '/').split('/').pop(), key, known: !!known })
    }
    if (event.type === 'test:summary' && !d.file) counts = d.counts
  }
  // stderr may arrive after test:fail; attach diagnostics after consuming all events.
  for (const f of failures) {
    if (!f.known) f.diagnostics = [...(stderrCodes.get(f.file) ?? [])]
  }
  const unexpected = failures.filter(f => !f.known)
  const known = failures.filter(f => f.known)
  const ok = counts && counts.tests >= expectedMinimum && counts.failed === failures.length && counts.passed + counts.failed === counts.tests &&
    counts.skipped === 0 && counts.todo === 0 && counts.cancelled === 0 && unexpected.length === 0
  check(name, !!ok, { counts, knownFailures: known.length, unexpectedFailures: unexpected.length })
  for (const f of failures) {
    console.log(`${f.known ? 'KNOWN FAIL' : 'UNEXPECTED FAIL'} ${f.file}: ${f.key ?? f.name}`)
    if (!f.known && f.diagnostics.length) console.log(`  ERROR CATEGORIES: ${f.diagnostics.join(', ')}`)
  }
  report.knownFailures.push(...known)
  report.unexpectedFailures.push(...unexpected)
  if (counts) console.log(`${counts.passed} PASS / ${counts.failed} FAIL / ${counts.skipped} SKIP / ${counts.cancelled} CANCELLED`)
}
await suite('targeted C2.1.1–3', targetNames, false, 67)
await suite('full regression (C1 baseline allowed only by name)', readdirSync('tests').filter(f => f.endsWith('.test.mjs')).sort(), true, 148)
if (!testOnly) {
  // Use locally installed bins; do not use npm exec/npx (which could download).
  for (const [name, bin, args] of [
    ['project typecheck', 'vue-tsc', ['--build']],
    ['oxlint (read only)', 'oxlint', ['.']],
    ['eslint (read only)', 'eslint', ['.']],
    ['production build', 'vite', ['build']],
  ]) {
    const isWin = process.platform === 'win32'
    const localBin = resolve('node_modules/.bin', bin + (isWin ? '.cmd' : ''))
    if (!existsSync(localBin)) { check(name, false, { reason: 'missing local dependency' }); continue }
    // Fixed command/args only. cmd resolves the local .cmd shim; no user input.
    const p = spawnSync(isWin ? 'cmd.exe' : localBin, isWin ? ['/d', '/s', '/c', `""${localBin}" ${args.join(' ')}"`] : args,
      { stdio: 'inherit', timeout: 300000, windowsHide: true, windowsVerbatimArguments: isWin })
    check(name, p.status === 0, { exit: p.status })
  }
}
report.status = report.checks.every(c => c.status === 'PASS') ? (testOnly ? 'TARGETED_ONLY' : 'LOCAL_GATE_PASS') : 'FAIL'
const output = resolve(`c214-regression-${Date.now()}.json`)
writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
console.log(`REPORT ${relative(root, output)} | ${report.status} | browser NOT_RUN`)
process.exitCode = report.status === 'FAIL' ? 1 : 0
