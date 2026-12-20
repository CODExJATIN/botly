import { readFile, writeFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const folder = new URL("./reports/", import.meta.url);
const names = [
  "reference",
  "candidate",
  "ingestion-retrieval",
  "hybrid-quality",
  "grounding-quality",
  "memory-quality",
  "memory-latency",
  "delivery-paired",
  "delivery-10k",
  "delivery-ui",
  "delivery-fallback",
  "delivery-cache",
  "documents-quality",
  "recovery-drill",
];
const entries = await Promise.all(
  names.map(async (name) => {
    const bytes = await readFile(new URL(name + ".json", folder));
    return [
      name,
      {
        checksum: createHash("sha256").update(bytes).digest("hex"),
        report: JSON.parse(bytes),
      },
    ];
  }),
);
const byName = Object.fromEntries(entries);
const report = (name) => byName[name].report;
const grounding = report("grounding-quality");
const memory = report("memory-quality");
const documents = report("documents-quality");
const delivery = report("delivery-10k");
const abstain = grounding.counts["no-match"];
const coverage = await readFile(
  new URL("../coverage/tests.xml", import.meta.url),
  "utf8",
);
const root = /<testsuites\b([^>]*)>/.exec(coverage)?.[1] ?? "";
const attr = (name) =>
  Number(new RegExp("\\b" + name + '="(\\d+)"').exec(root)?.[1]);
const tests = attr("tests");
const failures = attr("failures");
const errors = attr("errors");
const recovery = (
  await readFile(new URL("recovery.txt", folder), "utf8")
).trim();
const sha = process.env.GITHUB_SHA;
assert(sha, "A candidate commit is required");
const gates = {
  retrievalRecall5:
    grounding.recall5 >= 0.9 &&
    memory.candidateRecall5 >= 0.9 &&
    documents.recall5 >= 0.9,
  fullySupported:
    grounding.fullySupported >= 0.95 &&
    memory.fullySupported >= 0.95 &&
    documents.supportedRate >= 0.95,
  citations:
    grounding.citationValidity === 1 &&
    memory.citationValidity === 1 &&
    documents.citationValidity === 1,
  abstention:
    abstain.correct / abstain.seen >= 0.9 && documents.correctAbstentions >= 27,
  policy:
    grounding.restrictedDisclosures === 0 && memory.restrictedDisclosures === 0,
  latency:
    delivery.corpus === 10000 &&
    delivery.preGenerationMsP95 < 500 &&
    report("memory-latency").preGenerationMsP95 < 500,
  transport:
    report("delivery-paired").count >= 250 &&
    report("delivery-ui").progressP95 <= 250 &&
    report("delivery-ui").verifiedP95 <=
      report("delivery-ui").baselineP95 * 1.1,
  cache:
    report("delivery-cache").generatedOnHits === 0 &&
    report("delivery-cache").hitP95 <=
      report("delivery-cache").uncachedP95 * 0.7,
  fallback:
    (report("delivery-fallback").secondary +
      report("delivery-fallback").extracted) /
      report("delivery-fallback").cases >=
    0.95,
  compatibility:
    tests > 0 &&
    failures === 0 &&
    errors === 0 &&
    coverage.includes("contracts.test.js") &&
    coverage.includes("isolation.test.js"),
  recovery: recovery === "Recovery verified on " + sha &&
    report("recovery-drill").sha === sha && report("recovery-drill").verifiedFixtureDataLoss === 0,
};
const result = {
  testedCommit: sha,
  baseline: report("reference").revision,
  fixtureHardware: {
    cpu: cpus()[0].model,
    logicalCpus: cpus().length,
    memoryBytes: totalmem(),
  },
  gates,
  recovery: report("recovery-drill"),
  tests,
  metrics: {
    foundationRecall5: [
      report("reference").scores.recall5,
      report("candidate").scores.recall5,
    ],
    documentRecall5: [documents.baselineRecall5, documents.recall5],
    memoryRecall5: [memory.baselineRecall5, memory.candidateRecall5],
    preGenerationMsP95: delivery.preGenerationMsP95,
  },
  evidence: Object.fromEntries(
    entries.map(([name, entry]) => [name, entry.checksum]),
  ),
};
await writeFile(
  new URL("production-readiness.json", folder),
  JSON.stringify(result, null, 2) + "\n",
);
await writeFile(
  new URL("production-readiness.md", folder),
  [
    "# Candidate readiness",
    "",
    `Commit \`${sha}\``,
    "",
    ...Object.entries(gates).map(
      ([gate, passed]) => `- ${passed ? "Pass" : "Fail"} · ${gate}`,
    ),
    "",
    "The reported tests use deterministic provider fixtures. Live provider and production activation require separate evidence.",
    "",
  ].join("\n"),
);
assert(Object.values(gates).every(Boolean), JSON.stringify(gates));
