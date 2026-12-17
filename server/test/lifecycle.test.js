import { it, expect } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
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
    for await (const chunk of child.stdout.iterator({
      destroyOnReturn: false,
    })) {
      if (chunk.toString().includes("Listening")) break;
    }
    const res = await fetch("http://127.0.0.1:" + port + "/health/ready");
    expect(res.status).toBe(200);
    // Use HTTP 100 Continue to prove the server accepted a request before SIGTERM.
    const inFlight = request({
      host: "127.0.0.1",
      port,
      path: "/frontend-api/auth/logout",
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        Expect: "100-continue",
        "Content-Length": 2,
        "Content-Type": "application/json",
        Connection: "close",
      },
    });
    const response = once(inFlight, "response");
    const accepted = once(inFlight, "continue");
    inFlight.flushHeaders();
    await accepted;
    child.kill("SIGTERM");
    inFlight.end("{}");
    const [completed] = await response;
    completed.resume();
    expect(completed.statusCode).toBe(204);
    expect(await exit).toEqual([0, null]);
    await expect(
      fetch("http://127.0.0.1:" + port + "/health/live"),
    ).rejects.toThrow();
  } finally {
    child.kill();
    await db.stop();
  }
});
