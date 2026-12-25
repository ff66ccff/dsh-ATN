/** Group-sequential gate: error control, futility savings and determinism. */
import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  criticalGains, decideSequential, expectedStop, planSequential, signTestPValue,
} from '../../../experiments/sequential-plan.ts'

test('the exact sign test matches known tails', () => {
  assert.equal(signTestPValue(0, 0), 1)
  assert.equal(signTestPValue(0, 1), 1)
  assert.equal(signTestPValue(1, 0), 0.5)
  assert.equal(signTestPValue(2, 0), 0.25)
  assert.equal(signTestPValue(5, 0), 1 / 32)
  assert.ok(Math.abs(signTestPValue(7, 1) - (1 + 8) / 256) < 1e-12)
  assert.throws(() => signTestPValue(-1, 0), /non-negative/)
})

test('critical gains decrease as alpha loosens and rise with losses', () => {
  const strict = criticalGains(0, 0.025)
  const loose = criticalGains(0, 0.05)
  assert.ok(loose <= strict, 'a looser alpha needs no more wins')
  assert.ok(criticalGains(3, 0.025) >= strict, 'observed losses need more wins')
})

test('a two-look plan splits alpha and stops early on a strong lead', () => {
  const plan = planSequential({ maxPairs: 16, looks: [8, 16], alpha: 0.05 })
  assert.deepEqual(plan.looks.map((look) => look.pairs), [8, 16])
  assert.ok(Math.abs(plan.looks[0]!.alpha - 0.025) < 1e-12)
  assert.equal(decideSequential(plan, 8, 8, 0), 'stop-superior')
  assert.equal(decideSequential(plan, 8, 4, 4), 'stop-futility',
    'four wins and four losses cannot reach the boundary even with a perfect remainder')
  assert.equal(decideSequential(plan, 8, 0, 8), 'stop-futility')
})

test('type-I error over every path stays within alpha', () => {
  for (const [discordance, effect] of [[0.3, 0], [0.5, 0], [0.8, 0]] as const) {
    const plan = planSequential({ maxPairs: 16, looks: [8, 16], alpha: 0.05 })
    const result = expectedStop(plan, discordance, effect)
    assert.ok(result.power <= 0.05 + 1e-9, 'power under the null must not exceed alpha: ' + result.power)
  }
})

test('the design reaches useful power and saves pairs under a real effect', () => {
  const plan = planSequential({ maxPairs: 64, looks: [32, 64], alpha: 0.05 })
  const alternative = expectedStop(plan, 0.5, 0.3)
  assert.ok(alternative.power > 0.7, 'power under the alternative: ' + alternative.power)
  assert.ok(alternative.expectedPairs < plan.maxPairs, 'early stopping must save pairs: ' + alternative.expectedPairs)
  const nullCase = expectedStop(plan, 0.5, 0)
  assert.ok(nullCase.expectedPairs < plan.maxPairs, 'futility also saves pairs under the null: ' + nullCase.expectedPairs)
  assert.ok(nullCase.futility > 0)
})

test('plans reject malformed designs instead of guessing', () => {
  assert.throws(() => planSequential({ maxPairs: 1 }), /at least two/)
  assert.throws(() => planSequential({ maxPairs: 16, looks: [8] }), /last look must equal maxPairs/)
  assert.throws(() => planSequential({ maxPairs: 16, looks: [8, 8, 16] }), /distinct/)
  assert.throws(() => planSequential({ maxPairs: 16, looks: [0, 16] }), /within maxPairs/)
  assert.throws(() => decideSequential(planSequential({ maxPairs: 16, looks: [8, 16] }), 4, 1, 0), /planned look/)
})

test('the same inputs always produce the same plan and decisions', () => {
  const first = planSequential({ maxPairs: 24, looks: [8, 16, 24], alpha: 0.05 })
  const second = planSequential({ maxPairs: 24, looks: [8, 16, 24], alpha: 0.05 })
  assert.deepEqual(first, second)
  assert.deepEqual(expectedStop(first, 0.4, 0.2), expectedStop(second, 0.4, 0.2))
})
