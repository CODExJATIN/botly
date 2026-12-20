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
const groundingHeader = {
  in: "header",
  name: "X-Botly-Response-Format",
  required: false,
  schema: { enum: ["grounded-v1"] },
  description:
    "Opt in to grounding metadata when the bot is serving a grounded pilot",
};
const citationNumber = { type: "integer", minimum: 1 };
const groundingMeta = object({
  outcome: { enum: ["answer", "clarify", "abstain", "restricted"] },
  citations: array(
    object(
      {
        number: citationNumber,
        label: string,
        url: { type: "string", format: "uri" },
      },
      ["number", "label"],
    ),
  ),
  claims: array(object({ text: string, citations: array(citationNumber) })),
});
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
      : object(
          {
            statusCode: { const: code },
            success: { const: true },
            message: string,
            data,
            ...(chat ? { meta: groundingMeta } : {}),
          },
          chat ? ["statusCode", "success", "message", "data"] : undefined,
        ),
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
      ...(chat
        ? {
            parameters: [
              token,
              groundingHeader,
              {
                name: "Idempotency-Key",
                in: "header",
                schema: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,128}$" },
                description:
                  "Optional for existing durable conversations. Reuse only to retry the same request.",
              },
            ],
          }
        : {}),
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
for (const [path, method, summary] of [
  [
    "/bot-api/conversation/reset",
    "post",
    "Revoke a conversation and keep its transcript",
  ],
  [
    "/bot-api/conversation",
    "delete",
    "Revoke and delete a conversation transcript",
  ],
]) {
  paths[path] = {
    [method]: {
      summary,
      security: [{ botKey: [] }],
      parameters: [
        {
          ...token,
          required: true,
          description: "Visitor credential for this bot and conversation.",
        },
      ],
      responses: {
        204: { description: "Operation completed" },
        403: error,
        404: error,
        429: error,
      },
    },
  };
}
paths["/bot-api/delivery"] = {
  get: {
    summary: "Discover opt-in streaming support",
    security: [{ botKey: [] }],
    responses: {
      200: {
        description: "Supported delivery protocol",
        content: json(object({ stream: { enum: ["botly-sse-v1", null] } })),
      },
      404: error,
      429: error,
    },
  },
};
paths["/bot-api/botResponse/stream"] = {
  post: {
    summary: "Stream progress and verified replies using botly-sse-v1",
    security: [{ botKey: [] }],
    parameters: [
      token,
      {
        name: "Idempotency-Key",
        in: "header",
        schema: { type: "string", pattern: "^[A-Za-z0-9_.-]{1,128}$" },
      },
    ],
    requestBody: {
      required: true,
      content: json(object({ userMessage: { ...text, maxLength: 8000 } })),
    },
    responses: {
      200: {
        description:
          "SSE accepted, progress, delta, final and error events. Final carries reply, token and grounded metadata.",
        content: { "text/event-stream": { schema: string } },
      },
      400: error,
      403: error,
      404: error,
      409: error,
      429: error,
      default: error,
    },
  },
};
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
paths["/frontend-api/bots/{botId}/rag-analytics"] = {
  get: {
    summary: "Read owner-scoped answer analytics",
    security: [{ session: [] }],
    parameters: [
      { name: "botId", in: "path", required: true, schema: string },
      { name: "period", in: "query", schema: { enum: ["24h", "7d", "30d"] } },
    ],
    responses: {
      200: {
        description: "Bounded answer, latency and provider aggregates",
        content: json({ type: "object" }),
      },
      400: error,
      401: error,
      404: error,
    },
  },
};
const ingestionBase = "/frontend-api/bots/{botId}";
for (const [method, path, summary, code] of [
  ["post", "/knowledge/website", "Submit public website or sitemap", 202],
  ["put", "/knowledge/website/{sourceId}", "Replace a website source", 202],
  ["get", "/knowledge/sources", "List knowledge sources", 200],
  ["post", "/knowledge/sources", "Submit knowledge", 202],
  ["get", "/knowledge/sources/{sourceId}", "Read source metadata", 200],
  ["put", "/knowledge/sources/{sourceId}", "Replace knowledge source", 202],
  ["delete", "/knowledge/sources/{sourceId}", "Remove knowledge source", 204],
  ["get", "/ingestion/jobs", "List ingestion jobs", 200],
  ["get", "/ingestion/jobs/{jobId}", "Read ingestion progress", 200],
  ["post", "/ingestion/jobs/{jobId}/retry", "Retry ingestion job", 200],
  ["post", "/ingestion/jobs/{jobId}/cancel", "Cancel ingestion job", 200],
  ["get", "/knowledge/versions", "List knowledge versions", 200],
  [
    "post",
    "/knowledge/versions/{version}/rollback",
    "Roll back knowledge",
    200,
  ],
] as const) {
  const full = ingestionBase + path;
  const upload = code === 202;
  const parameters: Schema[] = [...full.matchAll(/\{(\w+)\}/g)].map(
    ([, name]) => ({
      name,
      in: "path",
      required: true,
      schema: name === "version" ? { type: "integer", minimum: 1 } : string,
    }),
  );
  if (upload)
    parameters.push({
      name: "Idempotency-Key",
      in: "header",
      schema: { type: "string", maxLength: 128 },
    });
  paths[full] = {
    ...paths[full],
    [method]: {
      summary,
      security: [{ session: [] }],
      parameters,
      ...(upload
        ? {
            requestBody: {
              required: true,
              content: path.startsWith("/knowledge/website")
                ? json(
                    object({ url: string, sitemap: { type: "boolean" } }, [
                      "url",
                    ]),
                  )
                : {
                    ...json(array(object({ input: string, output: string }))),
                    "multipart/form-data": {
                      schema: object({
                        file: { type: "string", format: "binary" },
                      }),
                    },
                  },
            },
          }
        : {}),
      responses: {
        [code]: {
          description: summary,
          ...(code === 204
            ? {}
            : {
                content: json(
                  upload
                    ? object({ jobId: string })
                    : { type: ["object", "array"] },
                ),
              }),
        },
        400: error,
        401: error,
        403: error,
        404: error,
        409: error,
        413: error,
        429: error,
        503: error,
      },
    },
  };
}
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
