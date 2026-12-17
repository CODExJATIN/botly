import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { env } from "../../config/env.js";
import { blobStorage } from "./blob.js";
import { Bot } from "../bots/repository.js";
import { vectorIndex } from "./indexing.js";
import { activeStates, store } from "./store.js";
import { exclusive } from "./admission.js";
import { botKey } from "./publication.js";

export async function sweep() {
  const { versions, chunks, jobs, sources, locks } = store();
  const now = Date.now();
  const old = new Date(now - 86400000);
  await locks.deleteMany({ _id: /^heartbeat\//, until: { $lt: old } });
  for (const row of await versions
    .find({ createdAt: { $lt: old } })
    .sort({ createdAt: 1 })
    .limit(100)
    .toArray()) {
    const scope = { tenantId: row.tenantId, botId: row.botId };
    await exclusive(botKey(scope), async () => {
      const bot = await Bot.findOne({
        _id: row.botId,
        ownerid: row.tenantId,
      }).lean();
      if (bot?.ingestionVersion === row.version) return;
      if (
        await jobs.findOne({
          ...scope,
          candidate: row.version,
          status: { $in: activeStates },
        })
      )
        return;
      const recent = await versions
        .find({
          ...scope,
          version: { $ne: bot?.ingestionVersion ?? 0 },
          publishedAt: { $gte: new Date(now - 7 * 86400000) },
        })
        .sort({ publishedAt: -1 })
        .limit(2)
        .toArray();
      if (recent.some((version) => version.version === row.version)) return;
      const index = vectorIndex(scope, row.version);
      await index.db.deleteVersion(index.partition);
      await chunks.deleteMany({ ...scope, version: row.version });
      await versions.deleteOne({ ...scope, version: row.version });
    });
  }
  // Failed, unacknowledged admissions can leave an unreferenced file.
  const root = env.INGESTION_BLOB_DIR;
  const names = await readdir(root).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  const storage = blobStorage(root, env.INGESTION_MAX_FILE_SIZE_MB * 1024 ** 2);
  for (const name of names.filter((x) => /^[a-f0-9-]{36}$/.test(x))) {
    if ((await stat(join(root, name))).mtimeMs > +old) continue;
    if (
      (await jobs.findOne({ "input.blob": name })) ||
      (await sources.findOne({ blob: name }))
    )
      continue;
    await storage.delete(name);
  }
}
