import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { dirname, join, relative } from "node:path"

const version = "2026.6"
const archive = `https://files.pythonhosted.org/packages/0a/66/9a06c2227fedfd4919f0eaaa8b94377d9730882a7e4f95823c9a331ab5e1/tzdata-${version}-py2.py3-none-any.whl`
const checksum = "0a10eec6e13ef16b627fabed9a5f2ba61a62b1c67f327305f4e7e412a70b4aec"

async function install(folder) {
  const response = await fetch(archive)
  if (!response.ok) throw new Error(`Downloading time zones failed (${response.status})`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (createHash("sha256").update(bytes).digest("hex") !== checksum)
    throw new Error(`Unexpected checksum for tzdata ${version}`)
  mkdirSync(dirname(folder), { recursive: true })
  const staging = mkdtempSync(folder + "-")
  try {
    const file = join(staging, "tzdata.zip")
    writeFileSync(file, bytes)
    execFileSync("tar", ["-xf", file, "-C", staging, "tzdata/zoneinfo"], { stdio: "inherit" })
    renameSync(join(staging, "tzdata/zoneinfo"), folder)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

export async function windowsZones(output) {
  const folder = join(output, "tzdata", version)
  if (!existsSync(folder)) await install(folder)
  const zones = []
  const paths = readdirSync(folder, { recursive: true, withFileTypes: true })
  for (const entry of paths) {
    if (!entry.isFile()) continue
    const file = join(entry.parentPath, entry.name)
    const data = readFileSync(file)
    if (data.toString("ascii", 0, 4) !== "TZif") continue
    zones.push({ name: relative(folder, file).replaceAll("\\", "/"), data })
  }
  const sorted = zones.toSorted((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)))
  return sorted
    .map(
      ({ name, data }) =>
        `{${JSON.stringify(name)}, ${data.length}, (const unsigned char[]){${data.join(",")}}},`
    )
    .join("\n")
}
