import type { SplitName } from './schema'

/*
 * Exported policy model format (Phase 10-3 → 10-4). Owned by the orchestrator.
 * Python training writes models/<model_id>.json in this shape; the TypeScript forward pass
 * (Node episode evaluation and, later, the browser) reads it. No runtime ML dependency.
 *
 * Forward pass: x = features (FEATURE_LENGTH, window bytes as 0/1 then goal floats, see schema.ts)
 *   if scaler: x = (x - mean) / scale            (element-wise; scale entries are never 0)
 *   for each layer: x = activation(W·x + b)       (W is out × in, row-major nested arrays)
 *   logits = x (last layer activation 'identity'); probabilities = softmax(logits)
 *   action = argmax over probabilities, optionally restricted to the valid-action mask.
 */

export const MODEL_FORMAT = 'robot-lab-policy@1'

export interface DenseLayer {
  /** out × in. */
  readonly weights: readonly (readonly number[])[]
  readonly bias: readonly number[]
  readonly activation: 'relu' | 'identity'
}

export interface PolicyModel {
  readonly format: typeof MODEL_FORMAT
  readonly model_id: string
  /** e.g. 'logistic_regression', 'mlp'. */
  readonly model_type: string
  /** Must equal FEATURE_VERSION of the code that computes the features. */
  readonly feature_version: string
  readonly input_length: number
  /** Action names in output order (must equal schema ACTIONS). */
  readonly actions: readonly string[]
  readonly scaler: { readonly mean: readonly number[]; readonly scale: readonly number[] } | null
  readonly layers: readonly DenseLayer[]
  /** Training provenance: dataset id + manifest hash, seeds, library versions, hyperparameters, timings. */
  readonly training: Readonly<Record<string, unknown>>
  /** Step-level metrics measured by the training code, keyed by split (val only in Phase 10-3). */
  readonly metrics: Readonly<Partial<Record<SplitName, Readonly<Record<string, number>>>>>
}

/**
 * models/<model_id>.parity.json — fixed inputs with the probabilities Python computed, so the
 * TypeScript forward pass can be checked against the trained model (tolerance 1e-6).
 */
export interface ParityFixture {
  readonly model_id: string
  readonly inputs: readonly (readonly number[])[]
  readonly probabilities: readonly (readonly number[])[]
}
