import type { Schema } from "effect"

import { DesktopStatus } from "./desktop.js"
import type { Endpoint } from "./openapi-endpoints.js"

export const desktopResponseSchemas: Partial<Record<Endpoint, Schema.Constraint>> = {
  "GET /v1/desktop": DesktopStatus,
  "POST /v1/desktop/packages": DesktopStatus,
  "POST /v1/desktop/replace-old": DesktopStatus,
  "POST /v1/desktop/start": DesktopStatus,
  "DELETE /v1/desktop": DesktopStatus,
  "POST /v1/desktop/screen": DesktopStatus,
  "POST /v1/desktop/screen/packages": DesktopStatus,
  "DELETE /v1/desktop/screen": DesktopStatus
}
