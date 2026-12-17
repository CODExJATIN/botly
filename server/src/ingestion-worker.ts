import { env } from "./config/env.js";
import { connect, disconnect } from "./config/database.js";
import { ingestionQueue } from "./modules/ingestion/queue.js";
import { publish } from "./modules/ingestion/publication.js";
import { logger } from "./middleware/operations.js";

if (!env.INGESTION_WORKER_ENABLED)
  throw new Error("Ingestion worker is disabled");
await connect();
const close = ingestionQueue(publish);
logger.info("Ingestion worker started");
async function stop() {
  await close();
  await disconnect();
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
