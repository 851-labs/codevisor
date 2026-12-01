import type { Context } from "hono"

import type { RealtimeBindings } from "./env.js"

export const forwardUnmatchedToCloud = async (
  c: Context<{ Bindings: RealtimeBindings }>
): Promise<Response> => {
  const origin = c.env.FORWARD_UNMATCHED_TO ?? ""
  if (origin === "") return c.text("404 Not Found", 404)

  const url = new URL(c.req.url)
  const forwarded = new Request(`${origin}${url.pathname}${url.search}`, c.req.raw)
  const response = await fetch(forwarded, { redirect: "manual" })
  return new Response(response.body, response)
}
