"use client";

import { useEffect, useState } from "react";

const windows = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days" };
const labels = {
  answer: "Grounded answers",
  clarify: "Clarifications",
  abstain: "Abstentions",
  restricted: "Restricted",
  legacy: "Legacy replies",
};
const digits = new Intl.NumberFormat("en");
const dollars = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
const p95 = (metric) => metric.samples
  ? (metric.overflow ? "Over 30 s" : "≤ " + digits.format(metric.p95UpperMs) + " ms") : "—";

export default function RagAnalytics({ botId }) {
  const [period, select] = useState("24h");
  const [state, set] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const url = "/frontend-api/bots/" + encodeURIComponent(botId) + "/rag-analytics?period=" + period;
    async function load() {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (response.status === 404) {
          set({ unavailable: true });
          return;
        }
        if (!response.ok) throw Error("Could not load answer analytics.");
        const report = await response.json();
        if (!controller.signal.aborted) set(report);
      } catch {
        if (!controller.signal.aborted) set({ error: true });
      }
    }
    void load();
    return () => controller.abort();
  }, [botId, period]);

  if (!state || state.unavailable) return null;
  if (state.error) return <p role="status" className="p-3 text-sm">Answer analytics is temporarily unavailable.</p>;
  const cards = [
    ["Completed replies", state.total],
    ["Cited replies", state.cited],
    ["Cache hits", state.cacheHits],
    ["Provider fallbacks", state.fallbacks],
  ];
  return (
    <section aria-labelledby="rag-analytics-title" className="my-5 space-y-4 rounded-xl border border-current/20 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="rag-analytics-title" className="text-xl font-semibold">Answer analytics</h2>
        <label className="flex items-center gap-2 text-sm">
          Time window
          <select value={period} onChange={(event) => select(event.target.value)} className="rounded border bg-white p-1.5 text-slate-900">
            {Object.entries(windows).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([label, value]) => (
          <div key={label} className="rounded-lg border border-current/15 p-3">
            <dt className="text-sm">{label}</dt>
            <dd className="text-2xl font-semibold tabular-nums">{digits.format(value)}</dd>
          </div>
        ))}
      </dl>
      {!state.total ? <p role="status" className="text-sm">No completed replies in this window.</p> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <dl className="grid grid-cols-2 gap-2 text-sm">
              {Object.entries(labels).map(([key, label]) => (
                <div className="contents" key={key}>
                  <dt>{label}</dt><dd className="tabular-nums">{digits.format(state.outcomes[key])}</dd>
                </div>
              ))}
            </dl>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt>Reply P95</dt><dd>{p95(state.latency)} · {state.latency.samples} samples</dd>
              <dt>Retrieval P95</dt><dd>{p95(state.retrieval)} · {state.retrieval.samples} samples</dd>
              <dt>Streamed replies</dt><dd>{state.streaming}</dd>
              <dt>Verified extraction</dt><dd>{state.extractive}</dd>
            </dl>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="pb-2 text-left font-semibold">Generation provider usage</caption>
              <thead><tr><th>Provider</th><th>Attempts</th><th>Input tokens</th><th>Output tokens</th><th>Estimated cost</th></tr></thead>
              <tbody>{state.providers.map((row) => (
                <tr key={row.vendor} className="border-t border-current/15">
                  <td className="capitalize">{row.vendor}</td><td>{row.attempts}</td>
                  <td>{digits.format(row.inputTokens)}</td><td>{digits.format(row.outputTokens)}</td>
                  <td>{row.estimatedUsd === null ? "—" : dollars.format(row.estimatedUsd)}{row.unpricedTokens > 0 ? " · unpriced usage" : ""}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
