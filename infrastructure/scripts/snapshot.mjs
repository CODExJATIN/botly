import { readFileSync } from "node:fs";
import mongoose from "mongoose";
import { Redis } from "ioredis";
import { createHash } from "node:crypto";
const env = process.env;
const base =
  env.QDRANT_URL +
  "/collections/" +
  (env.QDRANT_COLLECTION || "botly_knowledge_minilm_v1");
async function call(path, method = "GET", body) {
  const r = await fetch(base + path, {
    method,
    headers: {
      "api-key": env.QDRANT_API_KEY,
      ...(typeof body === "string"
        ? { "Content-Type": "application/json" }
        : {}),
    },
    body,
  });
  if (!r.ok) throw Error("Snapshot operation failed " + r.status);
  return r;
}
const action = process.argv[1];
if (action === "save") {
  const { result } = await (await call("/snapshots", "POST")).json();
  const path = "/snapshots/" + encodeURIComponent(result.name);
  process.stdout.write(Buffer.from(await (await call(path)).arrayBuffer()));
  await call(path, "DELETE");
} else if (action === "load") {
  const form = new FormData();
  form.append("snapshot", new Blob([readFileSync(0)]), "backup.snapshot");
  await call("/snapshots/upload?priority=snapshot", "POST", form);
} else {
  await mongoose.connect(env.MONGODB_URL);
  const docs = {};
  for (const c of (await mongoose.connection.db.collections()).sort((a, b) =>
    a.collectionName.localeCompare(b.collectionName),
  ))
    docs[c.collectionName] = await c.countDocuments();
  await mongoose.disconnect();
  const queue = new Redis(env.REDIS_QUEUE_URL);
  // BullMQ creates expiring coordination keys. These are recreated after restore.
  const keys = new Set();
  let cursor = "0";
  try {
    do {
      const [next, names] = await queue.scan(cursor, "COUNT", 256);
      cursor = next;
      if (!names.length) continue;
      const batch = queue.pipeline();
      for (const name of names) batch.pttl(name);
      const ttl = await batch.exec();
      names.forEach((name, index) => {
        const result = ttl[index];
        if (result[0]) throw Error("Queue state could not be verified");
        if (result[1] === -1) keys.add(name);
      });
    } while (cursor !== "0");
  } finally {
    queue.disconnect();
  }
  const jobs = keys.size;
  const queueIds = createHash("sha256")
    .update(JSON.stringify([...keys].sort()))
    .digest("hex");
  const sources = [];
  let offset;
  do {
    const { result } = await (
      await call(
        "/points/scroll",
        "POST",
        JSON.stringify({
          limit: 256,
          offset,
          with_payload: ["sourceId"],
          with_vector: false,
        }),
      )
    ).json();
    for (const p of result.points) sources.push([p.id, p.payload.sourceId]);
    offset = result.next_page_offset;
  } while (offset != null);
  console.log(
    JSON.stringify({
      docs,
      jobs,
      queueIds,
      vectors: sources.length,
      ids: createHash("sha256").update(JSON.stringify(sources)).digest("hex"),
    }),
  );
}
