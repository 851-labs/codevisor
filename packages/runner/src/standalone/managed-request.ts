import { HttpFailure } from "@codevisor/machine-routes"
import { z } from "zod"

import type { ManagedMachine } from "./standalone-runner.js"

const failure = z.object({
  error: z.string().optional(),
  code: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional()
})

export const managedRequest =
  (api: string, key: string): ManagedMachine["request"] =>
  async (method, path, body, signal) => {
    const url = new URL(path, api)
    if (url.origin !== new URL(api).origin || !url.pathname.startsWith("/api/"))
      throw new HttpFailure(400, "Invalid Cloud request")
    const timeout = AbortSignal.timeout(65_000)
    const response = await fetch(url, {
      method,
      headers: { "x-api-key": key, "content-type": "application/json" },
      redirect: "error",
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      ...(body !== undefined && { body: JSON.stringify(body) })
    })
    if (response.status === 204) return undefined
    const result: unknown = await response.json().catch(() => undefined)
    if (response.ok) return result
    const { data } = failure.safeParse(result)
    throw new HttpFailure(
      response.status,
      data?.error ?? "Cloud request failed",
      data?.code,
      data?.details
    )
  }
