"use client";

import { useCallback, useEffect, useState } from "react";

const progressStates = new Set([
  "pending",
  "queued",
  "processing",
  "verifying",
  "retrying",
]);
const blank = () => ({ id: crypto.randomUUID(), input: "", output: "" });
const actionStyle =
  "rounded-md border border-current px-3 py-1.5 text-sm hover:opacity-80 focus-visible:outline focus-visible:outline-2 disabled:opacity-50";

export default function KnowledgeBase({ botId }) {
  const base = "/frontend-api/bots/" + encodeURIComponent(botId);
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState(null);
  const [replacement, setReplacement] = useState("");
  const [siteUrl, setSiteUrl] = useState("");
  const [sitemap, setSitemap] = useState(false);
  const [rows, setRows] = useState([]);
  const [announcement, setAnnouncement] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const request = useCallback(
    async (path, options) => {
      const response = await fetch(base + path, {
        ...options,
        cache: "no-store",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const reason = body?.message;
        throw new Error(
          reason && reason !== body?.code
            ? reason
            : ({
                400: "Check the file format and required fields.",
                401: "Sign in again to manage knowledge.",
                403: "You do not have access to this bot.",
                409: "The knowledge changed. Refresh and try again.",
                413: "The upload exceeds the size limit.",
                429: "The import limit was reached. Wait for current jobs to finish.",
              }[response.status] ?? "Knowledge is temporarily unavailable."),
        );
      }
      return response.status === 204 ? null : response.json();
    },
    [base],
  );

  const refresh = useCallback(
    async (signal) => {
      const inventory = await fetch(base + "/knowledge/sources", {
        cache: "no-store",
        signal,
      });
      if (inventory.status === 404) return { enabled: false };
      if (!inventory.ok) throw new Error("Could not load the knowledge base.");
      const data = await inventory.json();
      if (!data.dashboardEnabled) return { enabled: false };
      const [jobs, versions] = await Promise.all([
        request("/ingestion/jobs", { signal }),
        request("/knowledge/versions", { signal }),
      ]);
      return { enabled: true, documentsEnabled: data.documentsEnabled, sources: data.sources, jobs, versions };
    },
    [base, request],
  );

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    const started = Date.now();
    async function poll() {
      try {
        const next = await refresh(controller.signal);
        if (controller.signal.aborted) return;
        setSnapshot(next);
        if (next.jobs?.some((job) => progressStates.has(job.status)))
          timer = setTimeout(poll, Date.now() - started > 30000 ? 10000 : 2000);
      } catch (e) {
        if (!controller.signal.aborted) setError(e.message);
      }
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh, refreshKey]);

  async function act(path, options, message) {
    setBusy(true);
    setError("");
    try {
      await request(path, options);
      setSnapshot(await refresh());
      setAnnouncement(message);
      setRefreshKey((key) => key + 1);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    const headers = { "Idempotency-Key": crypto.randomUUID() };
    let body;
    if (file) {
      body = new FormData();
      body.append("file", file);
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(
        rows.map(({ input, output }) => ({ input, output })),
      );
    }
    const target = replacement ? "/" + encodeURIComponent(replacement) : "";
    if (
      await act(
        "/knowledge/sources" + target,
        { method: replacement ? "PUT" : "POST", body, headers },
        "Import submitted. You can leave this page.",
      )
    ) {
      event.target.reset();
      setFile(null);
      setRows([]);
      setReplacement("");
    }
  }

  async function submitWebsite(event) {
    event.preventDefault();
    const path = "/knowledge/website" + (replacement ? "/" + encodeURIComponent(replacement) : "");
    if (await act(path, {
      method: replacement ? "PUT" : "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ url: siteUrl, sitemap }),
    }, "Website import submitted.")) {
      setSiteUrl("");
      setSitemap(false);
      setReplacement("");
    }
  }

  if (snapshot?.enabled === false) return null;
  if (!snapshot)
    return error ? (
      <p role="alert">{error}</p>
    ) : (
      <p role="status">Loading knowledge base…</p>
    );
  const websiteReplacement = snapshot.sources.some((source) => source.sourceId === replacement && ["website", "sitemap"].includes(source.format));
  return (
    <section
      aria-labelledby="knowledge-heading"
      className="space-y-6 rounded-xl border border-current/20 p-4 sm:p-6"
    >
      <header>
        <h2 id="knowledge-heading" className="text-xl font-semibold">
          Knowledge Base
        </h2>
        <p className="mt-1 text-sm">
          {snapshot.sources.length} sources ·{" "}
          {snapshot.sources.filter((x) => x.status === "ready").length} ready
        </p>
      </header>
      <p role="status" className="text-sm">
        {announcement}
      </p>
      {error && (
        <p role="alert" className="rounded border border-red-500 p-3">
          {error}
        </p>
      )}
      {!websiteReplacement && <form onSubmit={submit} className="space-y-3">
        {replacement && (
          <p>
            Replacing{" "}
            {snapshot.sources.find((x) => x.sourceId === replacement)?.name}{" "}
            <button
              type="button"
              className={actionStyle}
              onClick={() => setReplacement("")}
            >
              Cancel replacement
            </button>
          </p>
        )}
        <label
          className="block rounded-lg border border-dashed p-4"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            setFile(event.dataTransfer.files[0] ?? null);
          }}
        >
          <span className="block text-sm font-medium">
            {snapshot.documentsEnabled ? "Choose a PDF, DOCX, CSV, JSON, text, or Markdown file" : "Choose a CSV, JSON, text, or Markdown file, or drop it here"}
          </span>
          <input
            className="mt-2 block max-w-full text-sm"
            type="file"
            accept={snapshot.documentsEnabled ? ".pdf,.docx,.csv,.json,.txt,.md" : ".csv,.json,.txt,.md"}
            onChange={(event) => setFile(event.target.files[0] ?? null)}
          />
        </label>
        {file && (
          <p className="break-all text-sm">
            Selected {file.name}{" "}
            <button
              type="button"
              className={actionStyle}
              onClick={() => setFile(null)}
            >
              Remove file
            </button>
          </p>
        )}
        {!file && (
          <>
            {rows.map((row, index) => (
              <fieldset
                key={row.id}
                className="space-y-2 rounded border border-current/20 p-3"
              >
                <legend>FAQ {index + 1}</legend>
                {["input", "output"].map((field) => (
                  <label key={field} className="block text-sm">
                    {field === "input" ? "Question" : "Answer"}
                    <textarea
                      required
                      value={row[field]}
                      className="mt-1 block w-full rounded border p-2 text-slate-900"
                      onChange={(event) =>
                        setRows((items) =>
                          items.map((item) =>
                            item.id === row.id
                              ? { ...item, [field]: event.target.value }
                              : item,
                          ),
                        )
                      }
                    />
                  </label>
                ))}
                <button
                  type="button"
                  className={actionStyle}
                  onClick={() =>
                    setRows((items) =>
                      items.filter((item) => item.id !== row.id),
                    )
                  }
                >
                  Remove FAQ {index + 1}
                </button>
              </fieldset>
            ))}
            <button
              type="button"
              className={actionStyle}
              onClick={() => setRows((items) => [...items, blank()])}
            >
              Add FAQ
            </button>
          </>
        )}
        <button
          className={actionStyle + " ml-2"}
          disabled={busy || (!file && !rows.length)}
        >
          {replacement ? "Submit replacement" : "Import knowledge"}
        </button>
      </form>}
      {snapshot.documentsEnabled && (!replacement || websiteReplacement) && (
        <form onSubmit={submitWebsite} className="space-y-2 rounded border border-current/20 p-3">
          <label className="block text-sm">Public HTTPS URL
            <input type="url" required maxLength={2048} value={siteUrl} onChange={(event) => setSiteUrl(event.target.value)}
              className="mt-1 block w-full rounded border p-2 text-slate-900" placeholder="https://docs.example.org/help" />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={sitemap} onChange={(event) => setSitemap(event.target.checked)} />
            Import pages from a sitemap
          </label>
          <button className={actionStyle} disabled={busy || !siteUrl.trim()}>
            {websiteReplacement ? "Replace website source" : "Import website"}
          </button>
          {websiteReplacement && <button type="button" className={actionStyle} onClick={() => setReplacement("")}>Cancel replacement</button>}
        </form>
      )}
      <div className="space-y-2">
        <h3 className="font-semibold">Sources</h3>
        {!snapshot.sources.length && <p className="text-sm">No sources yet.</p>}
        {snapshot.sources.map((source) => (
          <div
            key={source.sourceId}
            className="flex flex-wrap items-center justify-between gap-2 rounded border border-current/20 p-3"
          >
            <div className="min-w-0">
              <p className="break-all font-medium">{source.name}</p>
              <p className="text-sm">
                {source.format.toUpperCase()} · {source.status} ·{" "}
                {source.chunkCount} chunks
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {!!source.revision && (
                <button
                  className={actionStyle}
                  onClick={() => setReplacement(source.sourceId)}
                >
                  Replace
                </button>
              )}
              <button
                className={actionStyle}
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm("Remove " + source.name + " from this bot?")
                  )
                    void act(
                      "/knowledge/sources/" + source.sourceId,
                      { method: "DELETE" },
                      "Source removed.",
                    );
                }}
              >
                Delete
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="space-y-2">
        <h3 className="font-semibold">Import history</h3>
        {!snapshot.jobs.length && <p className="text-sm">No imports yet.</p>}
        {snapshot.jobs.map((job) => (
          <div
            key={job.jobId}
            className="space-y-2 rounded border border-current/20 p-3"
          >
            <p className="break-all font-medium">{job.name}</p>
            <p className="text-sm">
              {job.status} · {job.stage} · {job.processedChunks} of{" "}
              {job.totalChunks} chunks
            </p>
            {progressStates.has(job.status) && (
              <progress
                className="block w-full"
                aria-label={"Progress for " + job.name}
                value={job.progress}
                max={100}
              />
            )}
            {job.error && (
              <p className="text-sm">
                {job.error === "VALIDATION_ERROR"
                  ? "Check the input format and submit a corrected source."
                  : "Processing was interrupted. Retry the job if the issue has cleared."}
              </p>
            )}
            {(progressStates.has(job.status) || job.status === "failed") && (
              <button
                className={actionStyle}
                disabled={busy}
                onClick={() => {
                  const action = job.status === "failed" ? "retry" : "cancel";
                  void act(
                    "/ingestion/jobs/" + job.jobId + "/" + action,
                    { method: "POST" },
                    action === "retry" ? "Retry queued." : "Import cancelled.",
                  );
                }}
              >
                {job.status === "failed" ? "Retry" : "Cancel"}
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="space-y-2">
        <h3 className="font-semibold">Version history</h3>
        {!snapshot.versions.length && (
          <p className="text-sm">No published versions.</p>
        )}
        {snapshot.versions.map((version) => (
          <div
            key={version.version}
            className="flex flex-wrap items-center gap-2 text-sm"
          >
            <span>
              Version {version.version} · {version.count} chunks{" "}
              {version.active && "· Active"}
            </span>
            {version.canRollback && (
              <button
                className={actionStyle}
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm("Restore version " + version.version + "?")
                  )
                    void act(
                      "/knowledge/versions/" + version.version + "/rollback",
                      { method: "POST" },
                      "Version restored.",
                    );
                }}
              >
                Restore
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
