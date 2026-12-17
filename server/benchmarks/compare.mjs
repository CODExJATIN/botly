import { readFileSync, writeFileSync } from "node:fs";
import { compare } from "./metrics.mjs";
const load = (name) =>
  JSON.parse(readFileSync("benchmarks/reports/" + name + ".json"));
const base = load("reference"),
  candidate = load("candidate");
const result = compare(base, candidate);
const report = {
  baseline: base.revision,
  candidate: candidate.revision,
  ...result,
};
console.log(report);
writeFileSync(
  "benchmarks/reports/comparison.json",
  JSON.stringify(report, null, 2),
);
writeFileSync(
  "benchmarks/reports/comparison.md",
  "# Retrieval comparison\n\n" +
    Object.entries(report)
      .map(([k, v]) => "- **" + k + "** — " + JSON.stringify(v))
      .join("\n") +
    "\n",
);
if (result.failures.length) process.exitCode = 1;
