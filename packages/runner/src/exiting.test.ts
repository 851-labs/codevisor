import { spawn } from "node:child_process"
import { once } from "node:events"

import { expect, it } from "vitest"

const shellsThatEndJustBeforeTheExit = `
import { createRequire } from "node:module"
import { exitWithoutWaitingForTerminalThreads } from ${JSON.stringify(new URL("./exiting.ts", import.meta.url).href)}
const pty = createRequire(${JSON.stringify(import.meta.resolve("@codevisor/terminal"))})("node-pty")
const terminals = Array.from({ length: 4 }, () => pty.spawn("powershell.exe", ["-NoProfile"], {}))
for (const terminal of terminals) terminal.onData(() => {})
setTimeout(() => {
  for (const terminal of terminals) {
    terminal.kill()
    process.kill(terminal.pid)
  }
  setTimeout(() => exitWithoutWaitingForTerminalThreads(0), 40)
}, 3000)
`

it.runIf(process.platform === "win32")(
  "ends beside terminals of Windows whose last output nobody has read",
  async () => {
    const runners = Array.from({ length: 3 }, () =>
      spawn(process.execPath, ["--input-type=module", "--eval", shellsThatEndJustBeforeTheExit], {
        stdio: "ignore",
        timeout: 15_000,
        killSignal: "SIGTERM"
      })
    )
    const endings = await Promise.all(runners.map((runner) => once(runner, "exit")))
    expect(endings).toEqual(runners.map(() => [1, null]))
  },
  30_000
)
