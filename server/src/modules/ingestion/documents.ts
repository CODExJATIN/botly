import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Readable } from "node:stream";
import { fromBuffer, type Entry } from "yauzl";
import { SaxesParser } from "saxes";
import { AppError } from "../../shared/errors.js";
import { documentLimits as limits } from "./document-limits.js";
import { normalize, type Section } from "./parsing.js";

const exec = promisify(execFile);
const invalid = (reason: string) => new AppError("VALIDATION_ERROR", reason);
export async function readBinary(
  stream: Readable,
  checksum: string,
  limit: number,
) {
  const hash = createHash("sha256");
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const buffer of stream) {
    size += buffer.length;
    if (size > limit) throw new AppError("TOO_LARGE");
    hash.update(buffer);
    buffers.push(buffer);
  }
  if (hash.digest("hex") !== checksum)
    throw invalid("Upload checksum mismatch");
  return Buffer.concat(buffers, size);
}

export async function pdfSections(bytes: Buffer): Promise<Section[]> {
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-")))
    throw invalid("Invalid PDF signature");
  const directory = await mkdtemp(join(tmpdir(), "botly-document-"));
  const path = join(directory, "document.pdf");
  const signal = AbortSignal.timeout(limits.parseMs);
  const options = {
    signal,
    maxBuffer: limits.extractedBytes,
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8" },
  };
  try {
    await writeFile(path, bytes, { mode: 0o600 });
    const { stdout: info } = await exec("pdfinfo", [path], options);
    const pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1]);
    if (/^Encrypted:\s+yes/m.test(info))
      throw invalid("Encrypted PDF files are unsupported");
    if (!pages) throw invalid("PDF has no readable pages");
    if (pages > limits.pages)
      throw new AppError("TOO_LARGE", "PDF page limit exceeded");
    const { stdout: output } = await exec(
      "pdftotext",
      ["-enc", "UTF-8", path, "-"],
      options,
    );
    const sections = output.split("\f").flatMap((text, index) => {
      const content = normalize(text);
      return content
        ? [
            {
              title: "Page " + (index + 1),
              content,
              headings: [],
              record: index,
              location: { page: index + 1 },
            },
          ]
        : [];
    });
    if (!sections.length) throw invalid("PDF has no extractable text");
    return sections;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (
      (error as NodeJS.ErrnoException).code ===
      "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
    )
      throw new AppError("TOO_LARGE", "PDF extraction limit exceeded");
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new AppError(
        "DEPENDENCY_UNAVAILABLE",
        "PDF extractor is unavailable",
      );
    throw invalid("PDF could not be extracted within the configured limits");
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

function documentXml(bytes: Buffer): Promise<string> {
  if (!bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])))
    return Promise.reject(invalid("Invalid DOCX signature"));
  return new Promise((resolve, reject) => {
    fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true },
      (error, zip) => {
        if (error || !zip) return reject(invalid("Malformed DOCX archive"));
        let expanded = 0;
        let document: string | undefined;
        let foundEntry = false;
        const fail = (reason: Error) => {
          clearTimeout(timer);
          zip.close();
          reject(reason);
        };
        const timer = setTimeout(
          () => fail(invalid("DOCX extraction timed out")),
          limits.parseMs,
        );
        zip.on("error", () => fail(invalid("Malformed DOCX archive")));
        zip.on("end", () => {
          clearTimeout(timer);
          if (document === undefined)
            reject(invalid("DOCX has no main document"));
          else resolve(document);
        });
        if (zip.entryCount > limits.zipEntries) {
          fail(new AppError("TOO_LARGE", "DOCX archive has too many entries"));
          return;
        }
        zip.on("entry", (entry: Entry) => {
          expanded += entry.uncompressedSize;
          if (expanded > limits.expandedZipBytes) {
            fail(
              new AppError("TOO_LARGE", "Expanded DOCX archive is too large"),
            );
            return;
          }
          if (entry.fileName !== "word/document.xml") return zip.readEntry();
          if (foundEntry || entry.isEncrypted()) {
            fail(invalid("Duplicate or encrypted DOCX document entry"));
            return;
          }
          foundEntry = true;
          if (entry.uncompressedSize > limits.extractedBytes) {
            fail(new AppError("TOO_LARGE", "DOCX XML limit exceeded"));
            return;
          }
          zip.openReadStream(entry, (problem, stream) => {
            if (problem || !stream)
              return fail(invalid("Unreadable DOCX document"));
            const chunks: Buffer[] = [];
            stream.on("data", (chunk: Buffer) => chunks.push(chunk));
            stream.once("error", () =>
              fail(invalid("Malformed DOCX document entry")),
            );
            stream.once("end", () => {
              try {
                document = new TextDecoder("utf-8", { fatal: true }).decode(
                  Buffer.concat(chunks),
                );
                zip.readEntry();
              } catch {
                fail(invalid("DOCX document must be valid UTF-8"));
              }
            });
          });
        });
        zip.readEntry();
      },
    );
  });
}

export async function docxSections(bytes: Buffer): Promise<Section[]> {
  const xml = await documentXml(bytes);
  const parser = new SaxesParser({ xmlns: true });
  const sections: Section[] = [];
  const headings: string[] = [];
  let body: string[] = [];
  let paragraph: string[] = [];
  let inText = false;
  let root = false;
  let style = "";
  let table: { cells: string[]; header?: string[]; cell: string[] } | undefined;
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
  parser.on("doctype", () => {
    throw invalid("DOCX XML declarations are unsupported");
  });
  parser.on("opentag", (tag) => {
    if (!root) {
      root = true;
      if (
        tag.local !== "document" ||
        ![
          "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
          "http://purl.oclc.org/ooxml/wordprocessingml/main",
        ].includes(tag.uri)
      )
        throw invalid("Invalid DOCX document namespace");
    }
    if (tag.local === "p") {
      paragraph = [];
      style = "";
    }
    if (tag.local === "pStyle")
      style =
        Object.values(tag.attributes).find((a) => a.local === "val")?.value ??
        "";
    if (tag.local === "t") inText = true;
    if (tag.local === "tbl" && !table) table = { cells: [], cell: [] };
  });
  parser.on("text", (text) => {
    if (inText) paragraph.push(text);
  });
  parser.on("closetag", (tag) => {
    if (tag.local === "t") inText = false;
    if (tag.local === "p") {
      const text = normalize(paragraph.join(""));
      if (!text) return;
      if (table) {
        table.cell.push(text);
        return;
      }
      const heading = /^heading\s*([1-9])$/i.exec(style);
      if (heading) {
        flush();
        headings.length = Number(heading[1]);
        headings[headings.length - 1] = text;
      } else body.push(text);
    }
    if (table && tag.local === "tc") {
      table.cells.push(table.cell.join(" "));
      table.cell = [];
    }
    if (table && tag.local === "tr") {
      if (!table.header) {
        table.header = [...table.cells];
        body.push(table.cells.join(" | "));
      } else
        body.push(
          table.cells
            .map((cell, i) =>
              table?.header?.[i] ? table.header[i] + ": " + cell : cell,
            )
            .join(" | "),
        );
      table.cells = [];
    }
    if (table && tag.local === "tbl") table = undefined;
  });
  try {
    parser.write(xml).close();
  } catch {
    throw invalid("Malformed or unsupported DOCX XML");
  }
  flush();
  if (!sections.length) throw invalid("DOCX has no extractable text");
  return sections;
}
