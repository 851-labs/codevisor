import { hubLocationHint, isHubLocationHint, LOCATION_HINT_HEADER } from "@codevisor/cloud-realtime"

import type { RealtimeBindings } from "./env.js"
import type { UserHub } from "./user-hub.js"

export const userHub = (
  env: Pick<RealtimeBindings, "USER_HUB">,
  userId: string,
  request?: Request
): DurableObjectStub<UserHub> => {
  const locationHint = requestLocationHint(request)
  return env.USER_HUB.getByName(userId, locationHint === undefined ? undefined : { locationHint })
}

const requestLocationHint = (request: Request | undefined) => {
  const forwarded = request?.headers.get(LOCATION_HINT_HEADER)
  if (isHubLocationHint(forwarded)) return forwarded

  const cf = request?.cf
  if (cf === undefined) return undefined

  return hubLocationHint({
    continent: text(cf.continent),
    latitude: text(cf.latitude),
    longitude: text(cf.longitude)
  })
}

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)
