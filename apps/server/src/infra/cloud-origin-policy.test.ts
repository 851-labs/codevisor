import { expect, it } from "vitest"

import {
  cloudOriginAllowed,
  CloudOriginRefused,
  requireAllowedCloudOrigin
} from "./cloud-origin-policy.js"

const production = "https://cloud.codevisor.dev"
const developmentServer = {
  CODEVISOR_DEV_INSTANCE_ID: "sardine-1234567890",
  CODEVISOR_DEV_CLOUD_URL: "http://localhost:41843"
}

it("lets a production server join any cloud", () => {
  expect(cloudOriginAllowed(production, {})).toBe(true)
  expect(cloudOriginAllowed("https://self-hosted.example", {})).toBe(true)
})

it("lets a development server join only its own dev cloud", () => {
  expect(cloudOriginAllowed("http://localhost:41843/", developmentServer)).toBe(true)
  expect(cloudOriginAllowed(production, developmentServer)).toBe(false)
  expect(cloudOriginAllowed("http://localhost:41844", developmentServer)).toBe(false)
  expect(cloudOriginAllowed("not a url", developmentServer)).toBe(false)
})

it("lets a development server with no dev cloud join nothing", () => {
  const withoutCloud = { CODEVISOR_DEV_INSTANCE_ID: "sardine-1234567890" }

  expect(cloudOriginAllowed(production, withoutCloud)).toBe(false)
  expect(() => requireAllowedCloudOrigin(production, withoutCloud)).toThrow(CloudOriginRefused)
})

it("lets a development server pointed at production on purpose join production", () => {
  const pointedAtProduction = {
    ...developmentServer,
    CODEVISOR_DEV_CLOUD_URL: production
  }

  expect(cloudOriginAllowed(`${production}/`, pointedAtProduction)).toBe(true)
})
