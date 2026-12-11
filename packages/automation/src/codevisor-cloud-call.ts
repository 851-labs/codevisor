import { externalClientSessionKey } from "@codevisor/api"

import { CodeExecutionToolError } from "./code-executor.js"
import { bearerHeaders, requestBody, requestInit, requestUrl } from "./codevisor-api-request.js"
import { responseError } from "./codevisor-api-response.js"
import { CODEVISOR_API_TOOLS, type CodevisorApiToolSpec } from "./codevisor-api-tools.js"
import { shapedToolResult } from "./codevisor-tool-shapes.js"
import { isRecord, recordOrEmpty } from "./unknown-values.js"

export interface CodevisorCloudTarget {
  readonly cloudUrl: string
  readonly token: string
  readonly clientId: string
  readonly signal?: AbortSignal | undefined
  readonly deadline?: number | undefined
}

const MACHINE_API = "/v1/"
const CLOUD_API = "/api/"

export const codevisorToolRunsOnCloud = (tool: string): boolean => cloudSpec(tool) !== undefined

const cloudSpec = (tool: string): CodevisorApiToolSpec | undefined => {
  const spec = CODEVISOR_API_TOOLS.find((candidate) => candidate.name === tool)
  if (spec === undefined || !spec.path.startsWith(MACHINE_API)) return undefined
  if (!tool.startsWith("sandboxes.") && tool !== "agents.start") return undefined
  return { ...spec, path: `${CLOUD_API}${spec.path.slice(MACHINE_API.length)}` }
}

export const callCodevisorToolOnCloud = async (
  tool: string,
  args: unknown,
  target: CodevisorCloudTarget
): Promise<unknown> => {
  const spec = cloudSpec(tool)
  if (spec === undefined) throw new CodeExecutionToolError(`${tool} doesn't run on Codevisor Cloud`)
  const payload = recordOrEmpty(args)
  if (spec.confirm === true && payload["confirm"] !== true) {
    throw new CodeExecutionToolError(
      `${tool} requires confirm: true — show the user what this call will do and get their explicit approval first`
    )
  }
  const context = {
    sessionId: externalClientSessionKey(target.clientId),
    signal: target.signal,
    deadline: target.deadline
  }
  const url = requestUrl(() => target.cloudUrl, spec, context, payload)
  const request = requestBody(spec, context, payload, url)
  const headers = bearerHeaders(target.token, context)
  const response = await fetch(url, requestInit(spec, context, headers, request))
  if (!response.ok) throw await responseError(spec, response)
  const text = await response.text()
  if (text.length === 0) return { ok: true, status: response.status }
  const shaped = shapedToolResult(spec, JSON.parse(text))
  if (request.clampedToMs === undefined || !isRecord(shaped)) return shaped
  return { ...shaped, clampedToMs: request.clampedToMs }
}
