/** The claims audit is the single source of truth for public claims; guard it. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { readFile, access } from 'node:fs/promises'
import { join } from 'node:path'

interface Claim { id: string; claim: string; status: string; evidence: string[]; note: string }

const STATUSES = new Set(['已验证', '部分验证', '未验证'])

const auditPath = 'docs/specs/greenfield-collaborative-os/claims-audit.md'

function parseAudit(document: string): { schema: string; claims: Claim[] } {
  const match = /```json\n([\s\S]*?)\n```/.exec(document)
  assert.ok(match, 'the audit must embed one JSON block')
  return JSON.parse(match[1]!) as { schema: string; claims: Claim[] }
}

async function audit() {
  return parseAudit(await readFile(auditPath, 'utf8'))
}

test('the claims audit parses identically with LF and CRLF fences', async () => {
  const lines = (await readFile(auditPath, 'utf8')).split(/\r?\n/)
  assert.deepEqual(parseAudit(lines.join('\n')), parseAudit(lines.join('\r\n')))
})

test('every public claim carries a valid status and existing evidence', async () => {
  const { schema, claims } = await audit()
  assert.equal(schema, 'dsh-atn-claims-audit/v1')
  assert.ok(claims.length >= 15, 'the audit must cover the main public claims')
  const ids = claims.map((claim) => claim.id)
  assert.equal(new Set(ids).size, ids.length, 'claim ids are unique')

  for (const claim of claims) {
    assert.match(claim.id, /^C-\d{2}$/, claim.id + ': stable id')
    assert.ok(claim.claim.trim().length > 0, claim.id + ': claim text')
    assert.ok(STATUSES.has(claim.status), claim.id + ': unknown status ' + claim.status)
    assert.ok(claim.evidence.length > 0, claim.id + ': evidence is required')
    for (const path of claim.evidence) {
      await access(join('.', path)).catch(() => assert.fail(claim.id + ': missing evidence ' + path))
    }
    if (claim.status !== '已验证') {
      assert.ok(claim.note.trim().length > 0, claim.id + ': an unverified or partial claim needs a reason')
    }
  }
})

test('the unverified claims are exactly the ones blocked by external inputs', async () => {
  const { claims } = await audit()
  const unverified = claims.filter((claim) => claim.status === '未验证').map((claim) => claim.id).sort()
  assert.deepEqual(unverified, ['C-17', 'C-18', 'C-19'],
    'cost, quality and Better Sidebar activation are the only claims without evidence')
  const partial = claims.filter((claim) => claim.status === '部分验证').map((claim) => claim.id)
  assert.deepEqual(partial, ['C-16'], 'only the control-plane 1000x claim is partial')
})

test('no unverified claim is phrased as an established result', async () => {
  const { claims } = await audit()
  for (const claim of claims.filter((row) => row.status !== '已验证')) {
    assert.match(claim.note, /未|不可|需|仅|待|阻塞|缺/, claim.id + ': the note must state the limitation')
  }
})
