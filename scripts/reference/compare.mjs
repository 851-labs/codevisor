import { execFileSync } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { runSteps } from "./menu-steps.mjs"
import { describeMove, movedBlocks } from "./places.mjs"
import { blank, paste, readPng, writePng } from "./png.mjs"

const branch = "swift-reference"
const fetched = `refs/remotes/origin/${branch}`
const gap = 16
const gapColor = [128, 128, 128]
const visibleDifference = 12
const markedColor = [255, 0, 80]
const fadedShare = 0.25
const worlds = { "sidebar-offline": "offline", "inspector-family": "family", "pane-tree": "panes" }

const root = fileURLToPath(new URL("../..", import.meta.url))
const steps = JSON.parse(await readFile(join(root, "apps/client/reference.json"), "utf8"))
const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    light: { type: "boolean", default: false },
    dark: { type: "boolean", default: false },
    picture: { type: "string" },
    places: { type: "boolean", default: false },
    "macos-26": { type: "boolean", default: false },
    inactive: { type: "boolean", default: false },
    list: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false }
  }
})

const system = options["macos-26"] ? "macos-26" : ""
const forced = [system, options.inactive ? "inactive" : ""].filter(Boolean)
const scrollBarsOfThatMac = system ? ["legacy-scrollers"] : []
const clientLook = [...forced, ...scrollBarsOfThatMac]
const folder = forced.map((part) => `${part}/`).join("")
const suffix = forced.map((part) => `-${part}`).join("")

const git = (...words) => execFileSync("git", words, { cwd: root, maxBuffer: 64 * 1024 * 1024 })
const drive = (...words) =>
  execFileSync("sh", [join(root, "packages/blood/scripts/tool.sh"), "drive", ...words], {
    cwd: root,
    encoding: "utf8",
    env: clientLook.length > 0 ? { ...process.env, MISO_LOOK: clientLook.join(",") } : process.env,
    stdio: ["ignore", "pipe", "inherit"]
  })

if (options.help) {
  console.log(`Puts the new client beside the Swift app, on the same made-up data.

  ./b compare [NAME ...] [--light | --dark]   draws the client without a window. Without names: all with published pictures
  ./b compare NAME --light --picture FILE     takes a picture of yours instead, such as one of a real window
  ./b compare NAME --places                   also says which words and controls stand somewhere else
  ./b compare [NAME ...] --macos-26           the look of macOS 26, with its own few pictures. Also with --inactive
  ./b compare --list                          the pictures of the Swift app that there are

For each it writes three files to build/compare: NAME-light.png with the Swift app at the left and the client at the
right, NAME-light-over.png with one over the other, and NAME-light-differences.png with all that isn't the same in red.
apps/client/reference.json says what to do in the client to get to each. apps/client/docs/REFERENCE.md has the rest.`)
  process.exit(0)
}

git("fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${branch}:${fetched}`)
const references = git("ls-tree", "-r", "--name-only", fetched)
  .toString()
  .split("\n")
  .filter((file) => file.endsWith(".png") && file.startsWith(folder))
  .map((file) => file.slice(folder.length, -".png".length))
  .filter((name) => !name.includes("/"))

if (options.list) {
  const names = new Set(references.map((file) => file.replace(/-(light|dark)$/, "")))
  for (const name of names) {
    const looks = ["light", "dark"].filter((look) => references.includes(`${name}-${look}`))
    const availability = looks.length === 2 ? "" : " (" + looks.join(", ") + " only)"
    console.log(name + availability + (steps[name] ? "" : "  [Swift only]"))
  }
  process.exit(0)
}

const looks = ["light", "dark"].filter((look) => options[look] || options.light === options.dark)
const hasPictures = (name) => looks.every((look) => references.includes(name + "-" + look))
const names = positionals.length > 0 ? positionals : Object.keys(steps).filter(hasPictures)
if (options.picture && (names.length !== 1 || looks.length !== 1)) {
  throw new Error("--picture is for one name and one look, such as chat-done --light")
}
for (const name of names) refuseUnknown(name)

const output = join(root, "build/compare")
await mkdir(output, { recursive: true })
for (const look of looks) await compareAll(look)

function refuseUnknown(name) {
  const isDrawn = options.picture || steps[name]
  if (isDrawn && hasPictures(name)) return
  throw new Error(
    `"${name}" needs a picture in ${branch} and its steps in apps/client/reference.json`
  )
}

async function compareAll(look) {
  for (const name of names) {
    const title = `${name}-${look}${suffix}`
    try {
      const swift = readPng(git("show", `${fetched}:${folder}${name}-${look}.png`))
      const file = options.picture ?? drawn(name, look, swift)
      const client = readPng(await readFile(file))
      await save(title, beside(swift, client))
      await save(`${title}-over`, combined(swift, client, mixed))
      await save(`${title}-differences`, combined(swift, client, marked))
      console.log(`${join("build/compare", title)}.png  ${differentShare(swift, client)} % differs`)
      if (options.places)
        for (const block of movedBlocks(swift, client)) console.log(describeMove(block))
    } catch (error) {
      console.error(`Could not compare ${title}: ${error.message}`)
      process.exitCode = 1
    }
  }
}

function drawn(name, look, { width, height }) {
  const client = `compare-${process.pid}`
  const file = join(output, `${name}-${look}${suffix}-client.png`)
  const pane = name.startsWith("simulator-") ? ["--simulator"] : []
  pane.push("--world", worlds[name] ?? "ordinary")
  if (name.startsWith("sharing-")) pane.push("--desktop", "--native")
  if (["settings-machines", "settings-machine-edit"].includes(name)) pane.push("--all-online")
  if (name === "sidebar-feed") pane.push("--feed")
  if (name.startsWith("feed")) pane.push("--open", "feed")
  if (["feed-empty", "feed-compose", "feed-mentions"].includes(name)) pane.push("--no-posts")
  drive(
    "start",
    "--name",
    client,
    "--samples",
    ...pane,
    `--${look}`,
    "--size",
    `${width}x${height}`
  )
  try {
    runSteps(
      steps[name],
      (...actions) => drive("do", "--name", client, ...actions),
      () => drive("tree", "--name", client)
    )
    drive("shot", file, "--name", client)
  } finally {
    drive("stop", client)
  }
  return file
}

function save(name, image) {
  return writeFile(join(output, `${name}.png`), writePng(image))
}

function beside(left, right) {
  const height = Math.max(left.height, right.height)
  const sheet = blank(left.width + gap + right.width, height, gapColor)
  paste(sheet, left, 0)
  paste(sheet, right, left.width + gap)
  return sheet
}

function combined(left, right, mix) {
  const width = Math.min(left.width, right.width)
  const height = Math.min(left.height, right.height)
  const sheet = blank(width, height, gapColor)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      sheet.pixels.set(mix(colorAt(left, x, y), colorAt(right, x, y)), (y * width + x) * 4)
    }
  }
  return sheet
}

function colorAt({ width, pixels }, x, y) {
  const at = (y * width + x) * 4
  return [pixels[at], pixels[at + 1], pixels[at + 2]]
}

function isDifferent(one, other) {
  return one.some((value, channel) => Math.abs(value - other[channel]) > visibleDifference)
}

function mixed(one, other) {
  return one.map((value, channel) => (value + other[channel]) >> 1)
}

function marked(one, other) {
  if (isDifferent(one, other)) return markedColor
  return one.map((value) => 255 - (255 - value) * fadedShare)
}

function differentShare(left, right) {
  const width = Math.min(left.width, right.width)
  const height = Math.min(left.height, right.height)
  let count = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isDifferent(colorAt(left, x, y), colorAt(right, x, y))) count++
    }
  }
  return ((count / (width * height)) * 100).toFixed(1)
}
