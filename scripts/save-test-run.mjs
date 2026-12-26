// Called by scripts/test.sh: adds up the results of the suites that just ran. Fails if a suite left no result.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { contractsHash, path } from "./fork.mjs";

const [failedFlag, ...logs] = process.argv.slice(2);
let passed = 0, failed = 0;
for (const log of logs) {
  const m = /Suite result: \w+\. (\d+) passed; (\d+) failed/.exec(readFileSync(log, "utf8"));
  if (!m) { console.error(`${log} has no result`); process.exit(1); }
  passed += Number(m[1]);
  failed += Number(m[2]);
}
mkdirSync(path("web/dist"), { recursive: true });
writeFileSync(path("web/dist/test-run.json"), JSON.stringify({ passed, total: passed + failed, ok: failedFlag === "0" && failed === 0, at: new Date().toISOString(), contracts: contractsHash() }, null, 2));
console.log(`${passed} of ${passed + failed} contract tests passed`);
