import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"

import { layModelViewer } from "../../../packages/blood/scripts/browser/model-viewer.mjs"
import { bundleApp, clientLibraries } from "./bundle.mjs"
import { checkRelease } from "./check.mjs"
import { IDENTITY } from "./identity.mjs"
import { signApp } from "./sign.mjs"
import { BROWSER_KEY_LIBRARY, loadAtStart } from "./start-library.mjs"

const repo = join(import.meta.dirname, "../../..")
const SERVER = "darwin-arm64"

export function releaseApp({ folder, client, server, version, build }) {
  refuseSecondCodevisor()
  const work = join(repo, "build/app-parts")
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  const updater = join(work, "codevisor-update")
  run(process.execPath, [join(import.meta.dirname, "build-updater.mjs"), updater])
  bundleApp({
    folder,
    program: client,
    libraries: clientLibraries(client),
    updater,
    icons: compileIcons(join(work, "icons")),
    server: server ?? stageServer(join(work, "server"), version, build),
    version,
    build
  })
  const resources = join(folder, "Contents/Resources")
  copyFileSync(join(repo, "LICENSE"), join(resources, "LICENSE"))
  const notices = "THIRD_PARTY_NOTICES.md"
  copyFileSync(join(repo, "packages/blood", notices), join(resources, notices))
  embedBrowser(folder, IDENTITY.bundleIdentifier)
  signApp(folder, { identity: "-" })
  checkRelease(folder, { version, build, isSigned: false })
  rmSync(work, { recursive: true, force: true })
}

export function embedBrowser(folder, identifier) {
  const script = join(repo, "packages/blood/scripts/browser/pages.sh")
  run(process.execPath, [join(repo, "scripts/heavy.mjs"), "sh", script, folder, identifier])
  layModelViewer(join(folder, "Contents/Resources"))
  loadAtStart(join(folder, "Contents/MacOS", IDENTITY.name), BROWSER_KEY_LIBRARY)
}

function refuseSecondCodevisor() {
  if (process.env.CI || !existsSync("/Applications/Codevisor.app")) return
  throw new Error(
    "This app has the identity of the installed Codevisor, and macOS would mix up the two. Build it on a Mac without Codevisor."
  )
}

function compileIcons(folder) {
  mkdirSync(folder)
  const words = ["--compile", folder, "--app-icon", "AppIcon", "--platform", "macosx"]
  run("xcrun", [
    "actool",
    join(repo, "apps/macos/Codevisor/Resources/AppIcon.icon"),
    ...words,
    "--minimum-deployment-target",
    IDENTITY.minimumSystemVersion,
    "--output-partial-info-plist",
    join(folder, "partial.plist")
  ])
  return folder
}

function stageServer(folder, version, build) {
  const stage = join(repo, "apps/server-blood/release/stage.mjs")
  run(process.execPath, [stage, version, join(folder, SERVER), SERVER], {
    CODEVISOR_BUILD_NUMBER: String(build)
  })
  return folder
}

function run(program, words, environment) {
  const env = { ...process.env, ...environment }
  execFileSync(program, words, { cwd: repo, stdio: "inherit", env })
}
