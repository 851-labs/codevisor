#!/usr/bin/env node
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { parseArgs } from "node:util"

import { signSparkleUpdate } from "../sign-sparkle-update.mjs"

const SIGNED_AS = "codevisor-update-feed-v1\n"

export function signedFeed(release, privateKey, publicKey) {
  const payload = Buffer.from(JSON.stringify(release))
  const message = Buffer.concat([Buffer.from(SIGNED_AS), payload])
  return JSON.stringify({
    payload: payload.toString("base64"),
    signature: signSparkleUpdate(message, privateKey, publicKey)
  })
}

export function describePackage(text) {
  const [system, path, url] = text.split("=")
  if (!url?.startsWith("https://"))
    throw new Error(`--package needs system=path=https URL: ${text}`)
  const contents = readFileSync(path)
  return {
    system,
    url,
    bytes: contents.length,
    sha256: createHash("sha256").update(contents).digest("hex")
  }
}

if (process.argv[1] === import.meta.filename) writeFeed()

function writeFeed() {
  const { values } = parseArgs({
    options: {
      output: { type: "string" },
      version: { type: "string" },
      build: { type: "string" },
      "public-key": { type: "string" },
      package: { type: "string", multiple: true, default: [] }
    }
  })
  const { output, version, build, "public-key": publicKey, package: packages } = values
  const privateKey = process.env.SPARKLE_PRIVATE_KEY
  if (!output || !version || !/^\d+$/.test(build ?? "") || !publicKey || !privateKey)
    throw new Error(
      "usage: SPARKLE_PRIVATE_KEY=... update-feed.mjs --output <file> --version <version> --build <number> --public-key <key> --package <system=path=url>"
    )
  if (packages.length === 0) throw new Error("A feed without packages offers nothing")
  const release = { version, build: Number(build), packages: packages.map(describePackage) }
  writeFileSync(output, signedFeed(release, privateKey, publicKey))
}
