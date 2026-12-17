import { randomBytes } from "node:crypto";
Object.assign(process.env, {
  NODE_ENV: "test",
  JWT_SECRET: randomBytes(48).toString("hex"),
  CORS_ORIGIN: "http://localhost:3000",
  GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
  MONGODB_URL: "mongodb://127.0.0.1/test",
  LLM_PROVIDER: "bot",
});
