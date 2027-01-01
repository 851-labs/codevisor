import { spawn, spawnSync } from "node:child_process"
import { realpath } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  resolveDevelopmentInstance,
  sanitizeAmbientEnvironment
} from "../../devtools/src/dev-instance.ts"
import {
  ensureDevelopmentDirectories,
  localDevelopmentEnvironment
} from "../../devtools/src/dev-layout.ts"
import { devServerCommand } from "../../devtools/src/dev-server-command.ts"

const root = await realpath(fileURLToPath(new URL("../../..", import.meta.url)))
sanitizeAmbientEnvironment(process.env)
const { appServerName, dataDirectory, layout, port } = await resolveDevelopmentInstance(
  root,
  process.env
)
if (process.argv.includes("--folder")) {
  console.log(dataDirectory)
  process.exit()
}

const heavy = join(root, "scripts/heavy.mjs")
const built = spawnSync(
  process.execPath,
  [heavy, "--short", "bun", "run", "--cwd", "apps/server", "build"],
  { cwd: root, stdio: "inherit" }
)
if (built.status !== 0) process.exit(built.status ?? 1)

await ensureDevelopmentDirectories(layout)
const command = devServerCommand(root, localDevelopmentEnvironment(layout, process.env))
const options = {
  "--host": "127.0.0.1",
  "--preferred-port": String(port),
  "--db": join(dataDirectory, "codevisor-server.sqlite"),
  "--auth": "token",
  "--kind": "local",
  "--name": appServerName
}
const server = spawn(command.program, [command.entry, "serve", ...Object.entries(options).flat()], {
  cwd: root,
  env: { ...command.environment, TRANSCRIPT_STRESS: "1" },
  stdio: "inherit"
})
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal))
server.on("exit", (code) => process.exit(code ?? 0))
