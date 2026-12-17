import mongoose from "mongoose";
import { env } from "./env.js";
import { User } from "../modules/auth/repository.js";
export const isReady = () => mongoose.connection.readyState === 1;
export async function connect() {
  await mongoose.connect(env.MONGODB_URL, { serverSelectionTimeoutMS: 10000 });
  await User.init();
}
export const disconnect = () => mongoose.disconnect();
