// Disposable local data only. Never use a configured production database here.
import { MongoMemoryServer } from "mongodb-memory-server-core";

const db = await MongoMemoryServer.create();
process.env.MONGODB_URL = db.getUri("botly_preview");
process.env.HOST = "127.0.0.1";
await import("../dist/server.js");
