# Evaluation notes

## Real failure and change

The first full evaluation attempted all 40 sample intents but received no model responses. The configured default, `gemini-2.5-flash`, was reported by the provider as unavailable to new users; the run recorded zero rate-limit errors. Since no intents were executed by the model, that run is not a Genie-quality score.

The default model was changed to `gemini-3.5-flash-lite`, following the provider's error guidance. A subsequent live one-intent smoke test returned a model response and passed its expected checks (1/1 intent, 4 tool calls, 12,554 ms). Its actual metrics are in [`eval-results/latest.json`](./eval-results/latest.json); cost is unestimated because model pricing rates were not configured.

## Remaining evaluation work

The full evaluation has not yet been rerun with the updated model. The smoke test does not meet the project's minimum of 25 end-to-end intents, so M6 remains incomplete. Run `npm run eval` when provider access is available, then update the README with the resulting full-run metrics without substituting smoke-test values.
