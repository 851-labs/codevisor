import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const sources = ["Connect.m", "Handshake.m", "Host.m", "Trust.m", "Worker.m"].map(
  (name) => "mac/" + name
)
const hostFunctions = [
  "connect_choice",
  "check_reader",
  "start_reader",
  "read_launch",
  "stop_reader"
].map((name) => "codevisor_" + name)

function once(text, before, after) {
  if (text.split(before).length !== 2) throw new Error("Unexpected Blood package manifest")
  return text.replace(before, after)
}

function insert(text, key, values) {
  const start = key + ": ["
  return once(text, start, start + values.map((item) => JSON.stringify(item)).join(", ") + ", ")
}

export function appManifest(source) {
  const boundary = "macos: Link {"
  const end = "linux: Link {"
  let text = once(source, 'entry: "codevisor.main"', 'entry: "codevisor.installed.main"')
  text = insert(text, "symbols", hostFunctions)
  const [before, rest, extra] = text.split(boundary)
  if (!rest || extra !== undefined || text.split(end).length !== 2 || !rest.includes(end))
    throw new Error("Unexpected platform links in the Blood manifest")
  const [mac, other] = rest.split(end)
  let link = insert(mac, "c_sources", sources)
  link = insert(link, "c_flags", ["-DCODEVISOR_INSTALLED=1"])
  link = insert(link, "frameworks", ["Security"])
  return before + boundary + link + end + other
}

export function appSources(root, output) {
  const manifest = appManifest(readFileSync(join(root, "package.blood"), "utf8"))
  mkdirSync(output, { mode: 0o700 })
  mkdirSync(join(output, "mac"))
  const files = readdirSync(root, { withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => item.name)
    .filter(
      (file) =>
        /\.(blood|m|h)$/.test(file) && file !== "package.blood" && !file.endsWith("_tests.blood")
    )
  for (const name of [
    ...files,
    ...sources,
    "win_titlebar.c",
    "mac/installed.blood",
    "package.lock"
  ])
    copyFileSync(join(root, name), join(output, name))
  writeFileSync(join(output, "package.blood"), manifest)
}
