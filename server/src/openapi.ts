type Schema = Record<string, unknown>;
const string = { type: "string" };
const text = { ...string, minLength: 1 };
const array = (items: Schema) => ({ type: "array", items });
const object = (properties: Schema, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
});
const row = object({ input: text, output: text });
const knowledge = { ...array(row), minItems: 1, maxItems: 500 };
const credentials = object({
  email: { ...text, format: "email" },
  password: { ...text, maxLength: 128, format: "password" },
});
const profile = object({
  user: object({ id: string, email: string, username: string }),
});
const details = {
  botname: text,
  description: text,
  language: text,
  responsestyle: text,
  targetaudience: text,
  model: text,
  capabilities: array(text),
  restrictedtopics: array(text),
};
const bot = object({ ...details, apikey: string, websitecontext: array(row) }, [
  "apikey",
  "botname",
]);
const creation = {
  ...object(
    {
      botName: text,
      botType: text,
      model: text,
      description: text,
      targetAudience: text,
      responseStyle: text,
      capabilities: array(text),
      websiteUrl: text,
      language: text,
      restrictedTopics: array(text),
      manualContext: knowledge,
      jsonContext: { oneOf: [knowledge, string] },
      csvContext: { oneOf: [knowledge, string] },
    },
    [
      "botName",
      "botType",
      "model",
      "description",
      "targetAudience",
      "responseStyle",
      "capabilities",
      "websiteUrl",
    ],
  ),
  anyOf: ["manualContext", "csvContext", "jsonContext"].map((name) => ({
    required: [name],
  })),
  example: {
    botName: "Returns",
    botType: "FAQ Bot",
    model: "Gemini",
    description: "Help with returns",
    targetAudience: "Buyers",
    responseStyle: "Concise",
    capabilities: ["Returns"],
    websiteUrl: "https://example.org",
    manualContext: [{ input: "Return period?", output: "30 days" }],
  },
};
const token = {
  name: "X-Conversation-Token",
  in: "header",
  schema: { type: "string", pattern: "^[a-f0-9]{64}$" },
  description:
    "Omit to start a new conversation. Keep private and reuse only for this bot and visitor.",
};
const paths: Record<string, Schema> = {};
const json = (schema: Schema) => ({ "application/json": { schema } });
const error = {
  description: "Request rejected",
  content: json(
    object({
      statusCode: { type: "integer" },
      code: string,
      message: string,
      requestId: string,
      success: { const: false },
    }),
  ),
};
function operation(
  path: string,
  method: "get" | "post",
  summary: string,
  code: number,
  data: Schema,
  access: "public" | "session" | "owner" | "chat",
  body?: Schema,
) {
  const auth = path.includes("/auth/");
  const chat = access === "chat";
  const raw = auth || path.startsWith("/health/");
  const content = json(
    raw
      ? data
      : object({
          statusCode: { const: code },
          success: { const: true },
          message: string,
          data,
        }),
  );
  const response = {
    description: summary,
    ...(code === 204 ? {} : { content }),
    headers: {
      "X-Request-Id": { schema: string },
      ...(chat ? { "X-Conversation-Token": { schema: token.schema } } : {}),
      ...(auth && method === "post"
        ? {
            "Set-Cookie": {
              schema: string,
              description: "HTTP-only workspace session or expiry",
            },
          }
        : {}),
    },
  };
  paths[path] = {
    [method]: {
      summary,
      operationId: path.split("/").pop(),
      security:
        access === "public"
          ? []
          : [
              access === "owner"
                ? { session: [], botKey: [] }
                : chat
                  ? { botKey: [] }
                  : { session: [] },
            ],
      ...(chat ? { parameters: [token] } : {}),
      ...(body
        ? {
            requestBody: {
              required: true,
              content: path.endsWith("/botTest")
                ? { "multipart/form-data": { schema: body } }
                : json(body),
            },
          }
        : {}),
      responses: {
        [code]: response,
        400: error,
        401: error,
        403: error,
        404: error,
        409: error,
        413: error,
        429: error,
        ...(path === "/health/ready"
          ? {
              503: { description: "Database unavailable", content: json(data) },
            }
          : {}),
        default: error,
      },
    },
  };
}
const prefix = "/frontend-api/";
const auth = prefix + "auth/";
operation(
  auth + "config",
  "get",
  "Read Google client configuration",
  200,
  object({ googleClientId: { type: ["string", "null"] } }),
  "public",
);
operation(
  auth + "session",
  "get",
  "Read signed-in profile",
  200,
  profile,
  "session",
);
operation(
  auth + "logout",
  "post",
  "Invalidate account sessions",
  204,
  {},
  "public",
);
operation(
  auth + "login",
  "post",
  "Sign in with email",
  200,
  profile,
  "public",
  credentials,
);
operation(
  auth + "register",
  "post",
  "Register a password account",
  200,
  profile,
  "public",
  object({
    email: { ...text, format: "email" },
    password: { ...text, minLength: 12, maxLength: 128, format: "password" },
  }),
);
operation(
  auth + "google",
  "post",
  "Exchange a Google ID token",
  200,
  profile,
  "public",
  object({ credential: text }),
);
operation(
  prefix + "getBot",
  "get",
  "List owned bots",
  200,
  array(bot),
  "session",
);
operation(
  prefix + "botForm",
  "post",
  "Create a bot and return its key",
  201,
  string,
  "session",
  creation,
);
operation(
  prefix + "botTest",
  "post",
  "Parse an input/output CSV (1 MiB maximum)",
  201,
  knowledge,
  "session",
  object({ file: { type: "string", format: "binary" } }),
);
operation(
  prefix + "addContext",
  "post",
  "Append FAQ rows",
  200,
  object({}),
  "owner",
  knowledge,
);
operation(
  prefix + "updateBot",
  "post",
  "Edit bot settings",
  200,
  bot,
  "owner",
  { ...object(details, []), additionalProperties: false, minProperties: 1 },
);
operation(
  prefix + "revoke",
  "post",
  "Rotate an owned bot key",
  200,
  string,
  "session",
  object({ oldApiKey: text }),
);
operation(
  prefix + "getDashboard",
  "get",
  "Read a dashboard document",
  200,
  { type: "object" },
  "owner",
);
operation(
  prefix + "getRefinedDashboard",
  "get",
  "Read aggregate analytics",
  201,
  object({
    totalRequests: { type: "integer" },
    requesttimestamps: array(string),
    averageRating: { type: ["number", "null"] },
    avgResponseTime: { type: ["number", "null"] },
    ratingBreakdown: { type: "object" },
  }),
  "owner",
);
operation(
  prefix + "getMFAQs",
  "post",
  "List common questions",
  201,
  array(object({ representative: string, count: { type: "integer" } })),
  "owner",
);
operation(
  prefix + "addRatings",
  "post",
  "Record a bot rating",
  200,
  object({}),
  "owner",
  object({ rating: { type: "integer", minimum: 1, maximum: 5 } }),
);
operation(
  "/bot-api/botResponse",
  "post",
  "Generate a chat reply",
  201,
  string,
  "chat",
  object({
    userMessage: {
      ...text,
      maxLength: 8000,
      example: "What is the return period?",
    },
  }),
);
for (const route of ["live", "ready"])
  operation(
    "/health/" + route,
    "get",
    route,
    200,
    object({ ok: { type: "boolean" } }),
    "public",
  );
for (const path of ["/health/dependencies", "/metrics"])
  paths[path] = {
    get: {
      security: [{ operator: [] }],
      responses: {
        200: { description: "Operator diagnostics" },
        403: { description: "Forbidden" },
        404: { description: "Disabled" },
      },
    },
  };
export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Botly API",
    version: "1.0.0",
    description:
      "Workspace mutations require an allowed Origin. Public chat never uses the workspace cookie. Readiness returns 503 with ok=false during database outages.",
  },
  components: {
    securitySchemes: {
      operator: { type: "http", scheme: "bearer" },
      session: { type: "apiKey", in: "cookie", name: "botly_session" },
      botKey: { type: "apiKey", in: "header", name: "apikey" },
    },
  },
  paths,
};
