/** Public synthetic tasks. Cases are host-only and never serialized into model materials. */
import { spawnSync } from 'node:child_process'

export interface Unit {
  id: string
  spec: string
  initial: string
  dependency?: 'span'
  cases: [unknown[], unknown][]
}

function feature(id: string, signature: string, spec: string, cases: Unit['cases'], dependency?: 'span'): Unit {
  return { id, spec, initial: 'export function ' + id + signature + ' { throw Error("TODO") }\n', cases, dependency }
}

export const tasks: Unit[][] = [
  [{
    id: 'pair',
    spec: 'Fix pair. Split at the first unescaped = only, preserving spaces and empty sides. ' +
      'Decode backslash-equals and doubled backslash on both sides. Return null for any other escape, ' +
      'a trailing backslash, or no separator.',
    initial: 'export function pair(s:string): [string,string] | null { return s.split("=") as [string,string] }\n',
    cases: [
      [['a=b=c'], ['a', 'b=c']], [['='], ['', '']], [[' a= b '], [' a', ' b ']],
      [['ab\\=c=d\\='], ['ab=c', 'd=']], [['a\\\\=b\\\\'], ['a\\', 'b\\']],
      [['x\\=y'], null], [['a=b\\'], null], [['\\q=x'], null], [['a=b\\z'], null],
    ],
  }],
  [
    feature('ranges', '(xs:number[]):string',
      'Format integers sorted ascending, unique, merging consecutive runs of length >=2 as first..last. ' +
      'Join with commas, no spaces. Empty input returns the empty string.', [
        [[[]], ''], [[[4, 2, 2, 3, 9]], '2..4,9'], [[[-2, -1, 1]], '-2..-1,1'],
        [[[10, 9, 1, 0]], '0..1,9..10'], [[[3, 3, 3]], '3'],
      ]),
    feature('rotate', '(xs:number[], k:number):number[]',
      'Return a new array rotated right by integer k. Negative k rotates left. Empty stays empty.', [
        [[[], 3], []], [[[1, 2, 3], -4], [2, 3, 1]], [[[1, 2], 0], [1, 2]],
        [[[2, 4, 6], 8], [4, 6, 2]], [[[9], -7], [9]],
      ]),
    feature('runs', '(s:string):[string,number][]',
      'Encode adjacent runs of equal Unicode code points as [codePoint,count] pairs in order.', [
        [[''], []], [['aaaba'], [['a', 3], ['b', 1], ['a', 1]]], [['🙂🙂a'], [['🙂', 2], ['a', 1]]],
        [['\n\n'], [['\n', 2]]], [['11 1'], [['1', 2], [' ', 1], ['1', 1]]],
      ]),
    feature('balance', '(xs:number[]):number',
      'Return the first zero-based index where the sums strictly to its left and right match. Return -1 if none.', [
        [[[]], -1], [[[9]], 0], [[[0, 0, 0]], 0], [[[1, 7, 3, 6, 5, 6]], 3],
        [[[2, -1, 1]], 0], [[[1, 2, 4]], -1],
      ]),
  ],
  [
    feature('span', '(s:string):[number,number]',
      'Shared parser for a half-open interval. Input always a valid signed integer pair "start:end", start <= end. ' +
      'Return [start,end] as numbers.', [
        [['0:0'], [0, 0]], [['-5:3'], [-5, 3]], [['10:11'], [10, 11]], [['-8:-3'], [-8, -3]],
      ]),
    feature('width', '(s:string):number',
      'Import and use the named span function from "./span.ts". Return length of the given half-open span.', [
        [['-4:1'], 5], [['3:3'], 0], [['10:42'], 32], [['-9:-6'], 3],
      ], 'span'),
    feature('intersection', '(a:string, b:string):number',
      'Import and use the named span function from "./span.ts" for both inputs. ' +
      'Return the nonnegative intersection length of the two half-open spans.', [
        [['1:3', '3:6'], 0], [['-6:-1', '-4:3'], 3], [['1:8', '2:4'], 2],
        [['10:11', '0:2'], 0], [['2:2', '1:4'], 0],
      ], 'span'),
  ],
  [{
    id: 'shortest',
    spec: 'Fix shortest in O(n) time. Return the minimum length of a NONEMPTY contiguous subarray with sum >= k, ' +
      'or -1 if none. Both xs and k can include zero and negative integers.',
    initial: 'export function shortest(xs:number[], k:number):number {\n' +
      '  let l=0,s=0,b=Infinity\n  for(let r=0;r<xs.length;r++) { s+=xs[r]; ' +
      'while(l<=r && s>=k) { b=Math.min(b,r-l+1); s-=xs[l++] } }\n  return isFinite(b)?b:-1\n}\n',
    cases: [
      [[[], 0], -1], [[[-4, -3], -2], -1], [[[-5, -1, -4], -2], 1], [[[2, -1, 2], 3], 3],
      [[[84, -37, 32, 40, 95], 167], 3], [[[0, 0], 0], 1], [[[-1, 6], 6], 1],
      [[[1, 2], 8], -1], [[[3, -6, 4, -1, 5], 8], 3],
    ],
  }],
]

// A separate, time-bounded Node process reads only the candidate module(s). The VM
// has no Node globals, host callbacks or dynamic imports. Expected answers stay outside.
const verifier = String.raw`
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { createContext, runInContext, SourceTextModule } from 'node:vm'
import { isDeepStrictEqual } from 'node:util'
const {id, dependency, cases} = JSON.parse(readFileSync(0, 'utf8'))
const context = createContext({}, {codeGeneration:{strings:false,wasm:false}})
const load = name => new SourceTextModule(stripTypeScriptTypes(readFileSync(name+'.ts','utf8')), {context})
let linked = false
const module = load(id)
await module.link(path => {
  if (dependency !== 'span' || path !== './span.ts') throw Error()
  linked = true
  return load('span')
})
if (dependency && !linked) throw Error()
await module.evaluate({timeout:500})
context.fn = module.namespace[id]
const failures = []
for(const [index,[args,expected]] of cases.entries()){
  try {
    const value = runInContext('JSON.stringify(fn(...'+JSON.stringify(args)+'))',context,{timeout:250})
    if (isDeepStrictEqual(JSON.parse(value), expected)) continue
  } catch {}
  failures.push(index)
}
process.stdout.write(JSON.stringify(failures))
`

export function checkFile(dir: string, unit: Unit): number[] {
  const { id, dependency, cases } = unit
  const result = spawnSync(process.env.MESH_NODE ?? process.execPath,
    ['--permission', '--allow-fs-read=.', '--experimental-vm-modules', '--input-type=module', '-e', verifier], {
      cwd: dir, windowsHide: true, timeout: 4000, maxBuffer: 16384, encoding: 'utf8',
      env: { SystemRoot: process.env.SystemRoot }, input: JSON.stringify({ id, dependency, cases }),
    })
  if (result.error && (result.error as NodeJS.ErrnoException).code !== 'ETIMEDOUT') throw Error('host-unavailable')
  return result.status === 0 ? JSON.parse(result.stdout) : cases.map((_, i) => i)
}
