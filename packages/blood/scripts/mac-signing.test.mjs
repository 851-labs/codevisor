import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { DESIGNATED_REQUIREMENT, IDENTITY } from "../../../scripts/release/blood-app/identity.mjs"
import { macSigning, signMacBundle } from "./mac-signing.mjs"

test("the developer package stays separate even when release signing is configured", () => {
  const local = macSigning(false, { APPLE_CODESIGN_IDENTITY: "fixture" })
  assert.notEqual(local.identifier, IDENTITY.bundleIdentifier)
  assert.deepEqual(local.flags, ["--force", "--sign", "-"])
})

test("developer and release apps have the same microphone entitlement", () => {
  const local = macSigning(false, {})
  const release = macSigning(true, { APPLE_CODESIGN_IDENTITY: "fixture" })
  assert.deepEqual(local.appFlags, release.appFlags)
  assert.equal(local.appFlags[0], "--entitlements")
  assert.match(readFileSync(local.appFlags[1], "utf8"), /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/)
})

test("signed packages check the Swift app requirement after both libraries are signed", () => {
  assert.throws(() => macSigning(true, {}), /APPLE_CODESIGN_IDENTITY/)
  assert.throws(() => macSigning(true, { APPLE_CODESIGN_IDENTITY: "-" }), /APPLE_CODESIGN_IDENTITY/)
  const signed = macSigning(true, { APPLE_CODESIGN_IDENTITY: "fixture" })
  assert.equal(signed.identifier, IDENTITY.bundleIdentifier)
  const commands = []
  signMacBundle((tool, args) => commands.push([tool, ...args]), signed, "demo.app", ["screen", "host"])
  assert.deepEqual(commands.map((args) => args.at(-1)), ["screen", "host", "demo.app", "demo.app"])
  assert.ok(commands[2].includes("--entitlements"))
  assert.deepEqual(commands[3], ["codesign", "--verify", "--deep", "--strict", `-R=${DESIGNATED_REQUIREMENT}`, "demo.app"])
})
