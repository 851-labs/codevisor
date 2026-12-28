import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, delimiter, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { frameEnvironment } from "../desktop/dev-settings.mjs"
import { filePalette, harnessArt, pageArt } from "./artwork.mjs"
import { parseBuildArgs, testClient } from "./dev-build.mjs"
import { generalPreferences } from "./general-preferences.mjs"
import { openTab, selectedTab } from "./launch-tab.mjs"
import { modelFavorites } from "./model-favorites.mjs"
import { pickerSettings } from "./picker-settings.mjs"
import { playgroundOptions, playgroundPlan, runPlayground } from "./playground.mjs"
import { launchPacket, macTypography } from "./typography.mjs"
import { windowsCompile } from "./windows-build.mjs"

const cwd = fileURLToPath(new URL(".", import.meta.url))
const tool = process.env.BLOOD_BIN || "blood"
const bundleId = createHash("sha256").update(cwd).digest("hex").slice(0, 12)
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
if (command === "run")
  Object.assign(flags, {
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

function compile(args, libraries = []) {
  const env = libraries.length
    ? {
        ...process.env,
        LIBRARY_PATH: [...libraries, process.env.LIBRARY_PATH].filter(Boolean).join(delimiter)
      }
    : process.env
  const invoke = (directory) => spawnSync(tool, args, { cwd: directory, stdio: "inherit", env })
  const native = args[1] === "build" || args[1] === "test"
  const child =
    process.platform === "win32" && native
      ? windowsCompile(tool, cwd, invoke, args[1] === "test")
      : invoke(cwd)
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
  <key>CFBundleIdentifier</key><string>com.851labs.Codevisor.Blood.Development.${bundleId}</string>
  <key>CFBundleName</key><string>Codevisor Blood</string>
  <key>CFBundleIconFile</key><string>Preview.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSDownloadsFolderUsageDescription</key><string>Codevisor Blood saves images here when you choose Download.</string>
</dict>
</plist>
`
  )
  return join(contents, "MacOS", "Codevisor Blood")
}

async function prepareSyntax() {
  const { buildSyntax } = await import("./build-syntax.mjs")
  return buildSyntax(output, tool)
}

if (command === "test") {
  await testClient(values.filter, compile, prepareSyntax)
} else if (command === "check" || command === "lint") {
  compile(["--frozen", command])
} else if (command === "build" || launch || playground || preview) {
  mkdirSync(output, { recursive: true })
  const binary = executable()
  if (!values["no-build"]) {
    const libraries = await prepareSyntax()
    compile([...build.args, "-o", binary], libraries)
    const { syntaxNotices } = await import("../desktop/syntax/grammars.mjs")
    const resources =
      process.platform === "darwin"
        ? join(output, "Codevisor Blood.app/Contents/Resources")
        : output
    mkdirSync(resources, { recursive: true })
    if (process.platform === "darwin")
      copyFileSync(join(cwd, "brand/Preview.icns"), join(resources, "Preview.icns"))
    if (preview && process.platform === "win32") {
      const { installIcon } = await import("./ci/icon.mjs")
      installIcon(binary)
    }
    const extra = readFileSync(join(cwd, "syntax-credits.txt"))
    writeFileSync(join(resources, "ThirdPartyNotices.txt"), Buffer.concat([syntaxNotices(), extra]))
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
    await runPlayground(binary, cwd, playground, await macTypography(tool, cwd))
  } else if (launch) {
    const started = performance.now()
    const typography = macTypography(tool, cwd)
    let client
    if (values.worktree) {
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
      const picker = client && pickerSettings(modelFavorites(repo), command === "run")
      const [icons, palette, pages, updates, metal] = await Promise.all([
        client ? harnessArt(repo) : {},
        client ? filePalette(repo, snapshot.workspaces) : { files: [] },
        pageArt(snapshot.workspaces, client?.favicon),
        client?.initialUpdates,
        typography
      ])
      const navigation = {
        checkout: basename(repo),
        ...snapshot,
        updates,
        ...picker?.load(),
        ...icons,
        files: palette.files,
        dark_files: palette.darkFiles,
        image_art: palette.imageArt,
        pages
      }
      async function open(route) {
        const reply = await client.open(route)
        picker.models(reply)
        if (reply.entries) palette.decorate(reply.entries)
        if (reply.links) palette.decorate(reply.links.map((link) => link.tab))
        return reply
      }
      if (command === "frame") {
        if (values.timings)
          console.error("frame initialize %dms", Math.round(performance.now() - started))
        await renderFrame(binary, cwd, values, navigation, {
          open,
          metal,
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
        const settings = generalPreferences(repo)
        const launchOptions = { navigation, page, ...settings.load() }
        if (values.attachment) {
          launchOptions.assets = []
          for (const path of values.attachment)
            launchOptions.assets.push(await client.files.stage(resolve(path)))
        }
        if (values.light || values.dark) launchOptions.dark = !!values.dark
        await selectModel(values, launchOptions, open, { interactive: true })
        const { runReader } = await import("./reader.mjs")
        const input = launchPacket(launchOptions, metal)
        if (client)
          await runReader(binary, cwd, input, open, {
            files: client.files,
            picture: client.picture,
            thumbnail: client.thumbnail,
            original: client.original,
            workspaceOriginal: client.workspaceOriginal,
            close: () => client.close(),
            botForm: client.botForm,
            addProject: client.addProject,
            submit: client.submit,
            start: client.start,
            preferences: settings.change,
            favorite: picker.change,
            pin: client.pin,
            section: client.section,
            star: client.star,
            rename: client.rename,
            attention: client.attention,
            archive: client.archive,
            toggle: client.toggle
          })
        else
          await runReader(binary, cwd, input, undefined, {
            preferences: settings.change,
            offline: true
          })
      }
    } finally {
      await client?.close()
    }
  }
} else {
  throw new Error("Use run, frame, playground, preview, build, check, lint or test.")
}
