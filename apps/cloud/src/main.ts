import { nodeServerConfig } from "./node/config.js"
import { startCloudServer } from "./server.js"

const running = await startCloudServer(nodeServerConfig(process.env))
console.log(`Codevisor cloud is listening on ${running.url}`)

const shutdown = (signal: string): void => {
  console.log(`${signal}: draining Codevisor cloud`)
  void running.stop().then(() => process.exit(0))
}

process.once("SIGTERM", () => shutdown("SIGTERM"))
process.once("SIGINT", () => shutdown("SIGINT"))
