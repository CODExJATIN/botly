import { telemetryIndexes } from "../modules/telemetry/store.js";
import { hybridIndexes } from "../modules/hybrid/repository.js";
import { indexes } from "../modules/ingestion/store.js";
import mongoose from "mongoose";
import { env } from "./env.js";
import { User } from "../modules/auth/repository.js";
export const isReady = () => mongoose.connection.readyState === 1;
export async function connect() {
  await mongoose.connect(env.MONGODB_URL, { serverSelectionTimeoutMS: 10000 });
  await User.init();
  if (env.RAG_ANALYTICS_ENABLED) await telemetryIndexes();
  if (env.INGESTION_V2_ENABLED) await indexes();
  if (env.HYBRID_SEARCH_ENABLED) await hybridIndexes();
}
export const disconnect = () => mongoose.disconnect();
