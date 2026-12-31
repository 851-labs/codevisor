import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, createPublicKey, verify } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const SEED = "nWGxne/9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A="
const PUBLIC_KEY = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo="

const writeFeed = (output, ...more) =>
  execFileSync(
    process.execPath,
    [
      join(import.meta.dirname, "blood-app/update-feed.mjs"),
      "--output",
      output,
      "--version",
      "2.0.0",
      "--build",
      "6",
      "--public-key",
      PUBLIC_KEY,
      ...more
    ],
    { env: { ...process.env, SPARKLE_PRIVATE_KEY: SEED }, stdio: "pipe" }
  )

const isSigned = ({ payload, signature }, prefix) =>
  verify(
    null,
    Buffer.concat([Buffer.from(prefix), Buffer.from(payload, "base64")]),
    createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(PUBLIC_KEY, "base64")
      ]),
      format: "der",
      type: "spki"
    }),
    Buffer.from(signature, "base64")
  )

test("the feed names each package with its size and checksum, signed as a feed only", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-blood-feed-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const archive = join(folder, "server.tar.gz")
  const output = join(folder, "stable.json")
  writeFileSync(archive, "archive")

  writeFeed(output, "--package", `linux-x64-server=${archive}=https://example.com/server.tar.gz`)

  const feed = JSON.parse(readFileSync(output, "utf8"))
  assert.ok(isSigned(feed, "codevisor-update-feed-v1\n"))
  assert.ok(!isSigned(feed, ""))
  assert.deepEqual(JSON.parse(Buffer.from(feed.payload, "base64").toString()), {
    version: "2.0.0",
    build: 6,
    packages: [
      {
        system: "linux-x64-server",
        url: "https://example.com/server.tar.gz",
        bytes: 7,
        sha256: createHash("sha256").update("archive").digest("hex")
      }
    ]
  })
})

test("a feed without packages or with an insecure address isn't written", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-blood-feed-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const output = join(folder, "stable.json")
  assert.throws(() => writeFeed(output), /offers nothing/)
  assert.throws(
    () => writeFeed(output, "--package", `linux-x64-server=${output}=http://example.com/a`),
    /https URL/
  )
})
