import type { IncomingMessage } from "node:http"

export const routeTag = (request: Pick<IncomingMessage, "method" | "url"> | undefined): string => {
  const pathname = URL.parse(request?.url ?? "/", "http://localhost")?.pathname ?? "/"
  const segments = pathname.split("/").filter(Boolean).slice(0, maxSegments).map(routeSegment)
  return `${request?.method ?? "?"} /${segments.join("/")}`
}

const maxSegments = 5

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i

const routeSegment = (segment: string): string => {
  if (uuid.test(segment)) return ":id"
  return /^[a-z][a-z\d-]*$/.test(segment) ? segment : ":id"
}
