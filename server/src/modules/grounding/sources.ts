import { store } from "../ingestion/store.js";
import type { Scope } from "../rag/contracts.js";
import type { Evidence } from "./contracts.js";

export async function sourceLabels(
  scope: Scope,
  version: number,
  removed: string[],
  evidence: Evidence[],
) {
  const wanted = new Set(evidence.map((row) => row.sourceId).filter(Boolean));
  if (!version || !wanted.size) return evidence;
  const { versions, sources } = store();
  const active = await versions.findOne({ ...scope, version, verified: true });
  const refs =
    active?.sources.filter(
      (ref) => wanted.has(ref.sourceId) && !removed.includes(ref.sourceId),
    ) ?? [];
  if (!refs.length) return evidence;
  const found = await sources
    .find({ ...scope, $or: refs }, { projection: { sourceId: 1, name: 1 } })
    .toArray();
  const labels = new Map(found.map((row) => [row.sourceId, row.name]));
  return evidence.map((row) => {
    const name = row.sourceId && labels.get(row.sourceId);
    if (!name) return row;
    const { page, publicUrl } = row.location ?? {};
    if (page) return { ...row, label: name.slice(0, 90) + " · Page " + page };
    if (publicUrl)
      return {
        ...row,
        label: row.input.replace(/\s*\/\s*/gu, " · "),
        publicUrl,
      };
    return { ...row, label: name };
  });
}
