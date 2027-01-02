import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, generateKeyPairSync } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"

import { releaseAssetNames } from "./alpha-release.mjs"
import { packWindowsApp } from "./windows-app-fixture.mjs"

const publishFixture = (t, { legacyArm = false, managed = false, signed = true } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "codevisor-publish-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = (...parts) => join(root, ...parts)
  const uploaded = (...parts) => path("uploaded", ...parts)
  const sources = releaseAssetNames({
    ghostty_stamp: "abc",
    windows_server: true,
    linux_runner: true
  }).filter((name) => name.endsWith(".tar.gz"))
  writeFileSync(path("RUNNER_PROTOCOL"), "1\n")
  mkdirSync(path("modules"))
  writeFileSync(path("modules/managed-server.js"), "export {}")
  writeFileSync(path("VERSION"), "1.2.3\n")
  for (const name of sources) {
    if (name.startsWith("codevisor-runner-linux-")) {
      const legacy = legacyArm && name.includes("arm64")
      execFileSync("tar", [
        "-czf",
        path(name),
        "-C",
        root,
        legacy ? "./VERSION" : "./RUNNER_PROTOCOL",
        ...(managed ? ["./modules/managed-server.js"] : [])
      ])
    } else writeFileSync(path(name), name)
    const sum = createHash("sha256")
      .update(readFileSync(path(name)))
      .digest("hex")
    writeFileSync(path(name + ".sha256"), sum + "\n")
  }
  for (const name of ["macOS-arm64.zip", "Linux-x64.tar.gz", "Linux-arm64.tar.gz"]) {
    writeFileSync(path(`Codevisor-${name}`), "test build")
  }
  packWindowsApp(root, { isSigned: signed })
  writeFileSync(path("notes.md"), "Test notes")
  writeFileSync(
    path("aws"),
    `#!/bin/sh
set -eu
if [ "$(basename "$3")" = "\${FAILING_UPLOAD:-}" ]; then
  echo x >> "$FAKE_STORAGE.tries"
  [ "$(wc -l < "$FAKE_STORAGE.tries")" -gt "$FAILING_TIMES" ] || exit 1
fi
dest="$FAKE_STORAGE/\${4#s3://test/}"
mkdir -p "$(dirname "$dest")"
cp "$3" "$dest"
`,
    { mode: 0o755 }
  )
  writeFileSync(
    path("curl"),
    '#!/bin/sh\ncp "$FAKE_STORAGE/${4#https://updates.codevisor.dev/}" "$6" 2>/dev/null\n',
    { mode: 0o755 }
  )
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const publish = (channel, version, runner, blood = {}) =>
    execFileSync(
      "bash",
      [
        "scripts/release/publish-update-artifacts.sh",
        channel,
        version.split("-")[0],
        "v" + version,
        blood.build ?? "42",
        root,
        path("notes.md")
      ],
      {
        cwd: resolve(import.meta.dirname, "../.."),
        stdio: "pipe",
        env: {
          PATH: root + ":" + process.env.PATH,
          FAKE_STORAGE: uploaded(),
          R2_BUCKET: "test",
          R2_S3_API_ENDPOINT: "https://example.test",
          AWS_ACCESS_KEY_ID: "test",
          AWS_SECRET_ACCESS_KEY: "test",
          LINUX_RUNNER: String(runner),
          BLOOD_SYSTEMS: blood.systems ?? "",
          BLOOD_CROSSES_FROM: blood.crossesFrom ?? "",
          FAILING_UPLOAD: blood.failing?.name ?? "",
          FAILING_TIMES: String(blood.failing?.times ?? 0),
          CODEVISOR_UPLOAD_PAUSE: "0",
          CODEVISOR_SPARKLE_PUBLIC_KEY: publicKey
            .export({ type: "spki", format: "der" })
            .subarray(-32)
            .toString("base64"),
          SPARKLE_PRIVATE_KEY: privateKey
            .export({ type: "pkcs8", format: "der" })
            .subarray(-32)
            .toString("base64")
        }
      }
    )
  const feed = (channel) => JSON.parse(readFileSync(uploaded("server", channel + ".json"), "utf8"))
  return { publish, feed, uploaded, path, sources }
}

test("only the published channel gets the runner and promotion keeps its bytes", (t) => {
  const { publish, feed, uploaded, sources } = publishFixture(t)
  publish("stable", "1.2.2", false)
  publish("alpha", "1.2.3-alpha.42", true)
  assert.equal(feed("stable").runnerArchiveBaseURL, undefined)
  assert.equal(feed("alpha").runnerProtocol, 1)
  assert.equal(feed("alpha").managedServer, undefined)
  assert.equal(
    feed("alpha").runnerArchiveBaseURL,
    "https://updates.codevisor.dev/updates/v1.2.3-alpha.42"
  )
  publish("stable", "1.2.3", true)
  assert.equal(feed("stable").runnerProtocol, 1)
  assert.equal(feed("stable").runnerArchiveBaseURL, "https://updates.codevisor.dev/updates/v1.2.3")
  for (const name of sources.filter((file) => file.startsWith("codevisor-runner"))) {
    for (const suffix of ["", ".sha256"]) {
      const artifact = (tag) => readFileSync(uploaded("updates", tag, name + suffix))
      assert.deepEqual(artifact("v1.2.3-alpha.42"), artifact("v1.2.3"))
    }
  }
})

test("a Blood feed is published only for the systems that the release names", (t) => {
  const { publish, uploaded } = publishFixture(t)
  publish("stable", "1.2.3", false)
  assert.equal(existsSync(uploaded("blood")), false)

  publish("stable", "1.2.3", false, {
    systems: "macos-arm64-app linux-x64-app linux-arm64-app windows-x64-app linux-x64-server"
  })
  const { payload } = JSON.parse(readFileSync(uploaded("blood", "stable.json"), "utf8"))
  const { build, packages } = JSON.parse(Buffer.from(payload, "base64").toString())
  assert.equal(build, 42)
  assert.deepEqual(
    packages.map(({ system, url }) => [system, url.split("/").at(-1)]),
    [
      ["macos-arm64-app", "Codevisor-macOS-arm64.zip"],
      ["linux-x64-app", "Codevisor-Linux-x64.tar.gz"],
      ["linux-arm64-app", "Codevisor-Linux-arm64.tar.gz"],
      ["windows-x64-app", "Codevisor-Windows-x64.tar.gz"],
      ["linux-x64-server", "codevisor-server-linux-x64.tar.gz"]
    ]
  )
  for (const { system, url, sha256 } of packages) {
    const file = uploaded(new URL(url).pathname)
    assert.ok(existsSync(file), `${system} is in the feed and wasn't uploaded`)
    assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), sha256)
  }
})

test("an app for Windows without a signature stops the release before its feed", (t) => {
  const { publish, uploaded } = publishFixture(t, { signed: false })
  assert.throws(
    () => publish("stable", "1.2.3", false, { systems: "linux-x64-app windows-x64-app" }),
    /can't be released without a signature/
  )
  assert.equal(existsSync(uploaded("blood")), false)
})

test("the last TypeScript server stays in the feed for the servers from before it", (t) => {
  const { publish, feed, uploaded } = publishFixture(t)
  publish("stable", "1.2.3", false)
  const last = feed("stable")

  for (const [version, build] of [
    ["2.0.0", "43"],
    ["2.0.1", "44"]
  ]) {
    publish("stable", version, false, { build, crossesFrom: "42" })
    const { next, ...top } = feed("stable")
    assert.deepEqual(top, last)
    assert.deepEqual(
      [next.crossesFrom, next.version, next.buildNumber],
      [42, version, Number(build)]
    )
    assert.match(next.targets["linux-x64"].archiveURL, new RegExp(`/v${version}/`))
    const appcast = readFileSync(uploaded("appcast-arm64.xml"), "utf8")
    assert.match(appcast, /<sparkle:minimumUpdateVersion>42</)
  }
  assert.throws(() => publish("stable", "2.0.2", false, { build: "45", crossesFrom: "41" }))
  assert.equal(feed("stable").next.buildNumber, 44)
})

test("an app that finds older data can get the last Swift version, as it was published", (t) => {
  const { publish, uploaded } = publishFixture(t)
  publish("stable", "1.2.3", false)
  publish("stable", "2.0.0", false, { build: "43", crossesFrom: "42" })
  assert.equal(existsSync(uploaded("blood")), false)

  publish("stable", "2.0.1", false, {
    build: "44",
    crossesFrom: "42",
    systems: "macos-arm64-app"
  })
  const { payload } = JSON.parse(readFileSync(uploaded("blood", "last-swift.json"), "utf8"))
  const { build, version, packages } = JSON.parse(Buffer.from(payload, "base64").toString())
  assert.deepEqual([build, version], [42, "1.2.3"])
  assert.equal(
    packages[0].url,
    "https://updates.codevisor.dev/updates/v1.2.3/Codevisor-macOS-arm64.zip"
  )
  assert.equal(packages[0].system, "macos-arm64-app")
})

test("promoting an older runner keeps clients on the server if either architecture lacks native startup", (t) => {
  const { publish, feed } = publishFixture(t, { legacyArm: true })
  publish("stable", "1.2.3", true)
  assert.equal(feed("stable").runnerProtocol, undefined)
  assert.equal(feed("stable").runnerArchiveBaseURL, "https://updates.codevisor.dev/updates/v1.2.3")
})

test("a bad runner checksum blocks publication before any upload", (t) => {
  const { path, publish, uploaded } = publishFixture(t)
  writeFileSync(path("codevisor-runner-net-linux-x64.tar.gz"), "changed")
  assert.throws(() => publish("alpha", "1.2.3-alpha.42", true), /Checksum validation failed/)
  assert.equal(existsSync(uploaded()), false)
})

test("both Linux architectures must ship the managed server before Cloud selects it for Claude", (t) => {
  const { publish, feed } = publishFixture(t, { managed: true })
  publish("alpha", "1.2.3-alpha.42", true)
  assert.equal(feed("alpha").managedServer, true)
  assert.equal(feed("alpha").runnerProtocol, 1)
})

test("an upload that fails is tried three times, and the feed never names what isn't there", (t) => {
  const name = "Codevisor-macOS-arm64.zip"
  const lucky = publishFixture(t)
  lucky.publish("alpha", "1.2.3-alpha.42", true, { failing: { name, times: 2 } })
  assert.ok(existsSync(lucky.uploaded("updates", "v1.2.3-alpha.42", name)))
  assert.ok(existsSync(lucky.uploaded("server", "alpha.json")))

  const unlucky = publishFixture(t)
  const failing = { name, times: 3 }
  assert.throws(() => unlucky.publish("alpha", "1.2.3-alpha.42", true, { failing }))
  assert.ok(!existsSync(unlucky.uploaded("appcast-arm64.xml")))
  assert.ok(!existsSync(unlucky.uploaded("server", "alpha.json")))
})
