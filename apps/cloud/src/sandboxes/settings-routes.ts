import {
  SANDBOX_CONSENT_NEEDED,
  SANDBOX_CONSENT_NEEDED_MESSAGE,
  SANDBOX_STATEMENT_VERSION,
  SandboxConsentRequest,
  SaveSandboxAccountRequest,
  SaveSandboxProfileRequest
} from "@codevisor/api"
import { Schema } from "effect"
import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { callerOf, isPerson, type Caller } from "./caller.js"
import { answerFailure, SandboxFailure } from "./errors.js"
import { managerContext } from "./manager-context.js"
import { sandboxServices, type SandboxServices } from "./services.js"

type SandboxContext = Context<{ Bindings: CloudEnv }>

export const sandboxSettingsRoutes = new Hono<{ Bindings: CloudEnv }>()

const limit = bodyLimit({ maxSize: 64_000 })

const settled = async (c: SandboxContext, work: () => Promise<Response>): Promise<Response> => {
  try {
    c.header("Cache-Control", "no-store")
    return await work()
  } catch (cause) {
    return answerFailure(c, cause)
  }
}

export const requireConsent = async (services: SandboxServices, userId: string): Promise<void> => {
  const consent = await services.store.consent(userId)
  if (consent?.statementVersion !== SANDBOX_STATEMENT_VERSION) {
    throw new SandboxFailure(409, SANDBOX_CONSENT_NEEDED_MESSAGE, SANDBOX_CONSENT_NEEDED)
  }
}

const opened = async (c: SandboxContext) => {
  const caller = await callerOf(c.env, c.req.raw.headers)
  const services = sandboxServices(c.env)
  const context = managerContext(c.env, services, caller.userId)
  return { caller, services, catalog: context.deps.catalog, context }
}

const body = async <S extends Schema.ConstraintDecoder<unknown>>(
  c: SandboxContext,
  schema: S
): Promise<S["Type"]> => {
  const raw: unknown = await c.req.json().catch(() => undefined)
  try {
    return Schema.decodeUnknownSync(schema)(raw)
  } catch {
    throw new SandboxFailure(400, "That request isn't in the expected shape")
  }
}

sandboxSettingsRoutes.get("/api/sandbox-consent", (c) =>
  settled(c, async () => {
    const { caller, services } = await opened(c)
    const consent = await services.store.consent(caller.userId)
    return c.json({
      agreed: consent?.statementVersion === SANDBOX_STATEMENT_VERSION,
      statementVersion: SANDBOX_STATEMENT_VERSION,
      ...(consent === undefined ? {} : { agreedVersion: consent.statementVersion })
    })
  })
)

sandboxSettingsRoutes.put("/api/sandbox-consent", limit, (c) =>
  settled(c, async () => {
    const { caller, services } = await opened(c)
    if (!isPerson(caller)) {
      throw new SandboxFailure(403, "Only you can agree, from one of your apps")
    }
    const request = await body(c, SandboxConsentRequest)
    if (request.statementVersion !== SANDBOX_STATEMENT_VERSION) {
      throw new SandboxFailure(409, "That statement has changed; read the new one first")
    }
    await services.store.agree(caller.userId, request.statementVersion)
    return c.json({ agreed: true, statementVersion: SANDBOX_STATEMENT_VERSION })
  })
)

sandboxSettingsRoutes.get("/api/sandbox-providers", (c) =>
  settled(c, async () => {
    const { services } = await opened(c)
    const providers = services.runtime.adapters.map((adapter) => adapter.definition)
    return c.json({ providers, capabilities: [], maximums: {} })
  })
)

sandboxSettingsRoutes.get("/api/sandbox-accounts", (c) =>
  settled(c, async () => c.json({ accounts: await (await opened(c)).catalog.accounts() }))
)

sandboxSettingsRoutes.post("/api/sandbox-accounts", limit, (c) =>
  settled(c, async () => {
    const { caller, services, catalog: cataloged } = await opened(c)
    await requireConsent(services, caller.userId)
    return c.json(await cataloged.createAccount(await body(c, SaveSandboxAccountRequest)), 201)
  })
)

sandboxSettingsRoutes.get("/api/sandbox-accounts/:id/maximums", (c) =>
  settled(c, async () => {
    const { catalog: cataloged } = await opened(c)
    return c.json({ maximums: await cataloged.accountMaximums(c.req.param("id")) })
  })
)

sandboxSettingsRoutes.put("/api/sandbox-accounts/:id", limit, (c) =>
  settled(c, async () => {
    const { caller, services, catalog: cataloged } = await opened(c)
    await requireConsent(services, caller.userId)
    const request = await body(c, SaveSandboxAccountRequest)
    return c.json(await cataloged.updateAccount(c.req.param("id"), request))
  })
)

sandboxSettingsRoutes.delete("/api/sandbox-accounts/:id", (c) =>
  settled(c, async () => {
    const { caller, services, catalog: cataloged } = await opened(c)
    const cascade = c.req.query("cascade") === "true"
    const { last } = await cataloged.removeAccount(c.req.param("id"), cascade)
    if (last) await services.store.forgetEverything(caller.userId)
    return c.body(null, 204)
  })
)

sandboxSettingsRoutes.get("/api/sandbox-profiles", (c) =>
  settled(c, async () => c.json({ profiles: await (await opened(c)).catalog.profiles() }))
)

sandboxSettingsRoutes.get("/api/sandbox-profiles/availability", (c) =>
  settled(c, async () => c.json({ profiles: await (await opened(c)).catalog.availability() }))
)

const requestedProfile = async (c: SandboxContext, caller: Caller) => {
  const request = await body(c, SaveSandboxProfileRequest)
  const platform = request.values.platform
  const mac = typeof platform === "string" && platform.trim() === "darwin"
  const leased = request.provider === "instabox" || request.provider === "daytona"
  if (mac && leased && !isPerson(caller)) {
    throw new SandboxFailure(403, "Set up Mac profiles in the Codevisor app's sandbox settings.")
  }
  return request
}

sandboxSettingsRoutes.post("/api/sandbox-profiles", limit, (c) =>
  settled(c, async () => {
    const { catalog: cataloged, caller } = await opened(c)
    return c.json(await cataloged.createProfile(await requestedProfile(c, caller)), 201)
  })
)

sandboxSettingsRoutes.put("/api/sandbox-profiles/:id", limit, (c) =>
  settled(c, async () => {
    const { catalog: cataloged, caller } = await opened(c)
    const request = await requestedProfile(c, caller)
    return c.json(await cataloged.updateProfile(c.req.param("id"), request))
  })
)

sandboxSettingsRoutes.delete("/api/sandbox-profiles/:id", (c) =>
  settled(c, async () => {
    await (await opened(c)).catalog.removeProfile(c.req.param("id"))
    return c.body(null, 204)
  })
)

export { body as sandboxBody, opened as openSandboxRequest, settled as settledSandboxRequest }
