import { randomUUID, createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { AppError } from "../../shared/errors.js";

export function blobStorage(root: string, maxBytes: number) {
  function path(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new AppError("VALIDATION_ERROR");
    return join(root, id);
  }
  return {
    async put(readable: Readable) {
      await mkdir(root, { mode: 0o700, recursive: true });
      const blob = randomUUID();
      const file = await open(path(blob), "wx", 0o600);
      const hash = createHash("sha256");
      let bytes = 0;
      const sink = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > maxBytes) return callback(new AppError("TOO_LARGE"));
          hash.update(chunk);
          void file.writeFile(chunk).then(() => callback(), callback);
        },
      });
      try {
        await pipeline(readable, sink);
        await file.sync();
        await file.close();
        if (!bytes) throw new AppError("VALIDATION_ERROR");
        return { blob, checksum: hash.digest("hex") };
      } catch (error) {
        await file.close().catch(() => {});
        await unlink(path(blob));
        throw error;
      }
    },
    async open(id: string) {
      const file = await open(
        path(id),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      return file.createReadStream();
    },
    async exists(id: string) {
      try {
        const file = await open(
          path(id),
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        await file.close();
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    },
    delete(id: string) {
      return unlink(path(id));
    },
  };
}
