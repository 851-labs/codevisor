import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const script = fileURLToPath(new URL("./macos.sh", import.meta.url))
const wrapper = "scripts/release/codesign-with-timestamp-retry.sh"
const signer = "F".repeat(40)
const team = "9X8A7B6C5D"

function stub(path, contents) {
  writeFileSync(path, "#!/bin/bash\nset -eu\n" + contents + "\n", { mode: 0o700 })
}

function run(t, failure = "", local = false) {
  const cwd = mkdtempSync(join(tmpdir(), "blood preview test-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const host = join(cwd, "runner")
  const binary = join(cwd, "dist/sign/Codevisor Blood.app/Contents/MacOS")
  mkdirSync(host)
  mkdirSync(binary, { recursive: true })
  mkdirSync(join(cwd, "scripts/release"), { recursive: true })
  copyFileSync(new URL("../../../" + wrapper, import.meta.url), join(cwd, wrapper))
  writeFileSync(join(binary, "Codevisor Blood"), "fixture")
  if (local) {
    for (const [folder, name] of [
      ["Helpers", "CodevisorReader"],
      ["Frameworks", "BloodImaging.node"]
    ]) {
      const path = join(binary, "..", folder)
      mkdirSync(path)
      writeFileSync(join(path, name), "fixture", { mode: 0o755 })
    }
  }
  writeFileSync(join(cwd, "log"), "")

  stub(
    join(cwd, "security"),
    `
echo "$1" >>log
case "$1" in
  list-keychains)
    if [[ "$FAILURE" == empty ]]; then
      case "$#" in
        3) exit 0 ;;
        5) [[ "$5" == "$(cat temporary)" ]]; touch visible ;;
        4) rm visible; echo restored >>log ;;
        *) exit 2 ;;
      esac
    elif [[ "$#" == "3" ]]; then
      printf '    "%s"\\n' "/fake/original.keychain-db" "/fake/with spaces.keychain-db"
    elif [[ "$#" == "7" ]]; then
      [[ "$5" == "$(cat temporary)" && "$6" == "/fake/original.keychain-db" && "$7" == "/fake/with spaces.keychain-db" ]]
      touch visible
    else
      [[ "$#" == "6" && "$5" == "/fake/original.keychain-db" && "$6" == "/fake/with spaces.keychain-db" ]]
      if [[ -f visible ]]; then rm visible; fi
      echo restored >>log
    fi ;;
  create-keychain)
    echo "$4" >temporary
    touch "$4" ;;
  import)
    [[ "$FAILURE" != import ]] ;;
  find-identity)
    if [[ "$#" == "4" ]]; then
      [[ -f visible && "$FAILURE" != hidden ]] || exit 0
    else
      [[ "$5" == "$(cat temporary)" ]]
    fi
    echo '  1) ${signer} "Developer ID Application: Preview (${team})"'
    if [[ "$FAILURE" == duplicate ]]; then
      echo '  2) ${"B".repeat(40)} "Developer ID Application: Second (${team})"'
    fi ;;
  delete-keychain)
    [[ ! -e visible && "$2" == "$(cat temporary)" ]] ;;
  unlock-keychain|set-key-partition-list|set-keychain-settings) ;;
  *) exit 2 ;;
esac`
  )

  stub(
    join(cwd, "plutil"),
    `
[[ "$1" == -convert && "$2" == json && "$3" == -o && "$4" == - ]]
cat "$5"`
  )

  stub(
    join(cwd, "codesign"),
    `
case "$1" in
  --verify)
    [[ "$*" == *"anchor apple generic"* && "$*" == *"${team}"* ]]
    if [[ "$LOCAL" == yes ]]; then
      case "$*" in
        *BloodImaging.node*) [[ "$*" == *"com.851labs.Codevisor.Blood.Imaging"* ]] || exit 10 ;;
        *CodevisorReader*) [[ "$*" == *"com.851labs.Codevisor.Blood.Reader"* ]] || exit 10 ;;
        *) [[ "$*" != *".Preview"* ]] || exit 10 ;;
      esac
    fi
    echo verified >>log ;;
  --display)
    [[ "$*" == *"--entitlements - --xml"* ]] || exit 11
    if [[ "$FAILURE" == entitled ]]; then echo entitlements; fi
    if [[ "$*" == *"Codevisor Blood.app" ]]; then
      case "$FAILURE" in
        missing-audio) ;;
        extra-access) echo '{"com.apple.security.device.audio-input":true,"com.apple.security.device.camera":true}' ;;
        denied) echo '{"com.apple.security.device.audio-input":false}' ;;
        *) echo '{"com.apple.security.device.audio-input":true}' ;;
      esac
    fi ;;
  -dvvv)
    echo 'CodeDirectory v=20500 size=64068 flags=0x10000(runtime) hashes=1995' >&2
    echo 'Authority=Developer ID Application: Preview (${team})' >&2
    echo 'TeamIdentifier=${team}' >&2
    if [[ "$FAILURE" != timestamp ]]; then echo 'Timestamp=2026' >&2; fi ;;
  --force)
    [[ "$*" != *"--deep"* ]] || exit 10
    if [[ "$LOCAL" != yes || "$*" != *"Codevisor Blood.app" ]]; then
      [[ "$*" != *"--entitlements"* ]] || exit 10
    fi
    [[ -f visible && "$*" == *"--sign ${signer} --options runtime --timestamp "* ]] || exit 1
    case "$*" in
      *" --identifier com.851labs.Codevisor.Blood.Imaging dist/sign/Codevisor Blood.app/Contents/Frameworks/BloodImaging.node")
        echo imaging >>log ;;
      *" --identifier com.851labs.Codevisor.Blood.Reader dist/sign/Codevisor Blood.app/Contents/Helpers/CodevisorReader")
        echo reader >>log
        [[ "$FAILURE" != reader ]] || exit 10 ;;
      *"--timestamp --entitlements "*"call.plist dist/sign/Codevisor Blood.app")
        [[ "$LOCAL" == yes ]] || exit 10
        [[ "$7" == "--entitlements" && -f "$8" ]] || exit 10
        grep -Fq '<key>com.apple.security.device.audio-input</key><true/>' "$8"
        echo signing >>log ;;
      *"--timestamp dist/sign/Codevisor Blood.app")
        [[ "$LOCAL" != yes ]] || exit 10
        echo signing >>log ;;
      *) exit 2 ;;
    esac
    [[ "$FAILURE" != codesign ]] ;;
  *) exit 2 ;;
esac`
  )
  const result = spawnSync("/bin/bash", [script, local ? "sign-local" : "sign"], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: cwd + ":/usr/bin:/bin",
      HOME: cwd,
      RUNNER_OS: "macOS",
      RUNNER_ARCH: "ARM64",
      RUNNER_ENVIRONMENT: "github-hosted",
      RUNNER_TEMP: host,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REPOSITORY: "851-labs/codevisor",
      GITHUB_REF: "refs/heads/main",
      GITHUB_REF_PROTECTED: "true",
      APPLE_TEAM_ID: team,
      APPLE_CERTIFICATE_BASE64: "ZmFrZQ==",
      APPLE_CERTIFICATE_PASSWORD: "example",
      LOCAL: local ? "yes" : "no",
      FAILURE: failure
    }
  })
  assert.ifError(result.error)
  assert.deepEqual(readdirSync(host), [])
  return { ...result, calls: readFileSync(join(cwd, "log"), "utf8").trim().split("\n") }
}

const shell = { skip: process.platform === "win32" }

test("the local client signs each nested binary before sealing the app", shell, (t) => {
  const job = run(t, "", true)
  assert.equal(job.status, 0, job.stderr)
  assert.deepEqual(
    job.calls.filter((line) => ["imaging", "reader", "signing"].includes(line)),
    ["imaging", "reader", "signing"]
  )
  assert.ok(job.calls.filter((line) => line === "verified").length >= 3)
  assert.deepEqual(job.calls.slice(-2), ["restored", "delete-keychain"])
})

test("the local app has only the audio input entitlement after signing", shell, (t) => {
  for (const failure of ["missing-audio", "denied", "extra-access"]) {
    const job = run(t, failure, true)
    assert.notEqual(job.status, 0)
    assert.ok(job.calls.includes("signing"))
    assert.deepEqual(job.calls.slice(-2), ["restored", "delete-keychain"])
  }
})

test("the local signer refuses a failed nested signature or privileged entitlement", shell, (t) => {
  for (const failure of ["reader", "entitled"]) {
    const job = run(t, failure, true)
    assert.notEqual(job.status, 0)
    assert.ok(job.calls.includes("imaging"))
    assert.ok(!job.calls.includes("signing"))
    assert.deepEqual(job.calls.slice(-2), ["restored", "delete-keychain"])
  }
})

test(
  "preview signing exposes only the selected identity to codesign and restores the runner search list",
  shell,
  (t) => {
    const job = run(t)
    assert.equal(job.status, 0, job.stderr)
    assert.deepEqual(job.calls.slice(-5), [
      "signing",
      "verified",
      "list-keychains",
      "restored",
      "delete-keychain"
    ])
  }
)

test(
  "preview signing fails closed before codesign on import, ambiguous or invisible identities",
  shell,
  (t) => {
    for (const failure of ["import", "duplicate", "hidden"]) {
      const job = run(t, failure)
      assert.equal(job.status, 1, failure + job.stderr)
      assert.equal(job.calls.includes("signing"), false)
      assert.deepEqual(job.calls.slice(-2), ["restored", "delete-keychain"])
    }
  }
)

test(
  "signing and missing timestamp failures restore keychains and refuse the release",
  shell,
  (t) => {
    for (const failure of ["codesign", "timestamp"]) {
      const job = run(t, failure)
      assert.equal(job.status, 1, failure + job.stderr)
      assert.equal(job.calls.includes("signing"), true)
      assert.deepEqual(job.calls.slice(-2), ["restored", "delete-keychain"])
    }
  }
)

test("the system Bash can restore an initially empty search list", shell, (t) => {
  const job = run(t, "empty")
  assert.equal(job.status, 0, job.stderr)
  assert.deepEqual(job.calls.slice(-2), ["restored", "delete-keychain"])
})
