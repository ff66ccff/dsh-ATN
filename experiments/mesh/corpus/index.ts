import { isDeepStrictEqual } from 'node:util'
import { register, type Fixture, type Ref } from './generate.ts'

export { generate, register, type Fixture, type Ref } from './generate.ts'

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// Only parallel answers have unordered arrays. Consume each expected element
// once so a duplicated report cannot cover an omitted source.
function sameUnordered(value: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    if (!Array.isArray(value) || value.length !== expected.length) return false
    const remaining = [...expected]
    for (const item of value) {
      const i = remaining.findIndex(entry => sameUnordered(item, entry))
      if (i < 0) return false
      remaining.splice(i, 1)
    }
    return true
  }
  if (!record(expected)) return value === expected
  return record(value) && Object.keys(value).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, entry]) => Object.hasOwn(value, key) && sameUnordered(value[key], entry))
}

function evidence(fixture: Fixture) {
  switch (fixture.family) {
    case 'serial': return fixture.oracle.sources
    case 'parallel': return fixture.oracle.changes.flatMap(c => c.sources.flatMap(s => s.reports))
    case 'counterexample': return [fixture.oracle.supersedes, fixture.oracle.source]
  }
}

// Host only. Pass the participant the brief and successful read/update results.
// Never accept a participant-supplied transcript, clock, digest or receipt.
export function start(input: Fixture, registeredSha256: string, admitRead?: (bytes: number) => boolean) {
  const fixture = structuredClone(input)
  if (register(fixture).sha256 !== registeredSha256) throw new Error('Fixture SHA-256 mismatch')

  const available: Ref[] = [...fixture.brief.index]
  const delivered: Ref[] = []
  const hasRead = (ref: Ref) => delivered.some(r => isDeepStrictEqual(r, ref))
  let injected = false, closed = false
  let correct = false, discovered = false

  function checkOpen() {
    if (closed) throw new Error('Trial closed')
  }

  function read(request: unknown) {
    checkOpen()
    if (!available.some(ref => isDeepStrictEqual(ref, request))) return null
    const material = fixture.materials.find(m => isDeepStrictEqual(m.ref, request))
    if (!material) return null
    // Charge only accessible bodies, before unlocking links or recording evidence.
    if (admitRead && !admitRead(Buffer.byteLength(JSON.stringify(material.body)))) return null
    if (!hasRead(material.ref)) {
      delivered.push(material.ref)
      if ('next' in material.body && material.body.next) available.push(material.body.next)
    }
    return structuredClone(material.body)
  }

  function inject(atMs: number, version: string) {
    checkOpen()
    const event = fixture.injection
    if (!event || injected || atMs !== event.atMs || version !== event.version) return null
    injected = true
    available.push(...event.index)
    return { index: structuredClone(event.index) }
  }

  // Score immediately, without returning feedback. A later read cannot back a
  // previous submission, and a later submission replaces the entire answer.
  function submit(answer: unknown) {
    checkOpen()
    correct = evidence(fixture).every(hasRead) && (fixture.family === 'parallel'
      ? sameUnordered(answer, fixture.oracle)
      : isDeepStrictEqual(answer, fixture.oracle))
    if (fixture.family === 'counterexample') {
      discovered = hasRead(fixture.oracle.source) && record(answer) &&
        isDeepStrictEqual(answer.source, fixture.oracle.source) && answer.mounted === false
    }
  }

  function finish() {
    checkOpen()
    closed = true
    const outcome = correct ? 'success' as const : 'failure' as const
    if (fixture.family !== 'counterexample') return { outcome }
    return {
      outcome: injected ? outcome : 'missing' as const,
      received: hasRead(fixture.oracle.source), discovered, corrected: correct,
    }
  }

  return { brief: structuredClone(fixture.brief), read, inject, submit, finish }
}

if (import.meta.main) {
  const { main } = await import('./taskbank.ts')
  main()
}
