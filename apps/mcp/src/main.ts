import { createServer } from "node:http"

import { makeCodeExecutor } from "@codevisor/automation/code-execution"
import { nodeSocketFactory } from "@codevisor/cloud-client/node-socket"
import { makeExecutionJobs, systemExecutionTimers } from "@codevisor/mcp/gateway-core"

import { cloudKeys, makeAccessVerifier } from "./access.js"
import { flyAffinity } from "./affinity.js"
import { hostedMcpConfig } from "./config.js"
import { makeGrants } from "./grants.js"
import { makeHostedMcp } from "./hosted-mcp.js"
import { hostedSkillEntries } from "./skills.js"

const SWEEP_INTERVAL_MS = 60_000

const config = hostedMcpConfig(process.env)
const jobs = makeExecutionJobs({ dataDir: config.dataDir, timers: systemExecutionTimers })
const grants = makeGrants({
  cloudUrl: config.cloudUrl,
  realtimeUrl: config.realtimeUrl,
  socketFactory: nodeSocketFactory,
  jobs
})
const handler = makeHostedMcp({
  publicBaseUrl: config.publicBaseUrl,
  access: makeAccessVerifier({
    publicBaseUrl: config.publicBaseUrl,
    keys: cloudKeys(config.cloudUrl)
  }),
  grants,
  jobs,
  codeExecutor: makeCodeExecutor(),
  skills: await hostedSkillEntries(config.skillsDir),
  ...(config.fly === undefined ? {} : { affinity: flyAffinity(config.fly) })
})

const server = createServer((request, response) => void handler(request, response))
server.listen(config.port, config.host, () => {
  console.log(`hosted MCP listening on ${config.host}:${config.port}`)
})
const sweep = setInterval(grants.sweep, SWEEP_INTERVAL_MS)
sweep.unref()

const shutdown = (): void => {
  clearInterval(sweep)
  grants.close()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 10_000).unref()
}
process.once("SIGTERM", shutdown)
process.once("SIGINT", shutdown)
