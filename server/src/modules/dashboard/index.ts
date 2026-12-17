import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { endpoint, keyOf } from "../../shared/http.js";
import * as stats from "./service.js";
export function dashboardRoutes(owner: RequestHandler) {
  const router = Router();
  router.get(
    "/getDashboard",
    owner,
    endpoint(200, "dashboard document fetched", (r) =>
      stats.dashboard(keyOf(r)),
    ),
  );
  router.get(
    "/getRefinedDashboard",
    owner,
    endpoint(201, "refined data ", (r) => stats.summary(keyOf(r))),
  );
  router.post(
    "/getMFAQs",
    owner,
    endpoint(201, "most frequently asked questions", (r) =>
      stats.frequent(keyOf(r)),
    ),
  );
  router.post(
    "/addRatings",
    owner,
    endpoint(200, "rating added sucessfully", (r) =>
      stats.rate(
        keyOf(r),
        z.coerce.number().int().min(1).max(5).parse(r.body?.rating),
      ),
    ),
  );
  return router;
}
export { analytics } from "./repository.js";
