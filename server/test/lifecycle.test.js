import { it, expect } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { MongoMemoryServer } from "mongodb-memory-server-core";
it("starts compiled output, serves readiness and exits cleanly on SIGTERM", async () => {
  const db = await MongoMemoryServer.create();
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  await once(probe, "close");
  const child = spawn(process.execPath, ["dist/server.js"], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      MONGODB_URL: db.getUri(),
    },
  });
  const exit = once(child, "exit");
  try {
    for await (const chunk of child.stdout) {
      if (chunk.toString().includes("Listening")) break;
    }
    const res = await fetch("http://127.0.0.1:" + port + "/health/ready");
    expect(res.status).toBe(200);
    child.kill("SIGTERM");
    expect(await exit).toEqual([0, null]);
  } finally {
    child.kill();
    await db.stop();
  }
});
