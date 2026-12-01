import type { Context } from "hono"

import type { CloudEnv } from "./env.js"
import { accountRealtime } from "./realtime.js"

export const forwardToRealtime = async <E extends { Bindings: CloudEnv }>(
  c: Context<E>,
  userId: string,
  path: string,
  query = ""
): Promise<Response> => {
  const body = await forwardedBody(c)
  const answer = await accountRealtime(c.env, userId, c.req.raw).forward(path, {
    method: c.req.method,
    query,
    ...(body === undefined ? {} : { body })
  })
  return relayedResponse(answer)
}

const relayedResponse = async (answer: Response): Promise<Response> => {
  const headers = new Headers()
  for (const name of relayedHeaders) {
    const value = answer.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  return new Response(await answer.arrayBuffer(), { status: answer.status, headers })
}

const relayedHeaders = ["content-type", "cache-control"]

const bodylessMethods = new Set(["GET", "HEAD", "DELETE"])

const forwardedBody = async (c: Context): Promise<string | undefined> => {
  if (bodylessMethods.has(c.req.method)) return undefined
  return c.req.text()
}
