import { isRealtimePath, realtimeWorker, type RealtimeBindings } from "../../src/index.js"

export { AuthRateLimiter, RealtimeDirectory, UserHub } from "../../src/index.js"

export default {
  fetch: (
    request: Request,
    env: RealtimeBindings,
    ctx: ExecutionContext
  ): Response | Promise<Response> => {
    const path = new URL(request.url).pathname
    if (path === "/health") return Response.json({ ok: true })
    if (isRealtimePath(path) && !path.startsWith("/internal/")) {
      return realtimeWorker.fetch(request, env, ctx)
    }
    return new Response("404 Not Found", { status: 404 })
  },
  scheduled: async (): Promise<void> => undefined
}
