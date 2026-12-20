import { telemetryRoutes } from "./modules/telemetry/routes.js";
import {
  deliveryApprovalRoutes,
  deliveryRoutes,
} from "./modules/delivery/operator.js";
import { memoryRoutes } from "./modules/memory/operator.js";
import { groundingRoutes } from "./modules/grounding/operator.js";
import { hybridRoutes } from "./modules/hybrid/operator.js";
import { ingestionRoutes } from "./modules/ingestion/routes.js";
import swagger from "swagger-ui-express";
import { openapi } from "./openapi.js";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { env } from "./config/env.js";
import { trace, errors } from "./middleware/operations.js";
import { auth, requireSession } from "./modules/auth/index.js";
import { botRoutes, bots, owner } from "./modules/bots/index.js";
import { dashboardRoutes } from "./modules/dashboard/index.js";
import { chatRoutes, type Providers } from "./modules/conversations/index.js";
import { AppError } from "./shared/errors.js";
import { isReady } from "./config/database.js";
export function createApp(
  providers: Providers,
  write?: Parameters<typeof trace>[0],
) {
  const app = express();
  app.disable("x-powered-by");
  app.use(trace(write));
  app.get("/openapi.json", (_req, res) => res.json(openapi));
  app.use("/docs", swagger.serve, swagger.setup(openapi));
  app.get("/health/live", (_req, res) => res.json({ ok: true }));
  providers.runtime?.routes(app);
  app.use(
    "/operator/delivery",
    express.json({ limit: "128kb" }),
    deliveryRoutes(),
  );
  app.use("/operator/memory", express.json({ limit: "4kb" }), memoryRoutes());
  app.use("/operator/hybrid", express.json({ limit: "4kb" }), hybridRoutes());
  app.use(
    "/operator/grounding",
    express.json({ limit: "4kb" }),
    groundingRoutes(),
  );
  app.get("/health/ready", async (_req, res) => {
    const ok = providers.runtime ? await providers.runtime.ready() : isReady();
    res.status(ok ? 200 : 503).json({ ok });
  });
  app.use(
    "/frontend-api",
    cors({ origin: env.CORS_ORIGIN, credentials: true }),
    (req, _res, next) => {
      if (
        req.method !== "GET" &&
        !env.CORS_ORIGIN.includes(req.get("Origin") ?? "")
      )
        return next(new AppError("FORBIDDEN"));
      next();
    },
    cookieParser(),
    (req, res, next) => {
      const limit =
        env.INGESTION_V2_ENABLED &&
        /^\/bots\/[^/]+\/knowledge\/sources(?:\/[^/]+)?$/.test(req.path)
          ? env.INGESTION_MAX_FILE_SIZE_MB * 1024 ** 2
          : "16kb";
      express.json({ limit })(req, res, next);
    },
  );
  app.use("/frontend-api/auth", auth);
  app.use(
    "/frontend-api",
    requireSession,
    botRoutes(providers.encoder),
    deliveryApprovalRoutes(),
    telemetryRoutes(),
    ingestionRoutes(),
    dashboardRoutes(owner),
  );
  app.use(
    "/bot-api",
    cors({
      exposedHeaders: ["X-Conversation-Token", "X-Request-Id"],
      origin(origin, done) {
        if (!origin || env.CORS_ORIGIN.includes(origin))
          return done(null, true);
        bots
          .allowsOrigin(origin)
          .then((found) =>
            found ? done(null, true) : done(new AppError("FORBIDDEN")),
          )
          .catch(done);
      },
    }),
    express.json({ limit: "16kb" }),
    chatRoutes(providers),
  );
  app.use((_req, _res, next) => next(new AppError("NOT_FOUND")));
  app.use(errors);
  return app;
}
