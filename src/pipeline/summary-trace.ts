/**
 * What `gomnote summarize` reports besides the summary (for gomnote-lab): time per summary pass, from the progress
 * events, and every LLM call (text or JSON) with the pass it belongs to, its time and size; with `texts`, also the system prompt,
 * the user message and the reply, so the lab can show how the summary was built (one call, outline, parts…).
 */
import type { LLMProvider } from "../core/llm.js";
import type { PipelineEvent, SummaryStep } from "../core/pipeline-events.js";
import type { PipelineDeps } from "./runner.js";

export interface SummaryStepTime {
  step: SummaryStep;
  done?: number;
  total?: number;
  /** Seconds from the start of the command. */
  at: number;
  /** Seconds until the next pass (or the end). */
  sec?: number;
}

export interface SummaryCall {
  /** The pass running when the call was made. */
  step: SummaryStep | null;
  done?: number;
  total?: number;
  sec: number;
  inChars: number;
  outChars: number;
  /** Only when the provider counts tokens (local models). */
  inTokens?: number;
  outTokens?: number;
  system?: string;
  user?: string;
  output?: string;
}

export interface SummaryTrace {
  deps: PipelineDeps;
  emit: (e: PipelineEvent) => void;
  /** Steps with their durations and the calls, once the summary is done. */
  finish: (endSec: number) => { steps: SummaryStepTime[]; calls: SummaryCall[] };
}

export function summaryTrace(base: PipelineDeps, o: { texts?: boolean; now?: () => number } = {}): SummaryTrace {
  const now = o.now ?? Date.now;
  const t0 = now();
  const steps: SummaryStepTime[] = [];
  const calls: SummaryCall[] = [];
  const count = async (llm: LLMProvider, text: string) =>
    llm.countTokens ? await llm.countTokens(text).catch(() => undefined) : undefined;
  const deps: PipelineDeps = {
    ...base,
    createProvider: (...a: Parameters<PipelineDeps["createProvider"]>) => {
      const llm = base.createProvider(...a);
      if (!llm) return llm;
      // Every call of the summary, text (outline, part notes) or JSON (the note, a missing topic): JSON replies are
      // recorded as their JSON text.
      const record = async <R>(req: { system: string; user: string }, call: () => Promise<R>, show: (r: R) => string): Promise<R> => {
        const cur = steps[steps.length - 1];
        const a0 = now();
        const res = await call();
        const out = show(res);
        calls.push({
          step: cur?.step ?? null,
          ...(cur?.done !== undefined ? { done: cur.done, total: cur.total } : {}),
          sec: (now() - a0) / 1000,
          inChars: req.system.length + req.user.length,
          outChars: out.length,
          inTokens: await count(llm, req.system + req.user),
          outTokens: await count(llm, out),
          ...(o.texts ? { system: req.system, user: req.user, output: out } : {}),
        });
        return res;
      };
      const text = llm.text.bind(llm);
      const json = llm.json.bind(llm);
      llm.text = (req) =>
        record(
          req,
          () => text(req),
          (r) => r,
        );
      llm.json = ((req) =>
        record(
          req,
          () => json(req),
          (r) => JSON.stringify(r),
        )) as LLMProvider["json"];
      return llm;
    },
  };
  return {
    deps,
    emit: (e) => {
      if (e.t === "summary") steps.push({ step: e.step, done: e.done, total: e.total, at: (now() - t0) / 1000 });
    },
    finish: (end) => {
      for (const [i, s] of steps.entries()) s.sec = +((steps[i + 1]?.at ?? end) - s.at).toFixed(3);
      return { steps, calls };
    },
  };
}
