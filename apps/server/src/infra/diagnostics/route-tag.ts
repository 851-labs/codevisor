import type { IncomingMessage } from "node:http"

import { endpoints } from "@codevisor/api"

export const routeTag = (request: Pick<IncomingMessage, "method" | "url"> | undefined): string => {
  const pathname = URL.parse(request?.url ?? "/", "http://localhost")?.pathname ?? "/"
  return knownRoute(`${request?.method ?? "?"} ${pathname}`)
}

export const knownRoute = (route: string): string => {
  const [method = "", path = ""] = route.split(" ")
  const segments = path.split("/").filter(Boolean).slice(0, maxSegments)
  const known = segments.map((segment) => (routeWords.has(segment) ? segment : ":id"))
  return `${methods.has(method) ? method : "?"} /${known.join("/")}`
}

const maxSegments = 5
const methods = new Set(["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"])
const routeWords = new Set(
  endpoints
    .flatMap((endpoint) => endpoint.slice(endpoint.indexOf("/")).split("/"))
    .filter((segment) => segment !== "" && !segment.startsWith(":"))
)
