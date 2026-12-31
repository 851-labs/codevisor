import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { dirname, join } from "node:path"

const VERSION = "0.19.0"
const SHA256 = "755a7a2f1c432402e31d7b7e903be09ce30d73a3be6ed4c9f219e1c0621946c7"
const ARCHIVE = `https://github.com/quickjs-ng/quickjs/releases/download/v${VERSION}/quickjs-amalgam.zip`

export async function quickjsSources(output) {
  const kept = join(output, "quickjs", VERSION)
  if (!existsSync(kept)) await fetchInto(kept)
  return kept
}

async function fetchInto(kept) {
  mkdirSync(dirname(kept), { recursive: true })
  const work = mkdtempSync(`${kept}-`)
  try {
    const archive = join(work, "quickjs.zip")
    writeFileSync(archive, await checkedArchive())
    if (process.platform === "win32") {
      mkdirSync(join(work, "source"))
      execFileSync("tar.exe", ["-xf", archive, "-C", join(work, "source")], { stdio: "inherit" })
    } else execFileSync("unzip", ["-q", archive, "-d", join(work, "source")], { stdio: "inherit" })
    keepLicense(join(work, "source"))
    renameSync(join(work, "source"), kept)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function keepLicense(folder) {
  const [notice] = /\/\*[^]*?\*\//.exec(readFileSync(join(folder, "quickjs.h"), "utf8"))
  writeFileSync(join(folder, "LICENSE"), `${notice}\n`)
}

async function checkedArchive() {
  const answer = await fetch(ARCHIVE)
  if (!answer.ok) throw new Error(`Downloading QuickJS failed (${answer.status})`)
  const bytes = Buffer.from(await answer.arrayBuffer())
  const found = createHash("sha256").update(bytes).digest("hex")
  if (found !== SHA256) throw new Error(`QuickJS ${VERSION} has an unexpected checksum: ${found}`)
  return bytes
}
