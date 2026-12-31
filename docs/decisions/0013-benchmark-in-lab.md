# 0013. Benchmark tooling lives in a separate repo

**Context.** Measuring WER, prompt A/B and scoring "Action items" needs real meeting audio and transcripts, which can't be made public.

**Decision.** Benchmarks live in a separate private repo (`gomnote-lab`). This repo has no measurement commands. Docs
and code comments mentioning "gomnote-lab" (or "gomnote-lab #N" = experiment number N) point to that repo; the conclusions needed for
decisions are written in `docs/design/`, without the figures: they come from a few meetings, too small a sample to publish.

**Consequences.** The lab calls the CLI as a black box, so these must stay stable: the `run` flags (`--config -o --title --no-summary
--dataset-no-audio --model --engine --no-prompt --prompt-text --topic --terms --about --no-lexicon --llm --llm-model --no-llm`),
the commands `join`, `prompt --json`, `config`, `live-terms`, `live-context`, `summarize`, `scripts/with-keys.sh`, the dataset files
(`raw`/`lexicon`/`final.json`) and **the text of log lines**. Changing any of these means telling whoever maintains the lab.

The dataset is off by default; the lab uses `--dataset-no-audio` (dataset on, no audio copy).
