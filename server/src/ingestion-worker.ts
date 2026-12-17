import { warmEncoder } from "./modules/ingestion/indexing.js";
import { sweep } from "./modules/ingestion/maintenance.js";
import { env } from "./config/env.js";
import { connect, disconnect } from "./config/database.js";
import { ingestionQueue } from "./modules/ingestion/queue.js";
import { publish } from "./modules/ingestion/publication.js";
import { logger } from "./middleware/operations.js";

if (!env.INGESTION_WORKER_ENABLED)
  throw new Error("Ingestion worker is disabled");
await connect();
await warmEncoder();
const close = ingestionQueue(publish);
logger.info("Ingestion worker started");
let cleanup: Promise<void> | undefined;
const periodic = setInterval(() => {
  cleanup ??= sweep()
    .catch(() => logger.warn("Ingestion cleanup will retry"))
    .finally(() => {
      cleanup = undefined;
    });
}, 60000);
async function stop() {
  clearInterval(periodic);
  const hardStop = setTimeout(() => process.exit(1), 19500);
  hardStop.unref();
  await close();
  await cleanup;
  await disconnect();
  clearTimeout(hardStop);
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
