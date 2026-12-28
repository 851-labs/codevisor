import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, delimiter, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { filePalette, newBotMask, pageArt } from "./artwork.mjs"
import { parseBuildArgs, testClient } from "./dev-build.mjs"
import { generalPreferences } from "./general-preferences.mjs"
import { openTab, selectedTab } from "./launch-tab.mjs"
import { modelFavorites } from "./model-favorites.mjs"
import { pickerSettings } from "./picker-settings.mjs"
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
if (launch || command === "build") flags.dev = { type: "boolean" }
if (launch) Object.assign(flags, { worktree: { type: "boolean" }, "no-build": { type: "boolean" } })
if (command === "frame") Object.assign(flags, frameOptions)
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

async function harnessArt() {
  const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
  const symbols = join(repo, "packages/swift/CodevisorUI/Symbols")
  const harnesses = readdirSync(symbols)
    .filter((name) => /^harness-[a-z0-9_-]+\.svg$/i.test(name))
    .slice(0, 64)
    .map((name) => name.slice(8, -4))
  async function mask(name) {
    try {
      const alpha = await sharp(join(symbols, name + ".svg"), { density: 192 })
        .resize(32, 32, { fit: "contain", background: "#0000" })
        .ensureAlpha()
        .extractChannel("alpha")
        .raw()
        .toBuffer()
      return Array.from(alpha)
    } catch {
      return []
    }
  }
  const symbolsForPR = [
    "pull-request",
    "pull-request-draft",
    "pull-request-closed",
    "merge",
    "branch-check",
    "branch-x",
    "branch-dot"
  ]
  const [artwork, branch_art, new_bot_art, pull_request_art] = await Promise.all([
    Promise.all(harnesses.map((id) => mask("harness-" + id))),
    mask("git-branch"),
    newBotMask(sharp, repo),
    Promise.all(symbolsForPR.map(async (name) => ({ name, mask: await mask("git-" + name) })))
  ])
  return { harnesses, artwork, branch_art, new_bot_art, pull_request_art }
}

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
} else if (command === "build" || launch) {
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
    writeFileSync(join(resources, "ThirdPartyNotices.txt"), syntaxNotices())
  } else if (!lstatSync(binary, { throwIfNoEntry: false })?.isFile())
    throw new Error(
      "Build the Blood client first with node apps/blood/dev.mjs build" +
        (build.args.includes("--dev") ? " --dev" : "")
    )
  if (launch) {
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
        client ? harnessArt() : {},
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
  throw new Error("Use run, frame, build, check, lint or test.")
}
