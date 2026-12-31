import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { verifyMacCode } from "./mac-code.mjs"
import { unpackApp } from "./mac-payload.mjs"
import { connectedPlist } from "./stage.mjs"

const images = [
  ["MacOS/Codevisor Blood", "executable"],
  ["Helpers/CodevisorReader", "executable"],
  ["Frameworks/BloodImaging.node", "bundle"]
]

export function verifyLocalApp(contents, env, root = process.cwd()) {
  const plist = readFileSync(join(contents, "Info.plist"), "utf8")
  if (plist !== connectedPlist(env)) throw new Error("Wrong local app build or identifier")
  const resources = join(contents, "Resources")
  const asset = readFileSync(join(root, "apps/blood/brand/Preview.icns"))
  if (!asset.equals(readFileSync(join(resources, "Preview.icns"))))
    throw new Error("Unexpected Blood icon")
  if (!readFileSync(join(root, "LICENSE")).equals(readFileSync(join(resources, "LICENSE"))))
    throw new Error("Unexpected application license")
  const notices = readFileSync(join(resources, "ThirdPartyNotices.txt"), "utf8")
  if (
    !notices.includes("Additional notices for Codevisor Blood on macOS") ||
    !notices.includes("Node.js v26.15.1 (darwin-arm64)") ||
    !notices.includes("ws 8.18.3 (https://github.com/websockets/ws)") ||
    ["effect", "fast-check", "pure-rand", "@noble/ciphers", "@noble/curves", "@noble/hashes"].some(
      (name) => !notices.includes(name + " ")
    ) ||
    !notices.includes("GhosttyKit (Ghostty b40acce58dcf") ||
    !notices.includes("Copyright (c) 2026 @Lakr233") ||
    !notices.includes("JetBrains Mono Project Authors") ||
    !notices.includes("Nerd Fonts Symbols") ||
    !notices.includes("Oniguruma LICENSE")
  )
    throw new Error("Missing local reader notices")
  for (const [name, kind] of images) verifyMacCode(readFileSync(join(contents, name)), kind)
}

export function prepareSigning(payload, folder, env) {
  const identity = { ...env, GITHUB_RUN_ATTEMPT: env.BLOOD_BUILD_ATTEMPT }
  const contents = unpackApp(payload, folder, env.BLOOD_BUILD_SHA256, identity)
  verifyLocalApp(contents, identity)
}

if (import.meta.main)
  prepareSigning(resolve("dist/blood-app.bin"), resolve("dist/sign"), process.env)
