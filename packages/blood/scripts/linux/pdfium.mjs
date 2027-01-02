import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFile, cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { sharedNativeLibrary } from "../../../devtools/src/native-library-store.ts"

const root = join(import.meta.dirname, "../../../..")
const lock = JSON.parse(await readFile(join(import.meta.dirname, "pdfium.lock.json"), "utf8"))
const source = lock[process.argv[2] ?? process.arch]
if (process.platform !== "linux" || source === undefined) throw new Error("This gets the PDF reader for Linux on Linux")

const store = await sharedNativeLibrary({ name: "pdfium", key: source.sha256.slice(0, 20), build: fetchReader })
await mkdir(join(root, "build"), { recursive: true })
const next = join(root, `build/pdfium-next-${process.pid}`)
await copyFile(join(store, "libpdfium.so"), next)
await rename(next, join(root, "build/libpdfium.so"))
await cp(join(store, "licenses"), join(root, "build/pdfium-licenses"), { recursive: true })

async function fetchReader(into) {
  console.error("Fetching the PDF reader once for every checkout on this computer")
  const archive = join(into, "pdfium.tgz")
  const options = ["--fail", "--silent", "--show-error", "--location", "--retry", "3"]
  execFileSync("curl", [...options, "--output", archive, source.place], { stdio: "inherit" })
  const bytes = await readFile(archive)
  const sum = createHash("sha256").update(bytes).digest("hex")
  if (sum !== source.sha256) throw new Error(`${source.place} isn't the pinned PDF reader`)
  execFileSync("tar", ["-xzf", archive, "-C", into, "lib/libpdfium.so", "licenses", "LICENSE"])
  await rename(join(into, "lib/libpdfium.so"), join(into, "libpdfium.so"))
  await rename(join(into, "LICENSE"), join(into, "licenses/pdfium-binaries.txt"))
  await rm(join(into, "lib"), { recursive: true })
  await rm(archive)
  await writeFile(join(into, "VERSION"), `${lock.version}\n`)
}
