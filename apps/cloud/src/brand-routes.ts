import {
  CODEVISOR_ICON_SIZES,
  codevisorIconPath,
  type CodevisorIconSize
} from "@codevisor/cloud-realtime"
import { Hono } from "hono"

import type { CloudEnv } from "./env.js"
import brandIcons from "./generated/brand-icons.json"

const FAVICON_SIZE: CodevisorIconSize = 64
const ICON_CACHE = "public, max-age=86400"

export const brandRoutes = new Hono<{ Bindings: CloudEnv }>()

const iconBytes = (size: CodevisorIconSize): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(brandIcons[size]), (char) => char.charCodeAt(0))

const icons = new Map(CODEVISOR_ICON_SIZES.map((size) => [size, iconBytes(size)]))

const iconResponse = (size: CodevisorIconSize): Response =>
  new Response(icons.get(size) ?? null, {
    headers: { "content-type": "image/png", "cache-control": ICON_CACHE }
  })

for (const size of CODEVISOR_ICON_SIZES) {
  brandRoutes.get(codevisorIconPath(size), () => iconResponse(size))
}

brandRoutes.get("/favicon.ico", () => iconResponse(FAVICON_SIZE))
