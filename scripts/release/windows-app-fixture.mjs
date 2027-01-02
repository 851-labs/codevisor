import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const PROGRAMS = ["bin/Codevisor.exe", "bin/codevisor-server.exe", "libexec/codevisor-update.exe"]
const HEADER = 128
const CERTIFICATES = HEADER + 24 + 112 + 32

export function windowsProgram({ start, size }) {
  const bytes = Buffer.alloc(1024)
  bytes.write("MZ", 0, "latin1")
  bytes.writeUInt32LE(HEADER, 60)
  bytes.write("PE", HEADER, "latin1")
  bytes.writeUInt32LE(start, CERTIFICATES)
  bytes.writeUInt32LE(size, CERTIFICATES + 4)
  return bytes
}

export function packWindowsApp(folder, { isSigned, programs = PROGRAMS }) {
  const signature = isSigned ? { start: 900, size: 100 } : { start: 0, size: 0 }
  for (const program of programs) {
    const file = join(folder, "payload", program)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, windowsProgram(signature))
  }
  const archive = join(folder, "Codevisor-Windows-x64.tar.gz")
  execFileSync("tar", ["-czf", archive, "-C", folder, "payload"])
  return archive
}
