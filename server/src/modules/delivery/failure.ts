import { AppError } from "../../shared/errors.js";

export type FailureKind =
  "transient" | "timeout" | "refused" | "credentials" | "invalid" | "malformed";
export class ProviderFailure extends AppError {
  constructor(readonly kind: FailureKind) {
    super(kind === "timeout" ? "LLM_TIMEOUT" : "PROVIDER_UNAVAILABLE");
  }
}
export function responseFailure(status: number): FailureKind {
  if (status === 401 || status === 403) return "credentials";
  if (status === 408) return "timeout";
  if ([429, 500, 502, 503, 504].includes(status)) return "transient";
  return "invalid";
}
