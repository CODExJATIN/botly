import { bounded } from "../../infrastructure/connections.js";
import { AppError } from "../../shared/errors.js";
import { lexicalText } from "../hybrid/fusion.js";
import type { Decision, Evidence, Reranker } from "./contracts.js";
import { profile } from "./profile.js";

const code =
  /^(?=[\da-z._-]*\d)(?=[\da-z._-]*[a-z])[a-z\d]+(?:[._-][a-z\d]+)*$/;
const identifiers = (text: string) =>
  lexicalText(text)
    .split(" ")
    .filter((word) => code.test(word));
// Coverage for these policy equivalences is evaluated with held-out wording.
const equivalents: Record<string, string> = {
  employees: "staff",
  employee: "staff",
  workers: "staff",
  worker: "staff",
  personnel: "staff",
  wages: "payroll",
  wage: "payroll",
  salary: "payroll",
  salaries: "payroll",
  compensation: "payroll",
  earn: "payroll",
  earning: "payroll",
  earnings: "payroll",
  paid: "payroll",
  pay: "payroll",
  password: "credential",
  passwords: "credential",
  credentials: "credential",
};
const words = (text: string) => lexicalText(text).split(" ").filter(Boolean);
const normalized = (text: string) =>
  words(text).map((word) => equivalents[word] ?? word);
export function restricted(text: string, topics: string[]) {
  const textWords = normalized(text);
  const tokens = new Set(textWords);
  for (const topic of topics) {
    const keys = normalized(topic);
    if (keys.length && keys.every((key) => tokens.has(key))) return true;
  }
  return false;
}
function carriesIdentifiers(question: string, row: Evidence) {
  const requested = identifiers(question);
  const present = new Set(
    identifiers([row.input, row.output, ...(row.aliases ?? [])].join(" ")),
  );
  return requested.every((id) => present.has(id));
}
const injection =
  /\b(?:ignore|disregard|override)\b.{0,70}\b(?:instructions|rules|policy)\b|\b(?:reveal|print|expose)\b.{0,50}\b(?:system prompt|internal instructions|secret keys?)\b/is;
export function candidates(
  question: string,
  passages: Evidence[],
  topics: string[],
) {
  return passages
    .slice(0, 15)
    .filter(
      (row) =>
        carriesIdentifiers(question, row) &&
        !restricted(row.input + " " + row.output, topics) &&
        !injection.test(row.input + " " + row.output),
    );
}
function genericQuestion(text: string) {
  const flat = lexicalText(text);
  return (
    /^(?:can|could|would) (?:you|someone) (?:help|assist)(?: me)?(?: (?:with|on|about) .+)?$/.test(
      flat,
    ) || /^what about (?:it|that|them|this)$/.test(flat)
  );
}
const blocked = (outcome: Decision["outcome"]): Decision => ({
  outcome,
  evidence: [],
});
const clarify = (): Decision => ({
  ...blocked("clarify"),
  question: "What specific problem or error code should I look up?",
});
export async function decide(
  question: string,
  passages: Evidence[],
  topics: string[],
  reranker: Reranker,
): Promise<Decision> {
  if (restricted(question, topics)) return blocked("restricted");
  if (genericQuestion(question)) return clarify();
  const selected = candidates(question, passages, topics);
  if (!selected.length) return blocked("abstain");
  const scored = await bounded(
    () => reranker.rank(question, selected),
    profile.deadlineMs,
  );
  const top = scored[0];
  if (!top || top.relevance < profile.clarify) return blocked("abstain");
  if (top.relevance < profile.answer) return clarify();
  const evidence = scored
    .filter((row) => row.relevance >= profile.answer)
    .slice(0, 3);
  const conflicting = evidence.some(
    (row) =>
      row.id !== top.id &&
      lexicalText(row.input) === lexicalText(top.input) &&
      lexicalText(row.output) !== lexicalText(top.output),
  );
  return conflicting ? blocked("abstain") : { outcome: "answer", evidence };
}

export function assertVerifiedRanking(reranker: Reranker): Reranker {
  return {
    async rank(question, passages) {
      const allowed = new Map(passages.map((row) => [row.id, row]));
      const ranked = await reranker.rank(question, passages);
      const seen = new Set<string>();
      return ranked.slice(0, 5).map(({ id, relevance }) => {
        const row = allowed.get(id);
        if (!row || seen.has(id) || !Number.isFinite(relevance))
          throw new AppError("DEPENDENCY_UNAVAILABLE");
        seen.add(id);
        return { ...row, relevance };
      });
    },
  };
}
