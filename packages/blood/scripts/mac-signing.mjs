import { join } from "node:path"
import { DESIGNATED_REQUIREMENT, IDENTITY } from "../../../scripts/release/blood-app/identity.mjs"

export function macSigning(sign, environment) {
  const appFlags = ["--entitlements", join(import.meta.dirname, "../../../scripts/release/app-entitlements.plist")]
  if (!sign) return { identifier: "dev.codevisor.Codevisor", flags: ["--force", "--sign", "-"], appFlags, requirement: [] }
  const certificate = environment.APPLE_CODESIGN_IDENTITY?.trim()
  if (!certificate || certificate === "-") throw new Error("--sign requires APPLE_CODESIGN_IDENTITY for Developer ID signing")
  return {
    identifier: IDENTITY.bundleIdentifier,
    flags: ["--force", "--options", "runtime", "--timestamp", "--sign", certificate],
    appFlags,
    requirement: [`-R=${DESIGNATED_REQUIREMENT}`]
  }
}

export function signMacBundle(exec, signing, app, libraries) {
  for (const path of libraries) exec("codesign", [...signing.flags, path])
  exec("codesign", [...signing.flags, ...signing.appFlags, app])
  exec("codesign", ["--verify", "--deep", "--strict", ...signing.requirement, app])
}
