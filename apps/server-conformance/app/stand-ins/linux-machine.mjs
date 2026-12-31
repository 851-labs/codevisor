import { execFileSync } from "node:child_process"
import { appendFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { join } from "node:path"

export const root = process.env.CODEVISOR_DESKTOP_ROOT
export const words = process.argv.slice(2)
export const after = (word) => words[words.indexOf(word) + 1]
const PRIVATE_MASK = 0o077

export const note = (name, value) =>
  appendFileSync(join(root, `${name}.log`), `${JSON.stringify(value)}\n`)

export const appear = (pid, commandLine) => {
  const folder = join(root, "proc", String(pid))
  mkdirSync(join(folder, "fd"), { recursive: true })
  writeFileSync(join(folder, "cmdline"), `${commandLine.join("\0")}\0`)
}

export const appearWithParent = (program) => {
  appear(process.pid, [program, ...words])
  const parent = execFileSync("/bin/ps", ["-o", "args=", "-p", String(process.ppid)], {
    encoding: "utf8"
  })
  appear(process.ppid, parent.trim().split(" "))
}

export const share = (socket, isListeningOnTcp) => {
  const inode = process.pid
  symlinkSync(`socket:[${inode}]`, join(root, "proc", String(process.pid), "fd", "3"))
  appendFileSync(
    join(root, "proc/net/unix"),
    `0000: 00000002 00000000 00010000 0001 01 ${inode} ${socket}\n`
  )
  if (isListeningOnTcp)
    appendFileSync(
      join(root, "proc/net/tcp"),
      `0: 0100007F:170C 00000000:0000 0A 0:0 00:0 0 501 0 ${inode} 1\n`
    )
  process.umask(PRIVATE_MASK)
  createServer((connection) => connection.write("RFB 003.008\n")).listen(socket)
}

export const untilTold = (leave = () => undefined) => {
  const waiting = setInterval(() => undefined, 1000)
  process.on("SIGTERM", () => {
    clearInterval(waiting)
    leave()
    rmSync(join(root, "proc", String(process.pid)), { force: true, recursive: true })
    process.exit(0)
  })
}
