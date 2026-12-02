class Stub {
  fetch(): Response {
    return new Response("404 Not Found", { status: 404 })
  }
}

export class UserHub extends Stub {}
export class AuthRateLimiter extends Stub {}
export class RealtimeDirectory extends Stub {}

export default {
  fetch: (request: Request): Response => {
    if (new URL(request.url).pathname === "/health") return Response.json({ ok: true })
    return new Response("404 Not Found", { status: 404 })
  },
  scheduled: async (): Promise<void> => undefined
}
