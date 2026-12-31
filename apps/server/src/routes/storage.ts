import { MoveStorageRequest } from "@codevisor/api"

import { readSchema, writeJson } from "../server-context.js"
import { isMethodRoute, type RouteContext } from "./route-context.js"

export const routeStorage = async (route: RouteContext): Promise<boolean> => {
  const { request, url } = route
  if (isMethodRoute(request, url, "GET", "/v1/storage")) return writeStorage(route)
  if (isMethodRoute(request, url, "PUT", "/v1/storage")) return moveStorage(route)
  if (isMethodRoute(request, url, "DELETE", "/v1/storage/move")) return cancelMove(route)
  return false
}

const writeStorage = async ({ routeState, response }: RouteContext): Promise<true> => {
  writeJson(response, 200, await routeState.storage.state())
  return true
}

const moveStorage = async (route: RouteContext): Promise<true> => {
  const { diskId } = await readSchema(route.request, MoveStorageRequest)
  await route.routeState.storage.move(diskId)
  return writeStorage(route)
}

const cancelMove = async (route: RouteContext): Promise<true> => {
  await route.routeState.storage.cancel()
  return writeStorage(route)
}
