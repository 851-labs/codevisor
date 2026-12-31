import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, renameSync, statSync } from "node:fs"
import { join } from "node:path"

import { signSparkleUpdate } from "../../../scripts/release/sign-sparkle-update.mjs"

const [signed, keyFile, output, lastSwiftBuild] = process.argv.slice(2)
if (output === undefined) {
  throw new Error(
    "usage: pack-update.mjs <signed folder> <test key> <output> [<build of the last Swift version>]"
  )
}

mkdirSync(output, { recursive: true })
const plist = (key) =>
  execFileSync("plutil", ["-extract", key, "raw", "-o", "-", join(signed, "Contents/Info.plist")], {
    encoding: "utf8"
  }).trim()

const build = plist("CFBundleVersion")
const archive = join(output, `Codevisor-${build}.zip`)
pack()
const signature = signSparkleUpdate(
  readFileSync(archive),
  readFileSync(keyFile, "utf8"),
  plist("SUPublicEDKey")
)
execFileSync(
  process.execPath,
  [
    join(import.meta.dirname, "../../../scripts/release/update-appcast.mjs"),
    "--input",
    join(output, "appcast.xml"),
    "--output",
    join(output, "appcast.xml"),
    "--channel",
    "stable",
    "--version",
    plist("CFBundleShortVersionString"),
    "--build",
    build,
    "--url",
    `https://updates.codevisor.dev/rehearsal/Codevisor-${build}.zip`,
    "--signature",
    signature,
    "--length",
    String(statSync(archive).size),
    "--release-notes-url",
    "https://updates.codevisor.dev/rehearsal/notes.md",
    "--release-page-url",
    "https://updates.codevisor.dev/rehearsal",
    "--full-release-notes-url",
    "https://updates.codevisor.dev/rehearsal",
    ...(lastSwiftBuild === undefined ? [] : ["--crosses-from", lastSwiftBuild])
  ],
  { stdio: "inherit" }
)

function pack() {
  const app = join(output, "Codevisor.app")
  renameSync(signed, app)
  try {
    execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, archive])
  } finally {
    renameSync(app, signed)
  }
}
