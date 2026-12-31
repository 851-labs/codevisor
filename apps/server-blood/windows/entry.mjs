import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const entry = fileURLToPath(import.meta.url)
const root = resolve(dirname(entry), "../../..")
const args = process.argv.slice(2)
const cli = basename(entry) === "cli.js"
const program = join(root, "bin", "codevisor-server.exe")
const child = spawn(program, cli ? ["cli", ...args] : args, {
  stdio: "inherit",
  windowsHide: true,
  env: { ...process.env, CODEVISOR_NODE: process.execPath }
})
const exit = once(child, "exit")
if (!cli && args[0] === "serve" && child.pid !== undefined) {
  const at = args.indexOf("--db")
  const data =
    at >= 0 && args[at + 1] ? dirname(resolve(args[at + 1])) : process.env.CODEVISOR_DATA_DIR
  if (data) {
    const pid = join(data, "server.pid")
    if (existsSync(pid) && Number(readFileSync(pid, "utf8").trim()) === process.pid) {
      const next = pid + "." + process.pid
      writeFileSync(next, String(child.pid) + "\n")
      renameSync(next, pid)
    }
  }
}
const [code] = await exit
process.exitCode = code ?? 1
