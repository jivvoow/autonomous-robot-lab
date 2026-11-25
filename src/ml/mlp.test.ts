import { describe, expect, it } from 'vitest'
import logregJson from '../../models/policy-logreg-v1.json?raw'
import logregParityJson from '../../models/policy-logreg-v1.parity.json?raw'
import mlpJson from '../../models/policy-mlp-v1.json?raw'
import mlpParityJson from '../../models/policy-mlp-v1.parity.json?raw'
import { loadPolicyModel, ModelFormatError, predictLogits, predictProba, softmax } from './mlp'
import type { ParityFixture } from './modelFormat'
import { FEATURE_LENGTH } from './schema'

const PARITY_TOLERANCE = 1e-6

function parityMaxDiff(modelText: string, parityText: string): { maxDiff: number; rows: number } {
  const model = loadPolicyModel(JSON.parse(modelText))
  const fixture = JSON.parse(parityText) as ParityFixture
  expect(fixture.model_id).toBe(model.modelId)
  let maxDiff = 0
  fixture.inputs.forEach((input, i) => {
    const p = predictProba(model, input)
    p.forEach((v, a) => (maxDiff = Math.max(maxDiff, Math.abs(v - fixture.probabilities[i][a]))))
  })
  return { maxDiff, rows: fixture.inputs.length }
}

function tinyModel(overrides: Record<string, unknown> = {}) {
  const base = JSON.parse(logregJson) as Record<string, unknown>
  return { ...base, ...overrides }
}

describe('loadPolicyModel / forward pass', () => {
  it.each([
    ['policy-mlp-v1', mlpJson, mlpParityJson],
    ['policy-logreg-v1', logregJson, logregParityJson],
  ])('%s matches the Python parity fixture within 1e-6', (_, modelText, parityText) => {
    const { maxDiff, rows } = parityMaxDiff(modelText, parityText)
    expect(rows).toBe(64)
    expect(maxDiff).toBeLessThanOrEqual(PARITY_TOLERANCE)
  })

  it('probabilities sum to 1 and follow the logits order', () => {
    const model = loadPolicyModel(JSON.parse(mlpJson))
    const x = new Array<number>(FEATURE_LENGTH).fill(0)
    const logits = predictLogits(model, x)
    const p = predictProba(model, x)
    expect(p.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 12)
    expect(p.indexOf(Math.max(...p))).toBe(logits.indexOf(Math.max(...logits)))
  })

  it('softmax is stable for large logits', () => {
    const p = softmax([1000, 1000, -1000])
    expect(p[0]).toBeCloseTo(0.5, 12)
    expect(p[2]).toBe(0)
  })

  it('rejects malformed models', () => {
    const expectError = (json: unknown, pattern: RegExp) => expect(() => loadPolicyModel(json)).toThrow(pattern)
    expectError(null, /JSON object/)
    expectError(tinyModel({ format: 'other@1' }), /format/)
    expectError(tinyModel({ feature_version: 'local-window-7@1' }), /feature_version/)
    expectError(tinyModel({ input_length: 126 }), /input_length/)
    expectError(tinyModel({ actions: ['SE', 'E', 'S', 'SW', 'W', 'NW', 'N', 'NE'] }), /actions/)
    const base = tinyModel()
    const layer = (base.layers as { weights: number[][]; bias: number[]; activation: string }[])[0]
    expectError(tinyModel({ layers: [{ ...layer, weights: layer.weights.slice(0, 7) }] }), /outputs/)
    expectError(tinyModel({ layers: [{ ...layer, weights: layer.weights.map((r) => r.slice(1)) }] }), /length 126/)
    expectError(tinyModel({ layers: [{ ...layer, bias: layer.bias.slice(1) }] }), /bias/)
    expectError(tinyModel({ layers: [{ ...layer, activation: 'relu' }] }), /identity/)
    expectError(tinyModel({ layers: [] }), /non-empty/)
    const scaler = base.scaler as { mean: number[]; scale: number[] }
    expectError(tinyModel({ scaler: { ...scaler, scale: scaler.scale.map(() => 0) } }), /contains 0/)
    expectError(tinyModel({ scaler: { ...scaler, mean: scaler.mean.slice(1) } }), /scaler.mean/)
    expect(() => loadPolicyModel(tinyModel({ format: 'x' }))).toThrow(ModelFormatError)
  })

  it('rejects a feature vector of the wrong length', () => {
    const model = loadPolicyModel(JSON.parse(logregJson))
    expect(() => predictLogits(model, [0, 1])).toThrow(RangeError)
  })
})
