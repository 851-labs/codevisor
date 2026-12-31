import { spawnSync } from "node:child_process"
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { filePalette, harnessArt, pageArt } from "./artwork.mjs"
import { buildSyntax, nativeBuildEnv } from "./build-syntax.mjs"
import { developmentBundleId, parseBuildArgs, testClient } from "./dev-build.mjs"
import { frameEnvironment } from "./dev-settings.mjs"
import { launchPacket } from "./launch-packet.mjs"
import { openTab, selectedTab } from "./launch-tab.mjs"
import { appSources } from "./mac/app-source.mjs"
import { connectionChoice } from "./mac/choice.mjs"
import { ghosttyKit, ghosttyNotices } from "./mac/ghostty.mjs"
import { fetchKit, fetchLocked, kitArgs, kitNotices, workspace } from "./mac/giftapfel.mjs"
import { playgroundOptions, playgroundPlan, runPlayground } from "./playground.mjs"
import { readerSession } from "./reader-session.mjs"
import { windowsCompile } from "./windows-build.mjs"

const cwd = fileURLToPath(new URL(".", import.meta.url))
const [command = "run", ...options] = process.argv.slice(2)
const launch = command === "run" || command === "frame"
let frames = {}
if (launch) frames = await import("./frame.mjs")
const { frameOptions, frameWorktree, renderFrame, selectModel } = frames
const flags = {}
const preview = command === "preview"
if (preview)
  Object.assign(flags, { "no-build": { type: "boolean" }, "build-only": { type: "boolean" } })
if (preview || launch || command === "build") flags.dev = { type: "boolean" }
if (launch) Object.assign(flags, { worktree: { type: "boolean" }, "no-build": { type: "boolean" } })
if (command === "frame") Object.assign(flags, frameOptions)
if (command === "playground") Object.assign(flags, playgroundOptions)
if (command === "test") flags.filter = { type: "string", short: "k", multiple: true }
if (command === "test" || command === "lint") flags.portable = { type: "boolean" }
if (command === "run")
  Object.assign(flags, {
    local: { type: "string" },
    light: { type: "boolean" },
    dark: frameOptions.dark,
    live: { type: "boolean" },
    attachment: frameOptions.attachment,
    "manage-harnesses": { type: "boolean" },
    tab: frameOptions.tab,
    harness: frameOptions.harness,
    model: frameOptions.model,
    effort: frameOptions.effort
  })
const { values, tokens, build } = parseBuildArgs(command, options, flags)
const local = connectionChoice(command, options, values)
const playground = command === "playground" && playgroundPlan(values, options)
if (options.filter((arg) => /^--tab(?:=|$)/.test(arg)).length > 1)
  throw new Error("Choose one --tab.")
if (values.attachment && (!values.worktree || values.attachment.length > 10))
  throw new Error("Choose up to ten local --attachment paths with --worktree.")
if (values.light && values.dark) throw new Error("Choose either --light or --dark.")
if (values["manage-harnesses"] && !values.worktree)
  throw new Error("Use --manage-harnesses only with --worktree.")
if (command === "run" && (values.live || values.tab !== undefined) && !values.worktree)
  throw new Error("Use --worktree to open a tab or enable live sends.")
const frame = command === "frame" && frameWorktree(values, tokens)
const repo = resolve(cwd, "../..")
const output = join(repo, "tmp/blood", build.directory)

const useKit = process.platform === "darwin" && !values.portable
const commands = ["run", "frame", "playground", "preview", "build", "check", "lint", "test"]
const compiles = commands.includes(command) && !values["no-build"]
let tool
if (compiles) tool = await pinnedBlood()
const terminal =
  useKit &&
  !preview &&
  !playground &&
  !values["no-build"] &&
  ["test", "build", "run"].includes(command)
    ? ghosttyKit(repo)
    : undefined
let stage

async function pinnedBlood() {
  const { ensureBlood } = await import("../../packages/devtools/src/blood-artifact.ts")
  const blood = await ensureBlood(useKit ? "mac" : "portable")
  Object.assign(process.env, blood.environment)
  if (!useKit) fetchLocked(blood.tool, cwd)
  return blood.tool
}

function compile(args, libraries = []) {
  const env = nativeBuildEnv(terminal ? [...libraries, terminal.dir] : libraries)
  if (useKit) {
    if (!stage) {
      stage = workspace(tool, command)
      appSources(cwd, stage, false, terminal)
      fetchKit(tool, stage)
    }
    env.BLOOD_TOOLCHAIN = "local"
    env.MACOSX_DEPLOYMENT_TARGET = "15.0"
    args = kitArgs(args)
  }
  const queued = [join(repo, "scripts/heavy.mjs"), tool, ...args]
  const invoke = (directory) =>
    spawnSync(process.execPath, queued, { cwd: directory, stdio: "inherit", env })
  const native = args[1] === "build" || args[1] === "test"
  const child =
    process.platform === "win32" && native
      ? windowsCompile(tool, cwd, invoke, args[1] === "test")
      : invoke(stage ?? cwd)
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status ?? 1)
}

function executable() {
  if (process.platform === "win32") return join(output, "codevisor-blood.exe")
  if (process.platform !== "darwin") return join(output, "codevisor-blood")
  const contents = join(output, "Codevisor Blood.app", "Contents")
  mkdirSync(join(contents, "MacOS"), { recursive: true })
  writeFileSync(
    join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>Codevisor Blood</string>
  <key>CFBundleIdentifier</key><string>${developmentBundleId(cwd, build)}</string>
  <key>CFBundleName</key><string>Codevisor Blood</string>
  <key>CFBundleIconFile</key><string>Preview.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSHighResolutionCapable</key><true/>
${!preview && !playground && useKit ? "  <key>NSMicrophoneUsageDescription</key><string>Use your microphone when you start a voice call with a bot.</string>\n" : ""}  <key>NSDownloadsFolderUsageDescription</key><string>Codevisor Blood saves images here when you choose Download.</string>
</dict>
</plist>
`
  )
  return join(contents, "MacOS", "Codevisor Blood")
}

function prepareSyntax() {
  return buildSyntax(output, tool)
}

if (command === "test") {
  await testClient(values.filter, compile, prepareSyntax, values.portable)
} else if (command === "check" || command === "lint") {
  compile(["--frozen", command])
} else if (command === "build" || launch || playground || preview) {
  mkdirSync(output, { recursive: true })
  const binary = executable()
  if (!values["no-build"]) {
    const libraries = await prepareSyntax()
    const compileTo = (path) => compile([...build.args, "-o", path], libraries)
    if (preview && process.platform === "win32") {
      const { buildWindowsPreview } = await import("./ci/icon.mjs")
      buildWindowsPreview(binary, compileTo)
    } else compileTo(binary)
    const { syntaxNotices } = await import("./syntax/grammars.mjs")
    const resources =
      process.platform === "darwin"
        ? join(output, "Codevisor Blood.app/Contents/Resources")
        : output
    mkdirSync(resources, { recursive: true })
    if (process.platform === "darwin")
      copyFileSync(join(cwd, "brand/Preview.icns"), join(resources, "Preview.icns"))
    const extra = readFileSync(join(cwd, "syntax-credits.txt"))
    writeFileSync(
      join(resources, "ThirdPartyNotices.txt"),
      Buffer.concat([
        syntaxNotices(),
        extra,
        ...(stage ? [kitNotices(stage)] : []),
        ...(terminal ? [ghosttyNotices()] : [])
      ])
    )
  } else if (!lstatSync(binary, { throwIfNoEntry: false })?.isFile())
    throw new Error(
      "Build the Blood client first with node apps/blood/dev.mjs " +
        (preview ? "preview --build-only" : "build") +
        (build.args.includes("--dev") ? " --dev" : "")
    )
  if (preview && !values["build-only"]) {
    const child = spawnSync(binary, [], {
      cwd,
      env: frameEnvironment(),
      stdio: ["ignore", "inherit", "inherit"]
    })
    if (child.error) throw child.error
    if (child.status !== 0) process.exit(child.status ?? 1)
  } else if (playground) {
    await runPlayground(binary, cwd, playground)
  } else if (launch) {
    const started = performance.now()
    let client
    if (local) {
      const { managedClient } = await import("./worktree.mjs")
      client = await managedClient(homedir(), local)
    } else if (values.worktree) {
      const { worktree } = await import("./worktree.mjs")
      client = await worktree(repo, {
        ...frame,
        reportUpdates: command === "run" || frame.reportUpdates,
        live: command === "run" && values.live === true,
        manageHarnesses: command === "run" && values["manage-harnesses"] === true
      })
    }
    try {
      const snapshot = client?.snapshot ?? { workspaces: [] }
      const [icons, palette, pages, updates] = await Promise.all([
        client ? harnessArt(repo) : {},
        client ? filePalette(repo, snapshot.workspaces) : { files: [] },
        pageArt(snapshot.workspaces, client?.favicon),
        client?.initialUpdates
      ])
      const {
        open,
        navigation,
        options: launchOptions,
        callbacks
      } = readerSession(client, {
        profiles: client?.profiles ?? repo,
        palette,
        icons,
        pages,
        updates,
        checkout: local ? undefined : basename(repo),
        interactive: command === "run"
      })
      if (command === "frame") {
        if (values.timings)
          console.error("frame initialize %dms", Math.round(performance.now() - started))
        await renderFrame(binary, cwd, values, navigation, {
          open,
          verify: client?.verify,
          thumbnail: client?.thumbnail
        })
      } else {
        let page
        if (values.tab !== undefined) {
          const tab = selectedTab(values, navigation)
          if (tab.raster) page = { ok: true, route: tab.id }
          else page = await openTab(tab, open)
        }
        if (page) launchOptions.page = page
        if (values.attachment) {
          launchOptions.assets = []
          for (const path of values.attachment)
            launchOptions.assets.push(await client.files.stage(resolve(path)))
        }
        if (values.light || values.dark) launchOptions.dark = !!values.dark
        await selectModel(values, launchOptions, open, { interactive: true })
        const { runReader } = await import("./reader.mjs")
        const input = launchPacket(launchOptions)
        if (local) await client.verify()
        await runReader(binary, cwd, input, open, callbacks)
      }
    } finally {
      await client?.close()
    }
  }
} else {
  throw new Error("Use run, frame, playground, preview, build, check, lint or test.")
}
