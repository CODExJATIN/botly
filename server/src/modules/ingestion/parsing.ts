import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import csv from "csv-parser";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import type { Format, Location } from "./store.js";

export type Section = {
  title: string;
  content: string;
  headings: string[];
  record: number;
  location?: Location;
};
export const normalize = (text: string) =>
  text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
const pair = z
  .object({
    input: z.string().transform(normalize).pipe(z.string().min(1)),
    output: z.string().transform(normalize).pipe(z.string().min(1)),
  })
  .strict();

export async function decode(stream: Readable, expected: string, max: number) {
  const sha = createHash("sha256");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  for await (const data of stream) {
    bytes += data.length;
    if (bytes > max) throw new AppError("TOO_LARGE");
    sha.update(data);
    try {
      text += decoder.decode(data, { stream: true });
    } catch {
      throw new AppError("VALIDATION_ERROR", "Upload must be valid UTF-8");
    }
  }
  try {
    text += decoder.decode();
  } catch {
    throw new AppError("VALIDATION_ERROR", "Upload must be valid UTF-8");
  }
  if (sha.digest("hex") !== expected)
    throw new AppError("VALIDATION_ERROR", "Upload checksum mismatch");
  return text;
}

export async function parseKnowledge(
  format: Format,
  raw: string,
  maxRows: number,
): Promise<Section[]> {
  if (!normalize(raw))
    throw new AppError("VALIDATION_ERROR", "Knowledge is empty");
  if (format === "txt")
    return [{ title: "", content: normalize(raw), headings: [], record: 0 }];
  if (format === "md") return markdown(raw);
  const values: unknown[] = [];
  try {
    if (format === "csv") {
      const parser = csv({
        strict: true,
        mapHeaders: ({ header }) => header.trim(),
        maxRowBytes: 1024 ** 2,
      });
      for await (const row of Readable.from([raw.replace(/^\uFEFF/, "")]).pipe(
        parser,
      )) {
        if (values.length >= maxRows) throw new AppError("TOO_LARGE");
        values.push(row);
      }
    } else {
      const json: unknown = JSON.parse(raw);
      if (!Array.isArray(json)) throw new Error();
      if (json.length > maxRows) throw new AppError("TOO_LARGE");
      values.push(...json);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("VALIDATION_ERROR", "Malformed CSV or JSON");
  }
  if (!values.length)
    throw new AppError("VALIDATION_ERROR", "Knowledge is empty");
  return values.map((value, record) => {
    const result = pair.safeParse(value);
    if (!result.success)
      throw new AppError(
        "VALIDATION_ERROR",
        `Record ${record + 1} needs input and output text`,
      );
    return {
      title: result.data.input,
      content: result.data.output,
      headings: [],
      record,
    };
  });
}

function markdown(raw: string) {
  const sections: Section[] = [];
  const headings: string[] = [];
  let body: string[] = [];
  let fence = "";
  const flush = () => {
    const content = normalize(body.join("\n"));
    if (content)
      sections.push({
        title: headings.filter(Boolean).join(" / "),
        content,
        headings: headings.filter(Boolean),
        record: sections.length,
      });
    body = [];
  };
  for (const line of normalize(raw).split("\n")) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    const heading = !fence && /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      flush();
      headings.length = heading[1].length;
      headings[heading[1].length - 1] = heading[2];
      continue;
    }
    if (
      marker &&
      (!fence || (marker[0] === fence[0] && marker.length >= fence.length))
    )
      fence = fence ? "" : marker;
    body.push(line);
  }
  flush();
  if (!sections.length)
    throw new AppError("VALIDATION_ERROR", "Markdown has no body text");
  return sections;
}
