import type { Response } from "express";
import { AppError } from "../../shared/errors.js";
import { protocol, type Delivery, type Final } from "./contracts.js";
import { deliveryEvents, deliveryLatency } from "./metrics.js";
import { limits } from "./settings.js";

let openStreams = 0;
export async function stream(
  res: Response,
  run: (delivery: Delivery) => Promise<Final>,
) {
  if (openStreams >= 64) throw new AppError("RATE_LIMIT");
  openStreams++;
  const started = performance.now();
  const controller = new AbortController();
  const abort = () => controller.abort(new AppError("DEPENDENCY_UNAVAILABLE"));
  const deadline = setTimeout(abort, limits.streamMs);
  const closed = () => {
    if (!res.writableFinished) abort();
  };
  res.once("close", closed);
  let opened = false;
  let measured = false;
  let heartbeat: NodeJS.Timeout | undefined;
  const connected = () => !res.destroyed && !res.writableEnded;
  const write = (event: string, data: object) => {
    if (connected())
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const accepted = () => {
    controller.signal.throwIfAborted();
    if (opened) return;
    opened = true;
    res.status(200).set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    write("accepted", { protocol });
    heartbeat = setInterval(() => {
      if (connected() && !res.writableNeedDrain) res.write(": heartbeat\n\n");
    }, limits.heartbeatMs);
  };
  const progress: Delivery["progress"] = (stage) => {
    if (controller.signal.aborted) return;
    if (!measured) {
      measured = true;
      deliveryLatency.observe(
        { stage: "progress" },
        (performance.now() - started) / 1000,
      );
    }
    write("progress", { stage });
  };
  try {
    const final = await run({ accepted, progress, signal: controller.signal });
    accepted();
    if (final.meta.outcome === "answer") {
      deliveryLatency.observe(
        { stage: "verified_text" },
        (performance.now() - started) / 1000,
      );
      // The whole reply was validated and committed before this point. Limit
      // frame size without splitting UTF-16 surrogate pairs.
      const characters = Array.from(final.reply);
      for (let i = 0; i < characters.length; i += 128)
        write("delta", { text: characters.slice(i, i + 128).join("") });
    }
    write("final", final);
    deliveryEvents.inc({ operation: "stream", result: final.meta.outcome });
  } catch (error) {
    if (!opened) {
      if (!connected()) return;
      throw error;
    }
    if (connected())
      write("error", {
        code: error instanceof AppError ? error.code : "INTERNAL",
      });
    deliveryEvents.inc({
      operation: "stream",
      result: connected() ? "error" : "disconnect",
    });
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    res.off("close", closed);
    if (opened && connected()) res.end();
    openStreams--;
  }
}
