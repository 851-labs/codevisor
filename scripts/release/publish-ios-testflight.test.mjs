import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { credentials } from "./testflight-test-support.mjs"

const publish = fileURLToPath(new URL("./publish-ios-testflight.mjs", import.meta.url))
const tag = "v0.1.120-alpha.3131"
const record = {
  version: "0.1.120",
  buildNumber: "3131",
  sourceRevision: "a".repeat(40),
  teamId: "TEAM123456",
  bundleId: "com.dylanplayer.codevisor.ios",
  appId: "app",
  internalOnly: false,
  ipaSHA256: createHash("sha256").update("fixture").digest("hex")
}
const duplicate = `ERROR: [altool.123] The provided entity includes an attribute with a value that has already been used (-19232) The bundle version must be higher than the previously uploaded version: ‘3131’.
    status : 409
    pointer : /data/attributes/cfBundleVersion
    code : ENTITY_ERROR.ATTRIBUTE.INVALID.DUPLICATE
    previousBundleVersion : 3131
    iris-code : ENTITY_ERROR.ATTRIBUTE.INVALID.DUPLICATE
ERROR: [altool.123] Failed to upload package.
ERROR: [altool.main] ExitFailure (31)`

const github = `#!/bin/bash
set -eu
[[ $1 == release && $3 == v0.1.120-alpha.3131 ]] || exit 2
case "$2" in
  view)
    [[ \${FAIL:-} != view ]] || exit 1
    assets='[]'
    if [[ -f receipt ]]; then assets='[{"name":"ios-testflight-upload.json"}]'; fi
    echo "{\\"isDraft\\":false,\\"isPrerelease\\":true,\\"assets\\":$assets}"
    ;;
  download)
    [[ \${FAIL:-} != download && $5 == ios-testflight-upload.json ]] || exit 1
    cat receipt
    ;;
  upload)
    [[ \${FAIL:-} != upload && ! -f receipt && \${4##*/} == ios-testflight-upload.json ]] || exit 1
    cp "$4" receipt
    [[ \${FAIL:-} != acknowledgement ]]
    ;;
  *) exit 2 ;;
esac
`

const altool = `#!/bin/bash
set -eu
[[ $1 == altool && $2 == --upload-app && -f $4 ]] || exit 2
echo upload >> uploads
echo "$APP_STORE_CONNECT_ISSUER_ID" >&2
echo "\${RESPONSE:-}" >&2
exit "\${EXIT:-0}"
`

const apple = `
import { syncBuiltinESMExports } from "node:module"
import timers from "node:timers/promises"
let elapsed = 0
Date.now = () => 1_700_000_000_000 + elapsed
timers.setTimeout = async ms => { elapsed += ms }
syncBuiltinESMExports()
Object.defineProperty(performance, "now", { value: () => elapsed })
let reads = 0
let added = false
const build = {
  type: "builds", id: "build",
  attributes: { processingState: "VALID", expired: false, version: "3131", buildAudienceType: "APP_STORE_ELIGIBLE" }
}
globalThis.fetch = async url => {
  const result = data => Response.json({ data })
  switch (url.pathname) {
    case "/v1/apps": return result([{id: "app"}])
    case "/v1/builds":
      if (url.searchParams.has("filter[betaGroups]")) return result([])
      if (++reads === 1 || process.env.FAIL === "hidden") return result([])
      return result([build])
    case "/v1/builds/build/buildBetaDetail":
      if (process.env.FAIL === "denied")
        return Response.json({errors:[{code:"FORBIDDEN",detail:"secret-sentinel"}]}, {status:403})
      const internalBuildState = added && process.env.FAIL !== "testing" ? "IN_BETA_TESTING" : "READY_FOR_BETA_TESTING"
      return result({type:"buildBetaDetails", id:"detail", attributes:{internalBuildState}})
    case "/v1/betaGroups": return result([{id:"alpha", attributes:{name:"Alpha",isInternalGroup:true}}])
    case "/v1/betaGroups/alpha/relationships/builds":
      added = true
      return new Response(null, { status: 204 })
    default: throw new Error("unexpected Apple request")
  }
}
`

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "testflight-job-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const write = (name, data) => writeFile(join(cwd, name), data, { mode: 0o700 })
  await write("gh", github)
  await write("xcrun", altool)
  await write("apple.mjs", apple)
  await write("Codevisor.ipa", "fixture")
  await write("testflight-build.json", JSON.stringify(record))
  const read = (name) => {
    const path = join(cwd, name)
    if (!existsSync(path)) return ""
    return readFileSync(path, "utf8")
  }
  const run = (overrides = {}) => {
    const result = spawnSync(
      process.execPath,
      ["--import", "./apple.mjs", publish, record.version, cwd],
      {
        cwd,
        encoding: "utf8",
        env: {
          PATH: cwd + ":/bin:/usr/bin",
          TAG: tag,
          GITHUB_ACTIONS: "true",
          GITHUB_WORKFLOW: "Release alpha",
          GITHUB_REF: "refs/heads/main",
          GITHUB_EVENT_NAME: "schedule",
          GITHUB_OUTPUT: join(cwd, "outputs"),
          CODEVISOR_BUILD_NUMBER: record.buildNumber,
          CODEVISOR_SOURCE_REVISION: record.sourceRevision,
          APPLE_TEAM_ID: record.teamId,
          APP_STORE_CONNECT_API_KEY_ID: credentials.keyId,
          APP_STORE_CONNECT_ISSUER_ID: credentials.issuerId,
          APP_STORE_CONNECT_API_KEY_BASE64: Buffer.from(credentials.privateKey).toString("base64"),
          ...overrides
        }
      }
    )
    const log = result.stdout + result.stderr
    return {
      status: result.status,
      log,
      receipt: read("receipt"),
      uploads: read("uploads"),
      outputs: read("outputs")
    }
  }
  return { run, write }
}

test("a hidden upload survives a new scheduled job and a rerun without marking delivery until testing starts", async (t) => {
  const { run } = await fixture(t)
  const first = run({ FAIL: "hidden", GITHUB_RUN_ID: "101" })
  assert.match(first.log, /Timed out.*processing=not found/)
  assert.equal(first.status, 1)
  assert.equal(first.outputs, "")
  assert.deepEqual(JSON.parse(first.receipt), { tag, ...record })
  assert.doesNotMatch(first.log, /example-issuer/)

  const next = run({ FAIL: "testing", GITHUB_RUN_ID: "102" })
  assert.match(next.log, /Timed out waiting.*internal testing.*READY_FOR_BETA_TESTING/)
  assert.equal(next.status, 1)
  assert.equal(next.outputs, "")
  const retry = run({ GITHUB_RUN_ID: "102", GITHUB_RUN_ATTEMPT: "2" })
  assert.equal(retry.status, 0, retry.log)
  assert.equal(retry.outputs, "delivered=true\n")
  assert.equal(retry.uploads, "upload\n")
})

test("a matching duplicate recovers a lost receipt and a lost GitHub acknowledgement is read back", async (t) => {
  const { run } = await fixture(t)
  const failed = run({ FAIL: "upload" })
  assert.equal(failed.status, 1)
  assert.match(failed.log, /receipt/)
  assert.equal(failed.outputs, "")
  assert.equal(failed.receipt, "")
  const retry = run({ FAIL: "acknowledgement", EXIT: "31", RESPONSE: duplicate })
  assert.equal(retry.status, 0, retry.log)
  assert.deepEqual(JSON.parse(retry.receipt), { tag, ...record })
  assert.match(retry.log, /duplicate/i)
  assert.equal(retry.outputs, "delivered=true\n")
})

test("missing trust or an unreadable or mismatched receipt blocks upload and delivery", async (t) => {
  const { run, write } = await fixture(t)
  const verifyBlocked = (environment, message) => {
    const result = run(environment)
    assert.equal(result.status, 1, result.log)
    assert.match(result.log, message)
    assert.equal(result.uploads, "")
    assert.equal(result.outputs, "")
  }
  verifyBlocked({ TAG: "v0.1.120-alpha.3130" }, /Alpha tag/)
  verifyBlocked({ FAIL: "view" }, /Cannot view/)
  await write("receipt", "malformed")
  verifyBlocked({}, /Cannot download/)
  await write("receipt", JSON.stringify({ tag, ...record }))
  verifyBlocked({ FAIL: "download" }, /Cannot download/)
  await write("Codevisor.ipa", "substituted")
  verifyBlocked({}, /checksum/)
  await write("Codevisor.ipa", "fixture")
  for (const mismatch of [
    { tag: "v0.1.120-alpha.3130" },
    { appId: "another-app" },
    { buildNumber: "3130" },
    { version: "0.1.119" },
    { ipaSHA256: "other" },
    { sourceRevision: "b".repeat(40) },
    { teamId: "OTHERTEAM1" },
    { bundleId: "other" },
    { internalOnly: true }
  ]) {
    await write("receipt", JSON.stringify({ tag, ...record, ...mismatch }))
    verifyBlocked({}, /receipt.*does not match/)
  }
})

test("unconfirmed, unrelated, mixed or mismatched upload failures never become receipts", async (t) => {
  const { run } = await fixture(t)
  for (const response of [
    "ERROR: Invalid Signature (90035)",
    "Network connection was lost",
    "HTTP 409 Duplicate 3131",
    duplicate.replaceAll("3131", "31310"),
    duplicate.replace("previousBundleVersion : 3131", "previousBundleVersion : 3130"),
    duplicate.replace("previousBundleVersion : 3131", ""),
    duplicate.replace("cfBundleVersion", "other"),
    duplicate.replaceAll("INVALID.DUPLICATE", "INVALID"),
    duplicate + "\nERROR: Invalid Signature. (90035)",
    duplicate + "\nstatus : 401",
    duplicate + "\npreviousBundleVersion : 3132"
  ]) {
    const result = run({ EXIT: "31", RESPONSE: response })
    assert.equal(result.status, 1, result.log)
    assert.match(result.log, /upload.*3131.*code 31/)
    assert.doesNotMatch(result.log, /example-issuer/)
    assert.equal(result.receipt, "")
    assert.equal(result.outputs, "")
  }
})

test("Apple's daily upload limit is still a warning with no receipt or delivery", async (t) => {
  const { run } = await fixture(t)
  const limit = run({ EXIT: "1", RESPONSE: "ERROR: Upload limit reached (90382)" })
  assert.equal(limit.status, 0, limit.log)
  assert.match(limit.log, /::warning.*daily upload limit/)
  assert.equal(limit.receipt, "")
  assert.equal(limit.outputs, "")
})

test("direct lookup failures report the endpoint and Apple code without the response body", async (t) => {
  const { run } = await fixture(t)
  const result = run({ FAIL: "denied" })
  assert.equal(result.status, 1)
  assert.match(result.log, /GET builds\/build\/buildBetaDetail.*403.*FORBIDDEN/)
  assert.doesNotMatch(result.log, /secret-sentinel/)
  assert.equal(result.outputs, "")
})
