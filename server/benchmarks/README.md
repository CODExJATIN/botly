# Reproduce the retrieval comparison

Run npm ci, npm run build and npm run model from server on Linux with Node 24.
The model task downloads the exact Hugging Face files once and checks SHA-256.
With Git available, run npm run eval:retrieval and then npm run eval:compare.
Both commands run offline. Reference and candidate reports are written to
benchmarks/reports. The committed baseline records the original local run.
The comparison reruns the frozen 6970f34 cosine implementation on the same
machine as the candidate to avoid comparing hardware or runtimes.

The synthetic dataset includes 40 public FAQs plus ten same-question decoys
belonging to another tenant. FAQ text and test prompts come from templates,
so the scores measure regression on these examples, not customer accuracy.
Grades use 2 for the exact supporting FAQ and 0 for unrelated sources.
Metrics are macro means across cases with relevant sources. Precision@3 uses
three slots. MRR is truncated at five. nDCG uses exponential gains and log2
discounts. Stable ties follow source order. The reference uses the already
scoped bot, as in the original route. The candidate filters before scoring.
Timing covers in-memory ranking only, including five-result selection.
P95 is nearest rank after one warm-up pass. No GPU, database or LLM is needed.

## Optional paid generation run

Set EVAL_PROVIDER (gemini, mistral or openrouter), EVAL_MODEL, the corresponding
provider API key, and optionally INPUT_USD_PER_MILLION and OUTPUT_USD_PER_MILLION.
Run npm run eval:generation deliberately. This sends the synthetic cases to the
selected vendor, up to one call per case. No production data is loaded.

The constrained extractive rubric requires a verbatim reference answer or
the exact expected fallback. Correctness is exact label agreement. The
faithfulness proxy accepts an exact retrieved answer or a non-factual fallback.
Abstention accuracy measures correct refusals on expected abstentions only.
These scores do not assess free-form reasoning. Latency covers query encoding
through generation. Missing token counts and prices stay unmeasured.
