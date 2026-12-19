export const status = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  CONVERSATION_RESTART: 403,
  BOT_NOT_FOUND: 404,
  NOT_FOUND: 404,
  STREAM_DISABLED: 404,
  CONFLICT: 409,
  TOO_LARGE: 413,
  RATE_LIMIT: 429,
  EMBEDDING_FAILED: 503,
  RETRIEVAL_FAILED: 503,
  DEPENDENCY_UNAVAILABLE: 503,
  LLM_TIMEOUT: 504,
  PROVIDER_UNAVAILABLE: 502,
  INTERNAL: 500,
} as const;
export class AppError extends Error {
  constructor(
    readonly code: keyof typeof status,
    message: string = code,
  ) {
    super(message);
  }
}
