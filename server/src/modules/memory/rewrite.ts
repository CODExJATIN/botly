import { z } from "zod";
import { restricted } from "../grounding/policy.js";
import { memoryEvents, memoryLatency, rewriteTokens } from "./metrics.js";
import { unsafeHistory } from "./context.js";
import type { Reference, Route } from "./contracts.js";

const code =
  /\b(?=[A-Z0-9._-]*\d)(?=[A-Z0-9._-]*[A-Z])[A-Z0-9]+(?:[._-][A-Z0-9]+)*\b/g;
const explicit = (text: string) => [...new Set(text.match(code) ?? [])];
const named = (text: string) => [
  ...new Set(
    [
      ...text.matchAll(
        /["“]([A-Za-z][A-Za-z0-9 _-]{1,55})["”]|\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3})\s+(?:feature|pump|device|controller|module|model|service)\b/g,
      ),
    ].map((match) => match[1] ?? match[2]),
  ),
];
const referent =
  /\b(?:it|them|this|that|those|these|its|their|former|latter)\b|^(?:and\b|what about\b|how about\b)/i;
const unsafeReference =
  /\b(?:not|never|without|unrelated|instead of|anything but|except|don't|isn't|wasn't|didn't)\b/i;
const unknown = /\b(?:both|former|latter|other|them|those|these|their)\b/i;
const generic =
  /^(?:help(?: me)?|can you help(?: me)?|which one|what about (?:it|this|that|them))[?.! ]*$/i;
const anchor = (row: Reference) =>
  explicit(row.text).length ? explicit(row.text) : named(row.text);
const allowedRows = (history: Reference[]) =>
  history.filter((row) => !unsafeHistory(row.text));
const canonical = (message: string, entity: string) => {
  const pronoun =
    /\b(?:it|this|that)\s+(?:error|fault|issue|problem|device|model)\b|\b(?:it|this|that)\b/i;
  if (/\bits\b/i.test(message))
    return message.replace(/\bits\b/i, entity + "'s");
  if (pronoun.test(message)) return message.replace(pronoun, entity);
  return message + " (reference: " + entity + ")";
};

export type RewriteProvider = (input: {
  question: string;
  references: Reference[];
  signal: AbortSignal;
}) => Promise<{ text: string; usage?: { input: number; output: number } }>;

export function localRewrite(message: string, history: Reference[]): Route {
  if (unsafeHistory(message)) return { outcome: "clarify" };
  if (explicit(message).length || named(message).length)
    return { outcome: "standalone", query: message };
  if (!referent.test(message))
    return generic.test(message)
      ? { outcome: "clarify" }
      : { outcome: "standalone", query: message };
  if (unknown.test(message)) return { outcome: "clarify" };
  for (const row of allowedRows(history).slice().reverse()) {
    let values = anchor(row);
    if (!values.length && referent.test(row.text) && !unknown.test(row.text))
      continue;
    const correction = /^(?:actually|correction)\b[\s\S]*?,\s*not\s+/i.exec(
      row.text,
    );
    if (correction) values = explicit(correction[0].split(/,\s*not\s+/i)[0]);
    else if (unsafeReference.test(row.text)) break;
    if (values.length === 1)
      return {
        outcome: "resolved",
        query: canonical(message, values[0]),
        source: row.revision,
      };
    break;
  }
  return { outcome: "clarify" };
}

const output = z
  .object({
    turnId: z.number().int().positive(),
    entity: z.string().min(1).max(60),
    query: z.string().min(1).max(8200),
  })
  .strict();

export async function route(
  message: string,
  history: Reference[],
  topics: string[],
  provider?: RewriteProvider,
  cancellation?: AbortSignal,
): Promise<Route | { outcome: "restricted" }> {
  cancellation?.throwIfAborted();
  if (restricted(message, topics)) return { outcome: "restricted" };
  const stop = memoryLatency.startTimer({ operation: "local_rewrite" });
  let result = localRewrite(message, history);
  stop();
  const eligible = allowedRows(history);
  const latest = eligible.at(-1);
  // A provider can resolve explicit ordinal references to two entities.
  // Unqualified references to multiple entities stay ambiguous.
  const ordinal = /\b(former|latter|first one|second one)\b/i
    .exec(message)?.[1]
    ?.toLowerCase();
  if (
    result.outcome === "clarify" &&
    provider &&
    ordinal &&
    latest &&
    !unsafeHistory(message) &&
    !unsafeReference.test(latest.text)
  ) {
    const values = anchor(latest);
    if (values.length === 2) {
      const agreed =
        values[ordinal === "former" || ordinal === "first one" ? 0 : 1];
      const query = message.replace(
        /\b(?:the\s+)?(?:former|latter|first one|second one)\b/i,
        agreed,
      );
      const stopProvider = memoryLatency.startTimer({
        operation: "provider_rewrite",
      });
      const budget = AbortSignal.timeout(200);
      const signal = cancellation
        ? AbortSignal.any([budget, cancellation])
        : budget;
      const timeout = new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
      memoryEvents.inc({ operation: "provider", result: "call" });
      try {
        const raw = await Promise.race([
          provider({ question: message, references: [latest], signal }),
          timeout,
        ]);
        if (raw.usage) {
          rewriteTokens.inc({ direction: "input" }, raw.usage.input);
          rewriteTokens.inc({ direction: "output" }, raw.usage.output);
        }
        const value = output.parse(JSON.parse(raw.text));
        if (
          value.turnId === latest.revision &&
          value.entity === agreed &&
          value.query === query
        )
          result = { outcome: "resolved", query, source: latest.revision };
        else memoryEvents.inc({ operation: "provider", result: "invalid" });
      } catch {
        cancellation?.throwIfAborted();
        memoryEvents.inc({ operation: "provider", result: "failed" });
      } finally {
        stopProvider();
      }
    }
  }
  if (result.outcome === "resolved") {
    const source = eligible.find((entry) => entry.revision === result.source);
    if (restricted(result.query + " " + (source?.text ?? ""), topics))
      return { outcome: "restricted" };
  }
  return result;
}
