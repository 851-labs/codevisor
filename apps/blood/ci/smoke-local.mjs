import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join, resolve } from "node:path"

import { exerciseHelper } from "../mac/exercise.mjs"
import { verifyLocalApp } from "./mac-verify.mjs"
import { smokeBlood } from "./smoke.mjs"
import { verifyDigest } from "./verify.mjs"

const folder = resolve("dist/blood")
const file = resolve("dist/Codevisor-Blood-Local-macOS-arm64.zip")
verifyDigest(file, process.env.MAC_SHA256)
mkdirSync(folder)
execFileSync("/usr/bin/ditto", ["-x", "-k", file, folder])
const app = join(folder, "Codevisor Blood.app")
const contents = join(app, "Contents")
verifyLocalApp(contents, {
  ...process.env,
  GITHUB_RUN_ATTEMPT: process.env.BLOOD_BUILD_ATTEMPT
})
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app])
execFileSync("/usr/bin/xcrun", ["stapler", "validate", app], { stdio: "inherit" })
execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=2", app], {
  stdio: "inherit"
})
smokeBlood({ local: "signed" })
await exerciseHelper(join(contents, "Helpers/CodevisorReader"))
console.log("Verified the signed application and exercised both modes in isolated workspaces.")
