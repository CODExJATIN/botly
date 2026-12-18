import { Redis } from "ioredis";
import { setTimeout as sleep } from "node:timers/promises";
import { AppError } from "../shared/errors.js";

export function redisConnection(
  url: string,
  kind: "cache" | "queue",
  onReconnect: () => void,
) {
  const client = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 3000,
    commandTimeout: kind === "cache" ? 100 : 3000,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    autoResendUnfulfilledCommands: false,
    retryStrategy: (attempt) =>
      Math.min(3000, 100 * 2 ** Math.min(5, attempt)) + Math.random() * 100,
  });
  client.on("error", () => {
    /* Readiness and operation metrics report failures without connection strings. */
  });
  client.on("reconnecting", onReconnect);
  return client;
}
export class DependencyTimeout extends AppError {
  constructor() {
    super("DEPENDENCY_UNAVAILABLE");
  }
}

export async function bounded<T>(
  action: () => Promise<T>,
  timeout: number,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      action(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DependencyTimeout()), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export class Gate {
  private running = 0;
  constructor(private capacity = 32) {}
  async run<T>(action: () => Promise<T>, ms: number): Promise<T> {
    if (this.running >= this.capacity)
      throw new AppError("DEPENDENCY_UNAVAILABLE");
    this.running++;
    const deadline = performance.now() + ms;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await bounded(
            action,
            Math.max(1, deadline - performance.now()),
          );
        } catch (error) {
          if (error instanceof AppError) throw error;
          const status =
            error instanceof Object && "status" in error
              ? Number(error.status)
              : 0;
          const delay = (25 + Math.random() * 25) * 2 ** attempt;
          if (
            (status > 0 && status < 500 && status !== 429) ||
            attempt >= 2 ||
            performance.now() + delay >= deadline
          )
            throw new AppError("DEPENDENCY_UNAVAILABLE");
          await sleep(delay);
        }
      }
    } finally {
      this.running--;
    }
  }
}
