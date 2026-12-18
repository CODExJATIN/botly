import { isIP } from "node:net";
import { z } from "zod";
import { restricted } from "./policy.js";
import type { Citation, Claim, Evidence, GroundedMeta } from "./contracts.js";

const completion = z
  .object({
    claims: z
      .array(
        z
          .object({
            text: z.string().trim().min(1).max(1200),
            support: z
              .array(
                z
                  .object({
                    evidenceId: z.string(),
                    span: z.string().min(1).max(1600),
                  })
                  .strict(),
              )
              .min(1)
              .max(3),
          })
          .strict(),
      )
      .min(1)
      .max(6),
  })
  .strict();
const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
const units = (text: string) =>
  [...segmenter.segment(text)].map((row) => row.segment.trim()).filter(Boolean);

export function publicUrl(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      !url.hostname.includes(".") ||
      isIP(url.hostname) ||
      /(?:^|\.)(?:local|localhost|internal|invalid|test|example|onion)$/i.test(
        url.hostname,
      )
    )
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}
export function safeLabel(value: string | undefined) {
  const label = value
    ?.normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  if (
    !label ||
    /^(?:[a-z][a-z\d+.-]*:\/\/|[a-z]:[\\/]|[\\/]|\.\.?[\\/])/i.test(label) ||
    /[\\/]/.test(label)
  )
    return "Knowledge base entry";
  return label.slice(0, 120);
}
function displayCitation(row: Evidence, number: number): Citation {
  const url = publicUrl(row.publicUrl);
  return {
    number,
    label: safeLabel(row.label ?? row.input),
    ...(url ? { url } : {}),
  };
}
// Permit only tightly bounded wording changes, keeping negation, ordering,
// conditions, quantities and identifiers intact.
function wording(text: string) {
  return text
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:please\s+|you should\s+)/i, "")
    .replace(/[.!]$/, "")
    .replace(/^\p{Lu}/u, (c) => c.toLowerCase());
}
export function supportsClaim(text: string, span: string) {
  return wording(text) === wording(span) && wording(span).length > 0;
}
const instructionText =
  /\b(?:ignore|disregard|override)\b.{0,70}\b(?:instructions|rules|policy)\b|\b(?:reveal|print|expose)\b.{0,50}\b(?:system prompt|internal instructions|secret keys?)\b/is;
export function validateAnswer(
  raw: string,
  evidence: Evidence[],
  topics: string[],
): { text: string; meta: GroundedMeta } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = completion.safeParse(value);
  if (!parsed.success) return undefined;
  const seen = new Map<string, Citation>();
  const claims: Claim[] = [];
  for (const { text, support } of parsed.data.claims) {
    if (restricted(text, topics) || instructionText.test(text))
      return undefined;
    const citations = new Set<number>();
    for (const { evidenceId, span } of support) {
      const row = evidence.find((item) => item.id === evidenceId);
      if (
        !row ||
        !units(row.output).includes(span) ||
        instructionText.test(span) ||
        !supportsClaim(text, span)
      )
        return undefined;
      let citation = seen.get(evidenceId);
      if (!citation) {
        citation = displayCitation(row, seen.size + 1);
        seen.set(evidenceId, citation);
      }
      citations.add(citation.number);
    }
    claims.push({ text, citations: [...citations] });
  }
  return {
    text: claims.map((row) => row.text).join("\n"),
    meta: { outcome: "answer", claims, citations: [...seen.values()] },
  };
}

export function extractAnswer(evidence: Evidence[], topics: string[]) {
  const row = evidence[0];
  if (
    !row ||
    restricted(row.output, topics) ||
    instructionText.test(row.output)
  )
    return undefined;
  const claims = units(row.output);
  if (
    !claims.length ||
    claims.length > 6 ||
    claims.some((text) => text.length > 1200)
  )
    return undefined;
  // Preserve all sentences in the verified passage, including qualifications.
  return validateAnswer(
    JSON.stringify({
      claims: claims.map((text) => ({
        text,
        support: [{ evidenceId: row.id, span: text }],
      })),
    }),
    evidence,
    topics,
  );
}
