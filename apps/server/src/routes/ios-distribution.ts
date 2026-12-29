import { HttpFailure, writeJson } from "../server-context.js"
import { methodRouteId, type RouteContext } from "./route-context.js"

export const routeIOSDistribution = async (route: RouteContext): Promise<boolean> => {
  const id = methodRouteId(route, "GET", "/v1/ios/builds/:id")
  if (id === undefined) return false
  const ios = route.services.ios
  if (!ios) throw new HttpFailure(404, "iOS Distribution is unavailable.")
  route.response.setHeader("Cache-Control", "private, no-store")
  const sessionId = route.url.searchParams.get("sessionId") ?? ""
  writeJson(route.response, 200, await ios.installation(sessionId, id))
  return true
}
