/** Run the installed Desktop harness in an empty home with an in-memory model. */
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'

const desktop = resolve(process.env.DSH_DESKTOP_DIR ?? 'D:/DeepSeekDesktop')
const solo = process.argv[2] === '--solo-one'
if (process.argv.length !== (solo ? 3 : 2)) throw new Error('expected no arguments or --solo-one')
const executable = join(desktop, 'DeepSeek Harness.exe')
if (!existsSync(executable)) throw new Error('Set DSH_DESKTOP_DIR to an installed Desktop directory')
const scratch = resolve(import.meta.dirname, '../../.scratch')
mkdirSync(scratch, { recursive: true })
const cwd = mkdtempSync(join(scratch, 'flash-offline-'))
try {
  if (solo) {
    const { frozenSoloFixture } = await import('../fixtures/flash-compare.ts')
    writeFileSync(join(cwd, 'job.json'), JSON.stringify(frozenSoloFixture(cwd)), { flag: 'wx' })
    // The bundled verifier checks the source files beside import.meta.dirname against the private bank.
    for (const name of ['generate.ts', 'index.ts', 'taskbank.ts']) {
      copyFileSync(join(import.meta.dirname, '../../experiments/mesh/corpus', name), join(cwd, name))
    }
  }
  const probe = join(cwd, 'probe.mjs')
  buildSync({
    entryPoints: [join(import.meta.dirname, 'desktop-flash-offline-probe.mjs')],
    bundle: true, platform: 'node', format: 'esm', target: 'node24', outfile: probe,
  })
  const { PATH, SystemRoot, ComSpec, PATHEXT } = process.env
  const child = spawnSync(executable, [probe], {
    cwd, windowsHide: true, timeout: 45_000, encoding: 'utf8',
    env: {
      PATH, SystemRoot, ComSpec, PATHEXT, ELECTRON_RUN_AS_NODE: '1',
      TEMP: cwd, TMP: cwd, TMPDIR: cwd, HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd,
      XDG_CONFIG_HOME: cwd, XDG_DATA_HOME: cwd, DSH_HOME: join(cwd, 'dsh'), DSH_TELEMETRY_DISABLED: '1',
    },
  })
  const rows = child.stdout?.split(/\r?\n/).filter(line => line.startsWith('FLASH_OFFLINE ')) ?? []
  for (const row of rows) console.log(row)
  if (child.status !== 0 || rows.at(-1) !== 'FLASH_OFFLINE complete') {
    const diagnostic = child.stderr?.match(/(?:AssertionError|SyntaxError|ReferenceError|TypeError|Error)\b[^\n]*/)?.[0]
    console.error(JSON.stringify({ status: 'failed', exit: child.status, code: child.error?.code,
      diagnostic: diagnostic?.slice(0, 145), line: child.stderr?.match(/probe\.mjs:\d+/)?.[0] }))
    process.exitCode = 1
  } else if (solo) {
    const line = rows.find(row => row.startsWith('FLASH_OFFLINE {'))
    const report = JSON.parse(line.slice('FLASH_OFFLINE '.length))
    assert.equal(report.solo?.status, 'read')
    assert.equal(report.solo.cell.arm, 'solo-one')
    assert.equal(report.solo.requests, 1)
    assert.ok(report.solo.readBytes > 0)
    assert.equal(report.solo.usage.inputTokens, 4)
    assert.equal(report.solo.usage.outputTokens, 2)
    assert.equal(report.solo.costMicroUsd, null)
    assert.equal(report.solo.costClaimsAllowed, false)
    assert.equal(report.network, 0)
    assert.equal(report.calls, 1)
  }
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
}
