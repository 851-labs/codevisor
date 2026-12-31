import { execFileSync } from "node:child_process"
import { join } from "node:path"

import { DESIGNATED_REQUIREMENT, IDENTITY } from "./identity.mjs"

const release = join(import.meta.dirname, "..")

export function signApp(folder, { identity = ourCertificate() } = {}) {
  const sign = (path, ...more) =>
    execFileSync(
      join(release, "codesign-with-timestamp-retry.sh"),
      ["--force", "--options", "runtime", "--timestamp", "--sign", identity, ...more, path],
      { stdio: "inherit", timeout: 120_000 }
    )
  sign(
    join(folder, "Contents/Helpers/codevisor-update"),
    "--identifier",
    `${IDENTITY.bundleIdentifier}.update`
  )
  sign(folder, "--entitlements", join(release, "app-entitlements.plist"))
  checkApp(folder)
}

function ourCertificate() {
  const list = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
    encoding: "utf8"
  })
  const line = list
    .split("\n")
    .find(
      (each) => each.includes('"Developer ID Application:') && each.includes(`(${IDENTITY.team})`)
    )
  if (line === undefined)
    throw new Error(`No Developer ID certificate of team ${IDENTITY.team} here`)
  return line.trim().split(" ")[1]
}

export function checkApp(folder) {
  const verify = ["--verify", "--deep", "--strict", `-R=${DESIGNATED_REQUIREMENT}`, folder]
  execFileSync("codesign", verify, { stdio: "inherit" })
}

export function designatedRequirement(folder) {
  const text = execFileSync("codesign", ["-d", "-r-", folder], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"]
  })
  return text.slice(text.indexOf("designated =>")).trim()
}
