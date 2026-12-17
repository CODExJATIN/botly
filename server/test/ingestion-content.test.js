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

import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { blobStorage } from "../src/modules/ingestion/blob.js";
import { decode } from "../src/modules/ingestion/parsing.js";
import { hash } from "../src/infrastructure/vectors.js";
it("round-trips a private blob and rejects traversal, symlinks, invalid UTF-8, and excessive bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "botly-blobs-"));
  const files = blobStorage(root, 10);
  try {
    const stored = await files.put(Readable.from([Buffer.from("é")]));
    expect(await files.exists(stored.blob)).toBe(true);
    expect(
      await decode(await files.open(stored.blob), stored.checksum, 10),
    ).toBe("é");
    await expect(
      decode(await files.open(stored.blob), hash("different"), 10),
    ).rejects.toThrow();
    await expect(
      decode(await files.open(stored.blob), stored.checksum, 1),
    ).rejects.toThrow();
    await expect(
      decode(Readable.from([Buffer.from([255])]), "", 10),
    ).rejects.toThrow();
    await expect(
      decode(Readable.from([Buffer.from([195])]), "", 10),
    ).rejects.toThrow();
    await expect(
      files.put(Readable.from([Buffer.alloc(11)])),
    ).rejects.toThrow();
    await expect(files.put(Readable.from([]))).rejects.toThrow();
    await expect(files.open("../secret")).rejects.toThrow();
    await files.delete(stored.blob);
    expect(await files.exists(stored.blob)).toBe(false);
    await symlink("/dev/null", join(root, stored.blob));
    await expect(files.open(stored.blob)).rejects.toThrow();
    await expect(files.exists(stored.blob)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("preserves plain text and rejects empty, invalid or excessive structured rows", async () => {
  expect((await parseKnowledge("txt", "α\r\nβ", 10))[0].content).toBe("α\nβ");
  for (const [format, content, max] of [
    ["md", "# No body", 2],
    ["txt", " ", 2],
    ["csv", "input,output\na,b\nc,d", 1],
    ["csv", "input,output\n", 5],
    ["json", "[]", 5],
    ["json", "not json", 5],
    ["json", "[{}]", 5],
    ["json", '[{"input":"a","output":"b"},{"input":"b","output":"c"}]', 1],
  ])
    await expect(parseKnowledge(format, content, max)).rejects.toThrow();
});
it("checks impossible token budgets and oversize chunk output", () => {
  const section = {
    title: "Long question",
    content: "answer ".repeat(150),
    headings: [],
    record: 0,
  };
  expect(() =>
    chunkSections([section], "source", (x) => x.length, 8, 2),
  ).toThrow();
  expect(() =>
    chunkSections([section], "source", (x) => x.length, 50, 1),
  ).toThrow();
});
it("splits at words and handles Unicode codepoints at a hard token boundary", () => {
  const details = {
    title: "",
    content: "hello world important words. ".repeat(80),
    headings: [],
    record: 0,
  };
  const count = (x) => Array.from(x).length;
  const chunks = chunkSections([details], "stable", count, 100, 100);
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks[0].content.endsWith(" ")).toBe(true);
  const unicode = { ...details, content: "🌙".repeat(250) };
  expect(
    chunkSections([unicode], "stable", count, 40, 100).every(
      (row) => !row.content.includes("\ufffd"),
    ),
  ).toBe(true);
});
