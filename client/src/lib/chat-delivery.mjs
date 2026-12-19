const outcomes = new Set(["answer", "clarify", "abstain", "restricted"]);
export const progressText = {
  retrieval: "Looking up relevant sources…",
  generation: "Checking the answer against sources…",
  delivery: "Preparing the verified reply…",
};

function failure(code = "INTERNAL") {
  return Object.assign(new Error("Chat request failed"), { code });
}

export async function readChatStream(body, updates = {}) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let accepted = false;
  let terminal;
  let text = "";
  function frame(block) {
    if (block.startsWith(":")) return;
    const match = /^event: ([a-z]+)\r?\ndata: ([^\r\n]+)$/.exec(block);
    if (!match || terminal) throw failure();
    const data = JSON.parse(match[2]);
    if (match[1] === "accepted" && !accepted && data.protocol === "botly-sse-v1") {
      accepted = true;
      updates.accepted?.();
    } else if (!accepted) {
      throw failure();
    } else if (match[1] === "progress" && Object.hasOwn(progressText, data.stage)) {
      updates.progress?.(progressText[data.stage]);
    } else if (match[1] === "delta" && typeof data.text === "string") {
      text += data.text;
      if (text.length > 8000) throw failure();
      updates.delta?.(text);
    } else if (match[1] === "error" && typeof data.code === "string") {
      throw failure(data.code);
    } else if (match[1] === "final" && typeof data.reply === "string" &&
        /^[a-f0-9]{64}$/.test(data.token ?? "") &&
        outcomes.has(data.meta?.outcome) &&
        Array.isArray(data.meta?.claims) &&
        Array.isArray(data.meta?.citations) &&
        (data.meta.outcome === "answer" ? text === data.reply : !text)) {
      terminal = data;
    } else {
      throw failure();
    }
  }
  try {
    for (;;) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      let separator;
      while ((separator = /\r?\n\r?\n/.exec(pending))) {
        if (separator.index > 65536) throw failure();
        frame(pending.slice(0, separator.index));
        pending = pending.slice(separator.index + separator[0].length);
      }
      if (pending.length > 65536) throw failure();
      if (done) {
        if (pending || !terminal) throw failure();
        return terminal;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function errorCode(response) {
  return (await response.json().catch(() => null))?.code;
}

export async function sendChat({ endpoint, apikey, message, token, idempotency, signal, updates, stream = true }) {
  const headers = { apikey, "Content-Type": "application/json", "X-Botly-Response-Format": "grounded-v1" };
  if (token) headers["X-Conversation-Token"] = token;
  const body = JSON.stringify({ userMessage: message });
  if (stream && typeof ReadableStream !== "undefined") {
    const capability = await fetch(endpoint + "/delivery", { headers: { apikey }, signal });
    if (!capability.ok && capability.status !== 404) throw failure(await errorCode(capability));
    if (capability.ok && (await capability.json()).stream === "botly-sse-v1") {
      const streamHeaders = { ...headers, Accept: "text/event-stream" };
      if (token && idempotency) streamHeaders["Idempotency-Key"] = idempotency;
      const response = await fetch(endpoint + "/botResponse/stream", { method: "POST", headers: streamHeaders, body, signal });
      if (response.ok) {
        if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) throw failure();
        return readChatStream(response.body, updates);
      }
      const code = await errorCode(response);
      if (response.status !== 404 || code !== "STREAM_DISABLED") throw failure(code);
    }
  }
  const response = await fetch(endpoint + "/botResponse", { method: "POST", headers, body, signal });
  if (!response.ok) throw failure(await errorCode(response));
  const reply = await response.json();
  return { reply: reply.data, meta: reply.meta, token: response.headers.get("x-conversation-token") };
}
