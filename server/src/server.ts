import { Conversations } from "./modules/memory/store.js";
import { runtime } from "./infrastructure/runtime.js";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { connect, disconnect } from "./config/database.js";
import * as providers from "./providers/index.js";
import { logger } from "./middleware/operations.js";
await connect()
  .then(() => Conversations.init())
  .catch(() => {
    logger.error("Database initialization failed");
    process.exit(1);
  });
const services = runtime(env);
const server = createApp({
  ...providers,
  runtime: services,
  cache: services.cache,
}).listen(env.PORT, env.HOST, (error?: Error) => {
  if (error) {
    logger.error({ port: env.PORT }, "Could not bind HTTP listener");
    void disconnect().finally(() => process.exit(1));
    return;
  }
  logger.info({ port: env.PORT }, "Listening");
});
function shutdown() {
  const deadline = setTimeout(() => {
    server.closeAllConnections();
    process.exit(1);
  }, 20000);
  deadline.unref();
  server.close(async () => {
    await services.close();
    await disconnect();
    clearTimeout(deadline);
  });
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
