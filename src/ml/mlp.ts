import { MODEL_FORMAT, type PolicyModel } from './modelFormat'
import { ACTIONS, FEATURE_LENGTH, FEATURE_VERSION } from './schema'

/*
 * TypeScript forward pass for robot-lab-policy@1 models (src/ml/modelFormat.ts). Pure TS, no
 * runtime ML dependency, so the Node evaluator and (later) the browser share it.
 *
 * Float64 throughout, in the order the contract states: x = (x − mean) / scale, then for each
 * layer x = activation(W·x + b) with a plain left-to-right dot product. Weights are converted to
 * Float64Array once at load; a malformed model is rejected with ModelFormatError before use.
 */

export class ModelFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ModelFormatError'
  }
}

interface CompiledLayer {
  readonly inSize: number
  readonly outSize: number
  /** outSize × inSize, row-major. */
  readonly weights: Float64Array
  readonly bias: Float64Array
  readonly relu: boolean
}

/** A validated model with its weights pre-converted for the forward pass. */
export interface LoadedPolicyModel {
  readonly source: PolicyModel
  readonly modelId: string
  readonly inputLength: number
  readonly scalerMean: Float64Array | null
  readonly scalerScale: Float64Array | null
  readonly layers: readonly CompiledLayer[]
}

function fail(message: string): never {
  throw new ModelFormatError(message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteVector(value: unknown, length: number, what: string): Float64Array {
  if (!Array.isArray(value)) fail(`${what} must be an array`)
  if (value.length !== length) fail(`${what} has length ${value.length}, expected ${length}`)
  const out = new Float64Array(length)
  for (let i = 0; i < length; i++) {
    const v: unknown = value[i]
    if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${what}[${i}] is not a finite number`)
    out[i] = v
  }
  return out
}

/** Validates a parsed model JSON (format, feature version, action order, shapes) and compiles it. */
export function loadPolicyModel(json: unknown): LoadedPolicyModel {
  if (!isRecord(json)) fail('model must be a JSON object')
  if (json.format !== MODEL_FORMAT) fail(`format must be "${MODEL_FORMAT}", got ${JSON.stringify(json.format)}`)
  if (typeof json.model_id !== 'string' || json.model_id === '') fail('model_id must be a non-empty string')
  if (typeof json.model_type !== 'string') fail('model_type must be a string')
  if (json.feature_version !== FEATURE_VERSION) {
    fail(`feature_version ${JSON.stringify(json.feature_version)} does not match this code's ${FEATURE_VERSION}`)
  }
  if (json.input_length !== FEATURE_LENGTH) fail(`input_length must be ${FEATURE_LENGTH}, got ${JSON.stringify(json.input_length)}`)
  const names = ACTIONS.map((a) => a.name)
  if (!Array.isArray(json.actions) || json.actions.length !== names.length || json.actions.some((a, i) => a !== names[i])) {
    fail(`actions must be ${JSON.stringify(names)} in that order`)
  }
  if (!isRecord(json.training)) fail('training must be an object')
  if (!isRecord(json.metrics)) fail('metrics must be an object')

  let scalerMean: Float64Array | null = null
  let scalerScale: Float64Array | null = null
  if (json.scaler !== null) {
    if (!isRecord(json.scaler)) fail('scaler must be an object or null')
    scalerMean = finiteVector(json.scaler.mean, FEATURE_LENGTH, 'scaler.mean')
    scalerScale = finiteVector(json.scaler.scale, FEATURE_LENGTH, 'scaler.scale')
    if (scalerScale.some((s) => s === 0)) fail('scaler.scale contains 0')
  }

  if (!Array.isArray(json.layers) || json.layers.length === 0) fail('layers must be a non-empty array')
  const layers: CompiledLayer[] = []
  let inSize = FEATURE_LENGTH
  json.layers.forEach((layer: unknown, l: number) => {
    const what = `layers[${l}]`
    if (!isRecord(layer)) fail(`${what} must be an object`)
    const last = l === (json.layers as unknown[]).length - 1
    if (layer.activation !== 'relu' && layer.activation !== 'identity') fail(`${what}.activation must be "relu" or "identity"`)
    if (last && layer.activation !== 'identity') fail(`${what} is the output layer and must use "identity"`)
    if (!Array.isArray(layer.weights) || layer.weights.length === 0) fail(`${what}.weights must be a non-empty out × in array`)
    const outSize = layer.weights.length
    if (last && outSize !== ACTIONS.length) fail(`${what} has ${outSize} outputs, expected ${ACTIONS.length} actions`)
    const weights = new Float64Array(outSize * inSize)
    layer.weights.forEach((row: unknown, o: number) => weights.set(finiteVector(row, inSize, `${what}.weights[${o}]`), o * inSize))
    const bias = finiteVector(layer.bias, outSize, `${what}.bias`)
    layers.push({ inSize, outSize, weights, bias, relu: layer.activation === 'relu' })
    inSize = outSize
  })

  return { source: json as unknown as PolicyModel, modelId: json.model_id, inputLength: FEATURE_LENGTH, scalerMean, scalerScale, layers }
}

/** Raw output-layer values (one per action, ACTIONS order). */
export function predictLogits(model: LoadedPolicyModel, features: ArrayLike<number>): Float64Array {
  if (features.length !== model.inputLength) throw new RangeError(`features must have length ${model.inputLength}, got ${features.length}`)
  let x = new Float64Array(model.inputLength)
  const { scalerMean, scalerScale } = model
  for (let i = 0; i < x.length; i++) x[i] = scalerMean === null || scalerScale === null ? features[i] : (features[i] - scalerMean[i]) / scalerScale[i]
  for (const layer of model.layers) {
    const { inSize, outSize, weights, bias, relu } = layer
    const y = new Float64Array(outSize)
    for (let o = 0; o < outSize; o++) {
      const offset = o * inSize
      let sum = 0
      for (let i = 0; i < inSize; i++) sum += weights[offset + i] * x[i]
      sum += bias[o]
      y[o] = relu && sum < 0 ? 0 : sum
    }
    x = y
  }
  return x
}

/** Numerically stable softmax. */
export function softmax(logits: ArrayLike<number>): Float64Array {
  let max = -Infinity
  for (let i = 0; i < logits.length; i++) if (logits[i] > max) max = logits[i]
  const out = new Float64Array(logits.length)
  let total = 0
  for (let i = 0; i < logits.length; i++) {
    out[i] = Math.exp(logits[i] - max)
    total += out[i]
  }
  for (let i = 0; i < out.length; i++) out[i] /= total
  return out
}

export function predictProba(model: LoadedPolicyModel, features: ArrayLike<number>): Float64Array {
  return softmax(predictLogits(model, features))
}
