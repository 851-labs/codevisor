import { Buffer } from "node:buffer"

import { SANDBOX_SERVER_PORT, serverUserLines, shellQuote } from "./bootstrap.js"
import type { ExecRequest } from "./provider.js"
import type { SandboxBatchRequest } from "./remote.js"

export const linuxBatch = (
  requests: ReadonlyArray<SandboxBatchRequest>,
  port: number = SANDBOX_SERVER_PORT
): ExecRequest => ({
  stdin: JSON.stringify(
    requests.map(({ bytes, ...request }) => {
      if (!request.path.startsWith("/")) throw new Error("Invalid Linux sandbox path")
      return {
        ...request,
        bytes: bytes === undefined ? undefined : Buffer.from(bytes).toString("base64")
      }
    })
  ),
  script: [
    "set -eu",
    ...serverUserLines,
    'binary=$(readlink -f "$home/.local/bin/codevisor")',
    `as_server "$(dirname "$binary")/node" --input-type=module -e ${shellQuote(sendRequests(port))}`
  ].join("\n")
})

const sendRequests = (port: number) => `
const failedSteps = []
let reply = ""
let input = ""
process.stdin.setEncoding("utf8")
for await (const chunk of process.stdin) input += chunk
for (const { method, path, body, bytes, optional } of JSON.parse(input)) {
  reply = ""
  try {
    const response = await fetch("http://127.0.0.1:${port}" + path, {
      method,
      headers: { "content-type": bytes === undefined ? "application/json" : "application/gzip" },
      body: bytes === undefined ? JSON.stringify(body ?? {}) : Buffer.from(bytes, "base64"),
      redirect: "error"
    })
    if (!response.ok) throw new Error("HTTP " + response.status)
    reply = await response.text()
  } catch (error) {
    const message = method + " " + path + " failed on the sandbox: " + error.message
    if (!optional) {
      console.error(message)
      process.exit(1)
    }
    failedSteps.push(message)
  }
}
process.stdout.write(JSON.stringify({ failedSteps, reply }))
`
