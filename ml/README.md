# ml/ — imitation-learning policy training (Phase 10-3)

Python training, selection and export for the local-observation navigation policy described in
`docs/ML_DESIGN.md`. Features and the model format are defined in TypeScript
(`src/ml/schema.ts`, `src/ml/features.ts`, `src/ml/modelFormat.ts`); this folder only reads them.

## Files

| Path | What it is |
| --- | --- |
| `ml/train_policy.py` | One command: verify dataset → train candidates → evaluate on val → select → export + parity |
| `ml/check_reproducible.py` | Compares two exports (all fields except measured wall times) |
| `ml/reports/val_metrics.csv` | Val metrics per candidate × mode (masked / unmasked) × group (all, grid_size, obstacle_density) |
| `ml/reports/summary.json` | Selection result, per-candidate hyperparameters, epoch history, train times, inference timing, export sizes/hashes, environment |
| `models/policy-mlp-v1.json` | Chosen MLP in `robot-lab-policy@1` format |
| `models/policy-logreg-v1.json` | Logistic-regression baseline in the same format |
| `models/<id>.parity.json` | 64 fixed val inputs (raw features) + sklearn `predict_proba` outputs, for the TS forward-pass parity test |

## Reproduce

```bash
analysis/.venv/Scripts/python ml/train_policy.py            # --dataset data/ml/ml-v1 (default)
# determinism check: second run elsewhere, then compare
analysis/.venv/Scripts/python ml/train_policy.py --models-dir <tmp>/models --reports-dir <tmp>/reports
analysis/.venv/Scripts/python ml/check_reproducible.py models <tmp>/models
```

The full run takes about 18 minutes on an i7-1165G7 (4 BLAS threads). `--quick` is a smoke test only
(subsampled train, tiny grid), and its outputs are not meant to be kept.

## Choices

- **Data:** only `train` and `val` are opened (hard-coded allow-list). File sizes and SHA-256 are
  checked against `manifest.json` before anything else. The script also checks that `valid_mask`
  equals the legal-move mask recomputed from the window bytes, which proves the bytes are read
  in the right layout. Features are the 121 window bytes as 0/1 followed by the 6 goal floats
  (127 values).
- **Scaler:** train mean/std per feature (std 0 → 1, which only affects the always-free centre
  cell), exported in the model's `scaler`.
- **Label:** `expert_action` (A\*'s next move). Selection uses **masked optimal-action accuracy on
  val** (argmax over legal actions; correct if the prediction is in `optimal_mask`). Ties go to the
  simpler family, then to fewer parameters, then to the candidate name.
- **Greedy baseline (not learned, same observation):** picks the legal action that minimises the
  octile distance from the new cell to the goal. Ties go to the first action in ACTIONS order
  (eps 1e-9). The relative goal is rebuilt from the goal features:
  - `inWindow = 1`: (dx, dy)·5 gives the exact delta.
  - otherwise, `dist < 1`: the unit vector gives the direction and `dist·32` gives the octile
    length, so delta = `dist·32 / octile(ux, uy) · (ux, uy)`. This is exact up to float32
    rounding.
  - otherwise (goal ≥ 32 cells away): the direction is exact, but the length is unknown and is
    set to the lower bound of 32.

  Measured on val: max error 1.2e-7 cells in the window case (n = 2727) and 1.5e-6 cells in the
  `dist < 1` case (n = 5797). In the far case (n = 946) the median error is 5.2 cells and the
  max is 23.3, all in length only. Greedy has no lookahead beyond one step, so it stalls in dead
  ends (see Phase 10-4).
- **Logistic regression:** multinomial (lbfgs), C ∈ {0.1, 1, 10}, then the best C refit with
  balanced class weights. All three C values give the same masked optimal accuracy (0.92144). The
  tie-break picks C = 0.1.
- **MLP:** sklearn `MLPClassifier` (ReLU, adam, lr 1e-3, batch 256), hidden ∈ {(64,), (128, 64),
  (256, 128)} × alpha ∈ {1e-4, 1e-3}, trained on the **full** train set (no subsampling).
  Training runs epoch by epoch with `partial_fit`, for at most 30 epochs. After each epoch the
  model is scored on val (masked optimal accuracy), and the best epoch is kept; patience is 6.
  sklearn's `early_stopping` is **not** used, because its random row hold-out would put
  symmetric copies of a state on both sides. Rows are shuffled each epoch by a seeded numpy
  generator, because sklearn re-seeds its own shuffle on every `partial_fit` call. The best
  config is then refit with balanced class weights.
- **Class imbalance:** balanced sample weights lowered masked optimal accuracy for both
  families (logistic 0.9214 → 0.9014, MLP 0.9447 → 0.9384). They raise balanced accuracy
  (diagonal recall), so the unweighted versions are kept. Both variants are reported.
- **Export:** weights, biases and the scaler are stored at float32 precision, each written as the
  shortest decimal that round-trips to the same float32. This roughly halves the file size
  compared with 17-digit float64 text. Every val metric and every parity probability is computed
  **from the exported numbers** (they are installed back into the sklearn model), so the JSON
  and the reported metrics describe the same model. Parity uses our own numpy forward pass from
  the re-read JSON against sklearn `predict_proba`, with tolerance 1e-6.
- **Determinism:** fixed seed 20261125, BLAS threads pinned to 4 before numpy loads. Model files
  differ between runs only in `training.wall_times_s`.

## Limitations

- These are **step-level** metrics on expert-path states. They do not measure episode success,
  path-length ratio or recovery after a mistake; those are evaluated in Phase 10-4/10-5.
- Val was used both for epoch selection and for model selection, so val scores are optimistic.
  The test sets have not been touched; they are evaluated once, later.
- The MLP configs differ by ≤ 0.002 in masked optimal accuracy (0.9428–0.9447 on n = 9470), which
  is within sampling noise. The ranking among them is not a strong result.
- Inference times are per-sample numpy timings on this machine. They are informational only and
  are not the Node/browser timings that Phase 10-4 will measure.
