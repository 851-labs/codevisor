import type { ProvidedContext } from "vitest"

declare module "vitest" {
  export interface ProvidedContext {
    cloudTestDatabase: { adminUrl: string }
  }
}

export const cloudTestDatabase = "cloudTestDatabase" satisfies keyof ProvidedContext
