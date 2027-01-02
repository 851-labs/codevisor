import { execFileSync } from "node:child_process"
import { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { parseArgs } from "node:util"
import { clientLibraries } from "../../../scripts/release/blood-app/bundle.mjs"
import { MICROPHONE_REASON } from "../../../scripts/release/blood-app/identity.mjs"
import { embedBrowser, releaseApp } from "../../../scripts/release/blood-app/release-app.mjs"
import { signApp } from "../../../scripts/release/blood-app/sign.mjs"
import { writeNames } from "./windows-names.mjs"
import { openWithoutConsole } from "./windows-program.mjs"
import { stageRuntime } from "./windows-runtime.mjs"

const PACKAGE_IDENTIFIER = "dev.codevisor.Codevisor"

const { values } = parseArgs({ options: { build: { type: "string", default: "1" }, server: { type: "string" }, version: { type: "string", default: "0.0.1-dev" }, whole: { type: "boolean" } } })
if (!/^[1-9]\d{0,17}$/.test(values.build)) throw new Error("Expected a whole number for --build")
const version = values.version
if (!/^\d+\.\d+\.\d+([+-][A-Za-z0-9.+-]+)?$/.test(version)) throw new Error("Expected a version like 1.2.3")
const output = join(import.meta.dirname, "../../../build/packages")
const mac = process.platform === "darwin"
if (!mac && process.platform !== "win32") throw new Error("Use linux/package.mjs on Linux")
if (values.whole && !mac) throw new Error("--whole is for Mac packages")
const app = join(output, mac ? "Codevisor.app" : "Codevisor")
const bin = mac ? join(app, "Contents/MacOS") : app
const resources = mac ? join(app, "Contents/Resources") : app
rmSync(output, { recursive: true, force: true })
mkdirSync(bin, { recursive: true })
mkdirSync(resources, { recursive: true })
copyFileSync("LICENSE", join(resources, "LICENSE"))
copyFileSync("packages/blood/THIRD_PARTY_NOTICES.md", join(resources, "THIRD_PARTY_NOTICES.md"))
if (mac) {
  if (values.whole) {
    releaseApp({ folder: app, client: "build/client", server: values.server, version, build: values.build })
  } else packageClient()
  execFileSync("ditto", ["-c", "-k", "--keepParent", app, join(output, `Codevisor-${version}-mac.zip`)])
} else {
  copyFileSync("build/client.exe", join(bin, "Codevisor.exe"))
  openWithoutConsole(join(bin, "Codevisor.exe"))
  copyFileSync("build/screen_channel.dll", join(bin, "screen_channel.dll"))
  cpSync("build/browser", join(bin, "browser"), { recursive: true, filter: (file) => !["stamp", "debug.log"].includes(basename(file)) })
  writeNames("build/client.map", "build/client.exe", join(bin, "Codevisor.names"))
  writeFileSync(join(bin, "report-build.json"), JSON.stringify({ version: values.version.split(/[+-]/)[0], number: values.build, system: "Windows" }))
  stageRuntime(bin, process.env.VCToolsRedistDir)
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Compress-Archive -LiteralPath Codevisor -DestinationPath Codevisor-${version}-windows.zip -ErrorAction Stop`], { cwd: output })
}

function packageClient() {
  copyFileSync("build/client", join(bin, "Codevisor"))
  for (const library of clientLibraries("build/client")) copyFileSync(library, join(bin, basename(library)))
  const number = version.split(/[+-]/)[0]
  writeFileSync(join(app, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Codevisor</string>
<key>CFBundleIdentifier</key><string>${PACKAGE_IDENTIFIER}</string>
<key>CFBundleName</key><string>Codevisor</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${number}</string>
<key>CFBundleVersion</key><string>${values.build}</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSMicrophoneUsageDescription</key><string>${MICROPHONE_REASON}</string>
</dict></plist>\n`)
  embedBrowser(app, PACKAGE_IDENTIFIER)
  signApp(app, { identity: "-" })
}
