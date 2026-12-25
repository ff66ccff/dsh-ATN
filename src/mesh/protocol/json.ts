import { types } from 'node:util'

// Available on the supported Node runtime, absent from TypeScript's ES2023 lib.
const { isRawJSON } = JSON as JSON & { isRawJSON(value: unknown): boolean }

export const protocolCodes = [
  'invalid-input', 'duplicate-key', 'unsupported-version', 'invalid-signature',
  'actor-mismatch', 'grant-denied', 'evidence-not-owned', 'invalid-range',
  'invalid-transition', 'operation-conflict', 'host-unavailable',
] as const
export type ProtocolCode = typeof protocolCodes[number]

export class ProtocolError extends Error {
  constructor(readonly code: ProtocolCode) {
    super(code)
    this.name = 'ProtocolError'
  }
}

export function reject(code: ProtocolCode = 'invalid-input'): never {
  throw new ProtocolError(code)
}

// v1 has no fractional numbers, non-JSON values, impure accessors or implicit conversions.
export function canonicalJson(value: unknown): string {
  function encode(item: unknown, depth: number): string {
    if (depth > 32) reject()
    if (item === null || typeof item === 'boolean') return JSON.stringify(item)
    if (typeof item === 'string' && !/[\uD800-\uDFFF]/u.test(item)) return JSON.stringify(item)
    if (typeof item === 'number' && Number.isSafeInteger(item) && !Object.is(item, -0)) return String(item)
    if (typeof item !== 'object' || item === null || types.isProxy(item) || isRawJSON(item)) reject()

    const array = Array.isArray(item)
    const proto = Object.getPrototypeOf(item)
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) reject()
    if ('toJSON' in item) reject()
    const keys = Object.keys(item)
    if (Reflect.ownKeys(item).length !== keys.length + (array ? 1 : 0)) reject()
    if (array && keys.length !== item.length) reject()
    if (!array) keys.sort()
    const fields = keys.map((key, i) => {
      const property = Object.getOwnPropertyDescriptor(item, key)
      if (!property || !Object.hasOwn(property, 'value') || (array && key !== String(i))) reject()
      const content = encode(property.value, depth + 1)
      return array ? content : encode(key, depth + 1) + ':' + content
    })
    return array ? '[' + fields.join(',') + ']' : '{' + fields.join(',') + '}'
  }
  return encode(value, 0)
}

// Schema validators can read inherited properties, even on JSON.parse results.
// Keep records prototype-free until both validation and authorization finish.
function isolate(value: unknown, depth = 0): unknown {
  if (depth > 32) reject()
  if (!value || typeof value !== 'object') return value
  if ('toJSON' in value) reject()
  if (!Array.isArray(value)) Object.setPrototypeOf(value, null)
  for (const [key, item] of Object.entries(value)) {
    // A setter on an ordinary schema output could consume a verified field.
    if (Object.hasOwn(Object.prototype, key)) reject()
    isolate(item, depth + 1)
  }
  return value
}

export function dataCopy(value: unknown): unknown {
  return isolate(JSON.parse(canonicalJson(value)))
}

export function parseJson(raw: string): unknown {
  if (typeof raw !== 'string') reject()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    reject()
  }

  // JSON.parse checks syntax, but loses duplicate names and rounds numeric tokens.
  // Scan complete string tokens (also values) so braces and colons inside text are inert.
  const objects: Set<string>[] = []
  for (const [token, colon] of raw.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]|-?[\d][\d.eE+-]*/g)) {
    if (token === '{') objects.push(new Set())
    else if (token === '}') objects.pop()
    else if (colon) {
      const name: string = JSON.parse(token.slice(0, -colon.length))
      const names = objects.at(-1)!
      if (names.has(name)) reject('duplicate-key')
      names.add(name)
    } else if (!token.startsWith('"') && (!/^-?\d+$/.test(token) || token === '-0')) reject()
  }
  return isolate(parsed)
}
