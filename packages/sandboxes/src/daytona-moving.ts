import { noV2Access } from "./daytona-access.js"
import type { DaytonaV0 } from "./daytona-v0.js"
import type { SandboxMoving } from "./moving.js"
import { SandboxProviderError } from "./provider.js"

const notArchived = "not_archived"
const pageSize = 200
const lastChance =
  "Daytona shuts down v0 from January 7, 2027. Until then, you can wake this sandbox and push your work."

interface ImportableSandbox {
  readonly importable: boolean
  readonly reason: string | undefined
}

export const daytonaMoving = (
  apiKey: string,
  v0: Pick<DaytonaV0, "info" | "archive">
): SandboxMoving => {
  const migration = migrationApi(apiKey)
  return {
    isNeeded: ({ providerMachineId, platform }) =>
      platform !== "win32" && providerMachineId !== undefined && isLinuxOnV0(providerMachineId),
    check: async (id) => {
      const found = await migration.find(id)
      if (found === undefined) throw refusal("Daytona doesn’t offer this sandbox for v2.")
      if (found.importable || found.reason === notArchived) return
      throw notImportable(found)
    },
    archive: async (id) => {
      const state = (await v0.info(id))?.state
      if (state === undefined) throw new Error("Daytona v0 no longer has this sandbox")
      if (state === "stopped") await v0.archive(id)
      if (state !== "archived") return false

      const found = await migration.find(id)
      if (found?.importable) return true
      if (found === undefined || found.reason === notArchived) return false
      throw notImportable(found)
    },
    copy: (id, { anew }) => migration.copy(id, anew)
  }
}

const isLinuxOnV0 = (id: string): boolean => !id.startsWith("sbx_") && !id.startsWith("macos:")

const migrationApi = (apiKey: string) => {
  const request = async (path: string, init: RequestInit = {}): Promise<unknown> => {
    const url = process.env.DAYTONA_V2_API_URL ?? "https://api.daytona.com"
    const response = await fetch(`${url}/migration/v0/sandboxes${path}`, {
      ...init,
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }
    })
    const body: unknown = await response.json().catch(() => undefined)
    if (!response.ok) throw failureFor(response.status, body)
    return body
  }
  const find = async (id: string, cursor?: string): Promise<ImportableSandbox | undefined> => {
    const next = cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`
    const page = await request(`?limit=${pageSize}${next}`)
    const found = sandboxesIn(page).find((sandbox) => fieldOf(sandbox, "v0_id") === id)
    if (found !== undefined) return importable(found)

    const following = textOf(page, "next_cursor")
    if (following === undefined) return undefined
    return find(id, following)
  }
  return {
    find: (id: string) => find(id),
    copy: async (id: string, force: boolean): Promise<string> => {
      const created = await request(`/${encodeURIComponent(id)}/import`, {
        method: "POST",
        body: JSON.stringify({ force })
      })
      const copy = textOf(created, "sandbox_id")
      if (copy === undefined) throw new Error("Daytona didn’t name the copied sandbox")
      return copy
    }
  }
}

const importable = (sandbox: unknown): ImportableSandbox => ({
  importable: fieldOf(sandbox, "importable") === true,
  reason: textOf(sandbox, "reason")
})

const accessRefusals: ReadonlySet<number> = new Set([401, 403])
const paymentRequired = 402

const failureFor = (status: number, body: unknown): Error => {
  const message = textOf(body, "message") ?? `Daytona answered with ${status}`
  if (textOf(body, "code") === "V0_MIGRATION_DEFAULT_PROJECT_ONLY") return refusal(needsDefault)
  if (accessRefusals.has(status)) return refusal(noV2Access)
  if (status === paymentRequired) return refusal(`Daytona refused to move this sandbox: ${message}`)
  return new Error(message)
}

const needsDefault =
  "Only an API key for your organization’s default Daytona project can move this sandbox to v2. Create one with write access to Sandboxes and Images, then replace the key in your Daytona provider."

const notImportable = ({ reason }: ImportableSandbox) =>
  refusal(`Daytona can’t move this sandbox to v2 (${reason ?? "no reason given"}).`)

const refusal = (reason: string) => new SandboxProviderError("daytona", `${reason} ${lastChance}`)

const sandboxesIn = (page: unknown): ReadonlyArray<unknown> => {
  const sandboxes = fieldOf(page, "sandboxes")
  return Array.isArray(sandboxes) ? sandboxes : []
}

const textOf = (value: unknown, key: string): string | undefined => {
  const text = fieldOf(value, key)
  return typeof text === "string" && text !== "" ? text : undefined
}

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
