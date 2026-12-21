import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

// Keep scheduled refreshes from replacing a tag waiting for Pages approval.
const workflow = parse(readFileSync(".github/workflows/linux-apt.yml", "utf8"));
assert.deepEqual(workflow.concurrency, {
  group: "linux-apt-pages",
  queue: "max",
  "cancel-in-progress": false,
});
for (const job of Object.values(workflow.jobs)) {
  assert.equal(job.concurrency, undefined, "Queue the whole publication once");
}
