import assert from "node:assert/strict"
import test from "node:test"

import { reportingChannel } from "./reporting.mjs"

const build = { buildNumber: 42, version: "9.9.9", sourceRevision: "a".repeat(40) }
const workflow = {
  GITHUB_ACTIONS: "true",
  VERSION: build.version,
  GITHUB_JOB: "build-server-linux-x64",
  GITHUB_WORKFLOW_REF: "851-labs/codevisor/.github/workflows/build.yml@refs/heads/main",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: build.sourceRevision,
  CODEVISOR_BUILD_NUMBER: "42"
}

test("only the release workflow stamps the matching artifact", () => {
  assert.equal(reportingChannel(build, workflow), "alpha")
  assert.equal(reportingChannel(build, { ...workflow, GITHUB_JOB: "ci" }), undefined)
  for (const key of Object.keys(workflow)) {
    assert.equal(reportingChannel(build, { ...workflow, [key]: undefined }), undefined)
  }
  for (const change of [
    { version: "0.1.120-blood-trial" },
    { buildNumber: 41 },
    { sourceRevision: "unknown" }
  ]) {
    assert.equal(reportingChannel({ ...build, ...change }, workflow), undefined)
  }
  assert.equal(reportingChannel(build, { ...workflow, GITHUB_WORKFLOW_REF: "checks" }), undefined)
})
