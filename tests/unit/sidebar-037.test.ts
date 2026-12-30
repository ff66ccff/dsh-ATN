/** Opt-in checks against a real checkout or an unpacked npm release. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const directory = process.env.SIDEBAR_PACKAGE_DIR
const native = { skip: directory ? false : 'set SIDEBAR_PACKAGE_DIR to a real dsh-better-sidebar@0.37.0 package' }

function verify(script: string) {
  const result = spawnSync(process.execPath, ['scripts/verify-sidebar-' + script + '.mjs'], {
    cwd: new URL('../../', import.meta.url), encoding: 'utf8',
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

test('SIDEBAR-037: public service declarations and registration agree with the consumer', native, () => {
  const manifest = JSON.parse(readFileSync(resolve(directory!, 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'dsh-better-sidebar')
  assert.equal(manifest.version, '0.37.0')
  assert.equal(manifest.engines.dsh, '>=0.4.0-rc.1 <0.5.0')
  assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-agent'], '^0.4.0-rc.1')
  assert.deepEqual(manifest.exports['./client/service'], {
    types: './lib/types/client/service.d.ts', default: './lib/client.js',
  })
  const report = JSON.parse(verify('contract'))
  assert.equal(report.version, manifest.version)
  assert.equal(report.consumerDescriptorAssignableToPublished, true)
  assert.equal(report.consumerPropsAcceptPublishedProps, true)
  assert.equal(report.consumerRegistrationCompatible, true)
  assert.equal(report.availableSignatureChecked, true)
  assert.match(report.declarationBasis, /^(published|compiled-upstream-source)$/)
})

test('SIDEBAR-037: real service notifies on gated Mesh registration, disposal and remount', native, () => {
  const output = verify('registry')
  const line = output.split(/\r?\n/).find(value => value.startsWith('SIDEBAR_REAL_REGISTRY '))
  assert.ok(line, output)
  const report = JSON.parse(line.slice('SIDEBAR_REAL_REGISTRY '.length))
  assert.equal(report.version, '0.37.0')
  assert.deepEqual(report.tabIds.sort(), ['atn-network', 'cce-mesh', 'dsh-atn:mesh', 'dsh-atn:mesh-v3', 'vaf-control-plane'])
  for (const flag of ['registered', 'duplicateRejected', 'disposed', 'remounted', 'presetGating', 'mixedSessions', 'registryNotifications']) {
    assert.equal(report[flag], true, flag)
  }
  assert.equal(report.rpcCalls, 0)
  assert.equal(report.modelCalls, 0)
  assert.equal(report.hostActivation, 'not-tested-by-this-check')
})
