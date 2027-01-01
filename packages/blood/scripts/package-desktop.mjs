import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { macSigning, signMacBundle } from "./mac-signing.mjs"
import { stageRuntime } from "./windows-runtime.mjs"

const { values } = parseArgs({ options: { build: { type: "string", default: "1" }, sign: { type: "boolean" }, version: { type: "string", default: "0.0.1-dev" } } })
if (!/^[1-9]\d{0,17}$/.test(values.build)) throw new Error("Expected a whole number for --build")
const version = values.version
if (!/^\d+\.\d+\.\d+([+-][A-Za-z0-9.+-]+)?$/.test(version)) throw new Error("Expected a version like 1.2.3")
const output = join(import.meta.dirname, "../../../build/packages")
const mac = process.platform === "darwin"
if (!mac && process.platform !== "win32") throw new Error("Use linux/package.mjs on Linux")
if (values.sign && !mac) throw new Error("--sign is for Mac packages")
const signing = macSigning(values.sign, process.env)
const app = join(output, mac ? "Codevisor.app" : "Codevisor")
const bin = mac ? join(app, "Contents/MacOS") : app
const resources = mac ? join(app, "Contents/Resources") : app
rmSync(output, { recursive: true, force: true })
mkdirSync(bin, { recursive: true })
mkdirSync(resources, { recursive: true })
copyFileSync("LICENSE", join(resources, "LICENSE"))
copyFileSync("packages/blood/THIRD_PARTY_NOTICES.md", join(resources, "THIRD_PARTY_NOTICES.md"))
if (mac) {
  copyFileSync("build/client", join(bin, "Codevisor"))
  const library = join(bin, "libscreen_channel.dylib")
  copyFileSync("build/libscreen_channel.dylib", library)
  const host = join(bin, "libCodevisorMacHost.dylib")
  copyFileSync("build/libCodevisorMacHost.dylib", host)
  const number = version.split(/[+-]/)[0]
  writeFileSync(join(app, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Codevisor</string>
<key>CFBundleIdentifier</key><string>${signing.identifier}</string>
<key>CFBundleName</key><string>Codevisor</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${number}</string>
<key>CFBundleVersion</key><string>${values.build}</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSMicrophoneUsageDescription</key><string>Codevisor uses the microphone so you can talk to a bot on a call.</string>
</dict></plist>\n`)
  execFileSync("node", [
    "scripts/heavy.mjs", "sh", "packages/blood/scripts/browser/pages.sh", app, signing.identifier
  ], {
    stdio: "inherit",
    env: { ...process.env, EXPANDED_CODE_SIGN_IDENTITY: values.sign ? process.env.APPLE_CODESIGN_IDENTITY.trim() : "-" }
  })
  signMacBundle(execFileSync, signing, app, [library, host, join(app, "Contents/Frameworks/WebPage.dylib")])
  execFileSync("ditto", ["-c", "-k", "--keepParent", app, join(output, `Codevisor-${version}-mac.zip`)])
} else {
  copyFileSync("build/client.exe", join(bin, "Codevisor.exe"))
  copyFileSync("build/screen_channel.dll", join(bin, "screen_channel.dll"))
  writeFileSync(join(bin, "report-build.json"), JSON.stringify({ version: values.version.split(/[+-]/)[0], number: values.build, system: "Windows" }))
  stageRuntime(bin, process.env.VCToolsRedistDir)
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Compress-Archive -LiteralPath Codevisor -DestinationPath Codevisor-${version}-windows.zip -ErrorAction Stop`], { cwd: output })
}
