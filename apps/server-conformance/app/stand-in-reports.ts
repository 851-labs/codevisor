import { createServer } from "node:http"

import { expect, onTestFinished } from "vitest"

import { parsed, portOf } from "./reading.js"
import { setForTest } from "./stand-in-server.js"

export interface Report {
  readonly path: string
  readonly parts: ReadonlyArray<Record<string, unknown>>
}

export const openReports = async (): Promise<ReadonlyArray<Report>> => {
  const reports: Array<Report> = []
  const server = createServer((request, response) => {
    let text = ""
    request.on("data", (chunk) => (text += chunk))
    request.on("end", () => {
      const parts = text.split("\n").map((line) => parsed<Record<string, unknown>>(line))
      reports.push({ path: request.url ?? "", parts })
      response.writeHead(200).end("{}")
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => void server.close())
  const { port } = { port: portOf(server) }
  setForTest(
    "BLOOD_SERVER_REPORTING",
    JSON.stringify({
      faults: `http://key@127.0.0.1:${port}/42`,
      counts: `http://127.0.0.1:${port}`,
      countsToken: "stand-in",
      reportingChannel: "stable"
    })
  )
  return reports
}

export const enableCrashReports = async (url: string) => {
  const entries = [
    {
      key: "shareCrashReports",
      value: true,
      timestamp: { wallMs: 1, counter: 0, deviceId: "phone" }
    }
  ]
  const saved = await fetch(`${url}/v1/sync/settings`, {
    method: "PUT",
    body: JSON.stringify({ entries })
  })
  expect(saved.status).toBe(200)
}

export const trialEnvironment = (faults: string, logs: string) => ({
  CODEVISOR_SENTRY_DSN: faults,
  CODEVISOR_LOGS_DIR: logs,
  CODEVISOR_VERSION: "1.2.3-blood-trial",
  CODEVISOR_ENABLE_DIAGNOSTICS: "1"
})
