import { Bot } from "../models/bot.model.js";
import express from "express";
import {
  addRatings,
  getDashboard,
  mostFrequentlyAskedQuestions,
  refinedDashboard,
} from "../controllers/dashboard.controller.js";

const dashboardRouter = express.Router();
dashboardRouter.use(
  ["/getDashboard", "/addRatings", "/getRefinedDashboard", "/getMFAQs"],
  async (req, res, next) => {
    const apikey = req.get("apikey");
    if (!apikey || !(await Bot.exists({ apikey, ownerid: req.user._id })))
      return res.sendStatus(404);
    next();
  },
);

dashboardRouter.get(
  "/getDashboard",
  express.json({ limit: "16kb" }),
  getDashboard,
);
dashboardRouter.post(
  "/addRatings",
  express.json({ limit: "16kb" }),
  addRatings,
);
dashboardRouter.get(
  "/getRefinedDashboard",
  express.json({ limit: "16kb" }),
  refinedDashboard,
);
dashboardRouter.post(
  "/getMFAQs",
  express.json({ limit: "16kb" }),
  mostFrequentlyAskedQuestions,
);

export { dashboardRouter };
