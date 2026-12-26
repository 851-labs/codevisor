import { spawn } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"

export async function runReader(program, cwd, input, open) {
  const child = spawn(program, ["--reader"], { cwd, stdio: ["pipe", "pipe", "inherit"] })
  const done = once(child, "close")
  const ids = createInterface({ input: child.stdout, crlfDelay: Infinity })
  child.stdin.on("error", (error) => {
    if (error.code !== "EPIPE") console.error("Unable to deliver worktree data")
  })
  child.stdin.write(input + "\n")
  async function read() {
    for await (const route of ids) {
      if (!/^(?:file:)?[a-z0-9_-]{1,128}$/i.test(route)) {
        child.stdin.end()
        break
      }
      const reply = await open(route).catch(() => ({ route, ok: false, lines: [] }))
      if (child.stdin.destroyed) break
      child.stdin.write(JSON.stringify(reply) + "\n")
    }
  }
  const [[code]] = await Promise.all([done, read()])
  process.exitCode = code ?? 1
}
