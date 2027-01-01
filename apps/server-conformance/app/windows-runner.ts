import { randomUUID } from "node:crypto"

export const runnerPipe = () => String.raw`\\.\pipe\codevisor-test-${randomUUID()}`

export const windowsRunner = (socket: string) => ({
  command: [
    process.execPath,
    "-e",
    "const channel = require('node:net').createConnection(process.argv[1]); process.stdin.pipe(channel).pipe(process.stdout); channel.on('close', () => process.stdin.destroy())",
    socket
  ],
  environment: ["SystemRoot=" + process.env["SystemRoot"]]
})

export const windowsBoot = (given?: string) => ({ bootId: given || randomUUID() })

export const stopWindowsServer = async (port: number, bootId: string) => {
  const url = "http://127.0.0.1:" + port
  const options = { headers: { connection: "close" }, signal: AbortSignal.timeout(3500) }
  const health: unknown = await fetch(url + "/v1/health", options)
    .then((response) => response.json())
    .catch(() => undefined)
  if (health && typeof health === "object" && "bootId" in health && health.bootId === bootId) {
    await fetch(url + "/v1/shutdown", { ...options, method: "POST" }).catch(() => undefined)
  }
}
