import { createServer } from "node:http"

import { onTestFinished } from "vitest"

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
      countsToken: "stand-in"
    })
  )
  return reports
}
