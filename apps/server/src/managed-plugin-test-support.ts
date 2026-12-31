import type { SyncEntryRecord } from "@codevisor/sync"

export const credential = { id: "credential-0123456789", cloud: true } as const

export const account = {
  id: "account-1",
  plugin: "dev.codevisor/linear",
  method: "oauth2",
  identity: "team@example.com",
  values: {},
  secretsSet: [],
  status: "ok",
  createdAt: "2026-10-27T09:00:00.000Z",
  credential
} as const

export const entry = (key: string, value: unknown): SyncEntryRecord => ({
  key,
  value,
  timestamp: { wallMs: 1, counter: 0, deviceId: "cloud" }
})

export const linear = {
  name: "Linear",
  enabled: true,
  catalogId: account.plugin,
  transport: "stdio",
  command: "codevisor-plugin",
  args: [account.plugin],
  authType: "none"
}

export const snapshot = (
  servers: ReadonlyArray<SyncEntryRecord>,
  accounts: ReadonlyArray<SyncEntryRecord> = []
): {
  readonly namespaces: ReadonlyArray<{
    readonly namespace: string
    readonly entries: ReadonlyArray<SyncEntryRecord>
  }>
} => ({
  namespaces: [
    { namespace: "mcps", entries: servers },
    { namespace: "plugin-accounts", entries: accounts }
  ]
})

export const withFlags = (
  { namespaces }: ReturnType<typeof snapshot>,
  flags: Readonly<Record<string, boolean>>
): ReturnType<typeof snapshot> => ({
  namespaces: [
    ...namespaces,
    {
      namespace: "feature-flags",
      entries: Object.entries(flags).map(([key, value]) => entry(key, value))
    }
  ]
})

export const linked = snapshot([entry(linear.name, linear)], [entry(account.id, account)])
