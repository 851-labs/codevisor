import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"

import { buildSyntax, nativeBuildEnv } from "../build-syntax.mjs"
import { connectedPlist, licenseFiles } from "../ci/stage.mjs"
import { buildPlan } from "../dev-build.mjs"
import { syntaxNotices } from "../syntax/grammars.mjs"
import { appSources } from "./app-source.mjs"
import { buildReader } from "./build-reader.mjs"
import { ghosttyKit, ghosttyNotices } from "./ghostty.mjs"
import { workspace, fetchKit, kitNotices } from "./giftapfel.mjs"
import { testHost } from "./host-tests.mjs"

const root = resolve(import.meta.dirname, "..")
const repo = resolve(root, "../..")
const product = "Codevisor Blood"

async function compile(tool, binary, dev) {
  const cwd = workspace(tool, "installed")
  const terminal = ghosttyKit(repo)
  appSources(root, cwd, true, terminal)
  fetchKit(tool, cwd)
  const libraries = await buildSyntax(join(repo, "tmp/blood/app"), tool)
  const env = nativeBuildEnv([...libraries, terminal.dir], {
    ...process.env,
    BLOOD_TOOLCHAIN: "local",
    MACOSX_DEPLOYMENT_TARGET: "15.0"
  })
  const options = { cwd, env, stdio: "inherit" }
  const blood = (...words) =>
    execFileSync(process.execPath, [join(repo, "scripts/heavy.mjs"), tool, ...words], options)
  blood("--frozen", "check", ".")
  blood("--frozen", "lint", ".")
  blood(...buildPlan(dev).args, "codevisor.installed.main", "-o", binary)
  return kitNotices(cwd)
}

function resources(contents, sdk, reader, kit) {
  const folder = join(contents, "Resources")
  mkdirSync(folder, { mode: 0o755 })
  const files = {
    ...licenseFiles(repo, sdk),
    "Preview.icns": readFileSync(join(root, "brand/Preview.icns")),
    "ThirdPartyNotices.txt": Buffer.concat([
      syntaxNotices(),
      readFileSync(join(root, "syntax-credits.txt")),
      Buffer.from("\n" + reader),
      kit,
      ghosttyNotices()
    ])
  }
  for (const [file, bytes] of Object.entries(files))
    writeFileSync(join(folder, file), bytes, { flag: "wx", mode: 0o644 })
}

export async function buildApp(output, { dev = false, env = process.env } = {}) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("Codevisor Blood for Mac requires an Apple silicon Mac")
  const tool = env.BLOOD_BIN
  if (!tool || !isAbsolute(tool) || !tool.endsWith("/blood"))
    throw new Error("Set BLOOD_BIN to the absolute path of the pinned Blood compiler")
  const plist = connectedPlist(env)
  const scratch = mkdtempSync(join(tmpdir(), "blood-mac-"))
  const app = resolve(output, product + ".app")
  const contents = join(app, "Contents")
  const main = join(contents, "MacOS", product)
  try {
    testHost(scratch)
    mkdirSync(app, { mode: 0o755 })
    mkdirSync(contents, { mode: 0o755 })
    mkdirSync(dirname(main), { mode: 0o755 })
    writeFileSync(join(contents, "Info.plist"), plist, { flag: "wx", mode: 0o644 })
    const kit = await compile(tool, main, dev)
    const notices = await buildReader(contents, scratch)
    resources(contents, dirname(tool), notices, kit)
    for (const path of [
      main,
      join(contents, "Helpers/CodevisorReader"),
      join(contents, "Frameworks/BloodImaging.node")
    ])
      chmodSync(path, 0o755)
    return contents
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
