import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { filePalette, pageArt } from "./artwork.mjs"
import { frameOptions, renderFrame, selectModel } from "./frame.mjs"
import { modelFavorites } from "./model-favorites.mjs"
import { pickerSettings } from "./picker-settings.mjs"
import { runReader } from "./reader.mjs"
import { launchPacket, macTypography } from "./typography.mjs"

const cwd = fileURLToPath(new URL(".", import.meta.url))
const output = resolve(cwd, "../../tmp/blood/build")
const tool = process.env.BLOOD_BIN || "blood"
const bundleId = createHash("sha256").update(cwd).digest("hex").slice(0, 12)
const [command = "run", ...options] = process.argv.slice(2)
const launch = command === "run" || command === "frame"
const flags = {}
if (launch) Object.assign(flags, { worktree: { type: "boolean" }, "no-build": { type: "boolean" } })
if (command === "frame") Object.assign(flags, frameOptions)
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
const { values } = parseArgs({ args: options, options: flags })
if (values.attachment && (!values.worktree || values.attachment.length > 10))
  throw new Error("Choose up to ten local --attachment paths with --worktree.")
if (values.light && values.dark) throw new Error("Choose either --light or --dark.")
if (values["manage-harnesses"] && !values.worktree)
  throw new Error("Use --manage-harnesses only with --worktree.")
if (command === "run" && (values.live || values.tab !== undefined) && !values.worktree)
  throw new Error("Use --worktree to open a chat or enable live sends.")
const repo = resolve(cwd, "../..")

async function harnessArt() {
  const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
  const symbols = join(repo, "packages/swift/CodevisorUI/Symbols")
  const harnesses = readdirSync(symbols)
    .filter((name) => /^harness-[a-z0-9_-]+\.svg$/i.test(name))
    .slice(0, 64)
    .map((name) => name.slice(8, -4))
  const artwork = await Promise.all(
    harnesses.map(async (id) => {
      try {
        const alpha = await sharp(join(symbols, "harness-" + id + ".svg"), { density: 192 })
          .resize(32, 32, { fit: "contain", background: "#0000" })
          .ensureAlpha()
          .extractChannel("alpha")
          .raw()
          .toBuffer()
        return Array.from(alpha)
      } catch {
        return []
      }
    })
  )
  return { harnesses, artwork }
}

function run(program, args, input) {
  const stdio = input ? ["pipe", "inherit", "inherit"] : "inherit"
  const child = spawnSync(program, args, { cwd, stdio, input })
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
</dict>
</plist>
`
  )
  return join(contents, "MacOS", "Codevisor Blood")
}

if (["check", "test", "lint"].includes(command)) {
  run(tool, ["--frozen", command])
} else if (command === "build" || launch) {
  mkdirSync(output, { recursive: true })
  const binary = executable()
  if (!values["no-build"]) run(tool, ["--frozen", "build", "-o", binary])
  else if (!lstatSync(binary, { throwIfNoEntry: false })?.isFile())
    throw new Error("Build the Blood client first with node apps/blood/dev.mjs build")
  if (launch) {
    const started = performance.now()
    let client
    if (values.worktree) {
      const { worktree } = await import("./worktree.mjs")
      client = await worktree(repo, {
        frame: command === "frame" ? values : undefined,
        live: command === "run" && values.live === true,
        manageHarnesses: command === "run" && values["manage-harnesses"] === true
      })
    }
    try {
      const snapshot = client?.snapshot ?? { workspaces: [] }
      const picker = client && pickerSettings(modelFavorites(repo), command === "run")
      const [icons, palette, pages] = await Promise.all([
        client ? harnessArt() : {},
        client ? filePalette(repo, snapshot.workspaces) : { files: [] },
        pageArt(snapshot.workspaces, client?.favicon)
      ])
      const navigation = {
        checkout: basename(repo),
        ...snapshot,
        ...picker?.load(),
        ...icons,
        files: palette.files,
        dark_files: palette.darkFiles,
        image_art: palette.imageArt,
        pages
      }
      const metal = macTypography(tool, cwd)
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
        await renderFrame(binary, cwd, values, navigation, { open, metal, verify: client?.verify })
      } else {
        let page
        if (values.tab !== undefined) {
          const tabs = navigation.workspaces.flatMap((w) => [w.home, ...w.tabs])
          const matches = tabs.filter(
            (t) => t && t.id === values.tab && (t.kind ?? "chat") === "chat"
          )
          if (matches.length !== 1) throw new Error("Choose an open worktree chat.")
          page = await open(values.tab)
          if (!page.ok || page.route !== values.tab)
            throw new Error("The selected chat is unavailable.")
        }
        const launchOptions = { navigation, page }
        if (values.attachment) {
          launchOptions.assets = []
          for (const path of values.attachment)
            launchOptions.assets.push(await client.files.stage(resolve(path)))
        }
        if (values.light || values.dark) launchOptions.dark = !!values.dark
        await selectModel(values, launchOptions, open)
        const input = launchPacket(launchOptions, metal)
        if (client)
          await runReader(binary, cwd, input, open, {
            files: client.files,
            picture: client.picture,
            original: client.original,
            close: () => client.close(),
            submit: client.submit,
            start: client.start,
            favorite: picker.change,
            toggle: client.toggle
          })
        else run(binary, ["--snapshot"], input)
      }
    } finally {
      await client?.close()
    }
  }
} else {
  throw new Error("Use run, frame, build, check, lint or test.")
}
