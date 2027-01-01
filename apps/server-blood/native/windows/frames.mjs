import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export function windowsFrames(file) {
  const generator = join(dirname(file), "frames.exe")
  const source = fileURLToPath(new URL("frames.c", import.meta.url))
  execFileSync(process.env.BLOOD_CC || "clang", [
    "-fuse-ld=lld",
    source,
    "-o",
    generator,
    "-Xlinker",
    "dbghelp.lib"
  ])
  const text = execFileSync(generator, [file], {
    cwd: dirname(file),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  })
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    const match = /^(\d+ \d+) (server\.[a-zA-Z0-9_.]+)\$[0-9a-f]+$/.exec(line)
    if (!match) continue
    const name = match[2].replace(/_[0-9a-f]{12,}$/, "")
    rows.push(match[1] + " " + name)
  }
  if (!rows.length) throw new Error("No Blood server symbols in the Windows build")
  writeFileSync(file + ".frames", rows.join("\n"))
}
