import { hash } from "../../infrastructure/vectors.js";
import { AppError } from "../../shared/errors.js";
import type { Section } from "./parsing.js";
export const inputVersion = "minilm-qa-v1" as const;

export function splitSection(
  section: Section,
  count: (text: string) => number,
  limit: number,
) {
  const prefix = section.title ? section.title + "\n\n" : "";
  const fits = (content: string, budget: number) =>
    count(prefix + content) <= budget;
  if (!fits("a", limit))
    throw new AppError(
      "VALIDATION_ERROR",
      "Heading or question exceeds the tokenizer budget",
    );
  if (fits(section.content, limit)) return [section.content];
  const target = Math.min(limit, Math.max(200, count(prefix) + 40));
  const points = Array.from(section.content);
  const parts: string[] = [];
  let start = 0;
  while (start < points.length) {
    const read = (end: number) => points.slice(start, end).join("");
    let upper = Math.min(points.length, start + 4096);
    while (upper < points.length && fits(read(upper), target))
      upper = Math.min(points.length, start + 2 * (upper - start));
    let low = start,
      high = upper;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (fits(read(mid), target)) low = mid;
      else high = mid - 1;
    }
    if (low === start)
      throw new AppError(
        "VALIDATION_ERROR",
        "Unable to fit text into tokenizer budget",
      );
    const window = read(low);
    const boundary = Math.max(
      window.lastIndexOf("\n\n"),
      window.lastIndexOf(". "),
      window.lastIndexOf(" "),
    );
    const end =
      low < points.length && boundary > window.length * 0.6
        ? start + Array.from(window.slice(0, boundary + 1)).length
        : low;
    const content = read(end);
    if (!fits(content, limit))
      throw new AppError("VALIDATION_ERROR", "Chunk exceeds tokenizer budget");
    parts.push(content);
    if (end === points.length) break;
    let tail = end;
    while (
      tail > start + 1 &&
      end - tail < 512 &&
      count(points.slice(tail - 1, end).join("")) <= 30
    )
      tail--;
    start = tail;
  }
  return parts;
}

export function chunkSections(
  sections: Section[],
  sourceId: string,
  count: (text: string) => number,
  limit: number,
  max: number,
) {
  const chunks = [];
  for (const section of sections) {
    for (const [part, content] of splitSection(
      section,
      count,
      limit,
    ).entries()) {
      const embeddingInput = section.title
        ? section.title + "\n\n" + content
        : content;
      const digest = hash(
        JSON.stringify(["nfc-v1", "segments-v1", inputVersion, embeddingInput]),
      );
      chunks.push({
        chunkId: hash(JSON.stringify([sourceId, section.record, part, digest])),
        ordinal: chunks.length,
        title: section.title,
        content,
        embeddingInput,
        hash: digest,
        headings: section.headings,
        ...(section.location ? { location: section.location } : {}),
      });
      if (chunks.length > max) throw new AppError("TOO_LARGE");
    }
  }
  return chunks;
}
