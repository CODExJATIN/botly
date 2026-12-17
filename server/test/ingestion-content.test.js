import { expect, it } from "vitest";
import { parseKnowledge } from "../src/modules/ingestion/parsing.js";
import { chunkSections } from "../src/modules/ingestion/chunking.js";
it("preserves quoted CSV, NFC and Markdown heading ancestry", async () => {
  expect(
    await parseKnowledge(
      "csv",
      'input,output\n"Cafe\u0301","line 1\nline 2"\n',
      5,
    ),
  ).toMatchObject([{ title: "Café", content: "line 1\nline 2" }]);
  expect(
    await parseKnowledge("md", "# Root\n## Child\n\n```\n# code\n```", 5),
  ).toMatchObject([
    { headings: ["Root", "Child"], content: "```\n# code\n```" },
  ]);
});
it("uses deterministic IDs and preserves input through tokenizer-limited repeated question segments", () => {
  const section = {
    title: "Question",
    content: "answer ".repeat(150),
    headings: [],
    record: 0,
  };
  const count = (text) => text.length;
  const chunks = chunkSections([section], "source", count, 80, 100);
  expect(chunks).toEqual(chunkSections([section], "source", count, 80, 100));
  expect(chunks.length).toBeGreaterThan(1);
  expect(
    chunks.every(
      (x) =>
        x.embeddingInput.startsWith("Question\n\n") &&
        count(x.embeddingInput) <= 80,
    ),
  ).toBe(true);
});
