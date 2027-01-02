import { spawn, spawnSync } from "node:child_process"
import { realpath } from "node:fs/promises"
import { join } from "node:path"
import { createInterface } from "node:readline"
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
import { fakeAgentEnvironment, makeChat } from "./fake-agent.mjs"

const root = await realpath(fileURLToPath(new URL("../../..", import.meta.url)))
sanitizeAmbientEnvironment(process.env)
const fakeFolder = process.argv.includes("--beside") ? "fake-agent-beside" : "fake-agent"
const fakeAgent = process.argv.includes("--fake-agent")
  ? join(root, "tmp/.codevisor", fakeFolder)
  : undefined
const cloudPort = process.argv[process.argv.indexOf("--dev-cloud-port") + 1]
const computer = process.argv[process.argv.indexOf("--computer") + 1]
const environment = {
  ...process.env,
  ...(fakeAgent &&
    fakeAgentEnvironment(fakeAgent, process.argv.includes("--second-agent"))),
  ...(process.argv.includes("--dev-cloud-port") && {
    CODEVISOR_DEV_CLOUD_URL: `http://127.0.0.1:${cloudPort}`
  }),
  ...(process.argv.includes("--computer") && { CODEVISOR_DEV_COMPUTER: computer })
}
const { appServerName, dataDirectory, layout, port } = await resolveDevelopmentInstance(
  root,
  environment
)
if (process.argv.includes("--folder")) {
  console.log(dataDirectory)
  process.exit()
}

const heavy = join(root, "scripts/heavy.mjs")
const make = (...command) => {
  const made = spawnSync(process.execPath, [heavy, "--short", ...command], {
    cwd: root,
    stdio: "inherit"
  })
  if (made.status !== 0) process.exit(made.status ?? 1)
}
make("bun", "run", "--cwd", "apps/server", "build")
if (process.platform === "win32") make("node", "scripts/build-windows-helpers.mjs")

await ensureDevelopmentDirectories(layout)
const command = devServerCommand(root, localDevelopmentEnvironment(layout, environment))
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
  stdio: ["inherit", "pipe", "inherit"]
})
server.stdout.pipe(process.stdout)
if (fakeAgent) {
  createInterface({ input: server.stdout }).on("line", (line) => {
    const [, url] = line.match(/^Codevisor server listening at (\S+)/) ?? []
    if (!url) return
    makeChat(url, fakeAgent).catch((error) => {
      console.error(error)
      process.exitCode = 1
      server.kill()
    })
  })
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal))
server.on("exit", (code) => process.exit(code ?? process.exitCode ?? 0))
