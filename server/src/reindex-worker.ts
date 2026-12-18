import { env } from "./config/env.js";
import { connect, disconnect } from "./config/database.js";
import { logger } from "./middleware/operations.js";
import { reindexQueue } from "./modules/hybrid/reindex-queue.js";

if (!env.HYBRID_SEARCH_ENABLED)
  throw new Error("Hybrid reindexing is disabled");
await connect();
const close = reindexQueue();
logger.info("Hybrid reindex worker started");
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => process.exit(1), 19000);
  deadline.unref();
  try {
    await close();
    await disconnect();
  } finally {
    clearTimeout(deadline);
  }
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
