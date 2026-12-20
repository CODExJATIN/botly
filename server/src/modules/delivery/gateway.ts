import type { ProviderObservation } from "../telemetry/contracts.js";
import type { GenerationRequest, LLMProvider } from "../rag/contracts.js";
import { deliveryEvents, providerCircuit, providerUsage } from "./metrics.js";
import { ProviderFailure } from "./failure.js";
import { limits, type Vendor } from "./settings.js";

export type DeliveryProvider = (vendor: Vendor) => LLMProvider | undefined;
type Role = "primary" | "secondary";
type Circuit = {
  running: number;
  failures: number;
  reopenAt: number;
  testing: boolean;
};
const circuits = new Map<string, Circuit>();

function begin(vendor: Vendor, role: Role) {
  const id = vendor + ":" + role;
  let state = circuits.get(id);
  if (!state) {
    state = { running: 0, failures: 0, reopenAt: 0, testing: false };
    circuits.set(id, state);
  }
  if (state.running >= 8 || state.testing || state.reopenAt > Date.now())
    return;
  const wasOpen = state.reopenAt > 0;
  state.testing = wasOpen;
  state.running++;
  return (success: boolean | undefined) => {
    state.running--;
    state.testing = false;
    if (success === true) {
      state.failures = 0;
      state.reopenAt = 0;
    } else if (success === false && (++state.failures >= 3 || wasOpen)) {
      state.reopenAt = Date.now() + 30000;
    }
    providerCircuit.set({ vendor, role }, Number(state.reopenAt > 0));
  };
}

export function deliveryGateway(
  providerFor: DeliveryProvider,
  primary: Vendor,
  secondary?: Vendor,
  degraded = () => {},
  observe?: (event: ProviderObservation) => void,
): LLMProvider {
  let deadline: number | undefined;
  let attempts = 0;
  let selected = primary;
  async function run(vendor: Vendor, input: GenerationRequest) {
    const operation = vendor === primary ? "primary" : "secondary";
    input.signal?.throwIfAborted();
    const available = Math.min(
      limits.providerAttemptMs,
      deadline! - performance.now(),
    );
    if (attempts >= limits.attempts || available <= 0)
      throw new ProviderFailure("timeout");
    const adapter = providerFor(vendor);
    if (!adapter) throw new ProviderFailure("credentials");
    const end = begin(vendor, operation);
    if (!end) {
      deliveryEvents.inc({ operation, result: "circuit_or_limit" });
      throw new ProviderFailure("transient");
    }
    attempts++;
    observe?.({ type: "attempt", vendor });
    deliveryEvents.inc({ operation, result: "attempt" });
    const timeout = new AbortController();
    const signal = input.signal
      ? AbortSignal.any([timeout.signal, input.signal])
      : timeout.signal;
    const timer = setTimeout(
      () => timeout.abort(new ProviderFailure("timeout")),
      Math.ceil(available),
    );
    let settle: boolean | undefined;
    let aborted: (() => void) | undefined;
    try {
      const interrupt = new Promise<never>((_, reject) => {
        aborted = () => reject(signal.reason);
        signal.addEventListener("abort", aborted, { once: true });
      });
      const request: GenerationRequest = {
        instructions:
          "Answer the question using only the supplied verified evidence.",
        message: input.message,
        resolved: input.resolved,
        evidence: input.evidence.map(({ id, input, output }) => ({
          id,
          input,
          output,
          score: 0,
        })),
        history: [],
        grounding: input.grounding,
        signal,
      };
      const result = await Promise.race([adapter.generate(request), interrupt]);
      settle = true;
      if (result.usage) {
        observe?.({ type: "usage", vendor, ...result.usage });
        providerUsage.inc({ vendor, direction: "input" }, result.usage.input);
        providerUsage.inc({ vendor, direction: "output" }, result.usage.output);
      }
      deliveryEvents.inc({ operation, result: "success" });
      return result;
    } catch (error) {
      input.signal?.throwIfAborted();
      const failure = timeout.signal.aborted
        ? new ProviderFailure("timeout")
        : error instanceof ProviderFailure
          ? error
          : new ProviderFailure("malformed");
      settle = failure.kind !== "transient" && failure.kind !== "timeout";
      deliveryEvents.inc({ operation, result: failure.kind });
      throw failure;
    } finally {
      clearTimeout(timer);
      if (aborted) signal.removeEventListener("abort", aborted);
      end(settle);
    }
  }
  return {
    async generate(input) {
      deadline ??= performance.now() + limits.generationMs;
      try {
        return await run(selected, input);
      } catch (error) {
        if (
          attempts >= limits.attempts ||
          !secondary ||
          secondary === selected ||
          selected !== primary ||
          !(error instanceof ProviderFailure) ||
          !["transient", "timeout"].includes(error.kind)
        )
          throw error;
        selected = secondary;
        observe?.({ type: "fallback" });
        degraded();
        deliveryEvents.inc({ operation: "fallback", result: "selected" });
        return run(selected, input);
      }
    },
  };
}
