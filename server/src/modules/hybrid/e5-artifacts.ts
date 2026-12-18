import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AppError } from "../../shared/errors.js";

export async function verifyE5(path: string) {
  const manifest = await readFile(
    new URL("../../../benchmarks/e5.sha256", import.meta.url),
    "utf8",
  );
  for (const line of manifest.trim().split("\n")) {
    const [expected, file] = line.split(/\s+/);
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(
      resolve(path, file.replace(/^\.cache\/e5\//, "")),
    ))
      hash.update(bytes);
    if (hash.digest("hex") !== expected)
      throw new AppError("CONFLICT", "E5 artifact checksum mismatch");
  }
}
