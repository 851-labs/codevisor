export const createdAt = "2026-10-23T00:00:00.000Z"
export const accountId = "account/a?b#c"
export const profileId = "profile/1?#"
export const limitsPath = "sandbox-accounts/account%2Fa%3Fb%23c/maximums"
const machineField = {
  key: "machineId",
  label: "Mac",
  type: "machine",
  required: true,
  capability: "tart"
}
export const image = "ghcr.io/cirruslabs/macos-tahoe-base:latest"
export const tart = {
  id: "tart",
  displayName: "Tart",
  sandboxNoun: "Tart VM",
  platform: "darwin",
  tested: true,
  accountFields: [machineField],
  profileFields: [
    {
      key: "image",
      label: "Image",
      type: "string",
      required: false,
      section: "advanced",
      default: image
    },
    {
      key: "cpu",
      label: "CPUs",
      type: "number",
      required: false,
      default: 2,
      min: 2,
      max: 64,
      steps: [2, 3, 4, 5, 6, 7, 8],
      fallbackMax: 4
    },
    {
      key: "memoryGiB",
      label: "Memory",
      type: "number",
      required: false,
      default: 4,
      unit: "GB",
      min: 4,
      max: 512,
      steps: [4, 6, 8, 12, 16, 24, 32],
      fallbackMax: 8
    }
  ]
}
export const pause = {
  key: "pauseAfter",
  label: "Pause when idle",
  type: "choice",
  section: "lifecycle",
  required: false,
  default: "30",
  choices: [
    { value: "30", label: "After 30 min" },
    { value: "never", label: "Never" }
  ]
}
export const secret = { key: "apiKey", label: "API key", type: "secret", required: true }

export function fixture(provider = tart, values = { cpu: 4, memoryGiB: 6, image }) {
  const info = { kind: "local", id: "mac-local", machineId: "device-local", name: "Mac Studio" }
  const local = provider.id === "tart"
  const account = {
    id: accountId,
    provider: provider.id,
    label: "Work",
    createdAt,
    values: local ? { machineId: info.id } : {},
    secretsSet: local ? [] : ["apiKey"]
  }
  const profile = {
    id: profileId,
    accountId,
    name: "Build",
    provider: provider.id,
    values,
    createdAt
  }
  const replies = {
    "sandbox-providers": {
      providers: [provider],
      capabilities: local ? ["tart"] : [],
      maximums: local ? { tart: { cpu: 6, memoryGiB: 20 } } : {}
    },
    "sandbox-accounts": { accounts: [account] },
    "sandbox-profiles": { profiles: [profile] },
    "sandbox-profiles/availability": { profiles: [{ profileId }] },
    machines: { machines: [{ id: info.id, name: info.name, online: true, isCurrent: true }] },
    sandboxes: [],
    [limitsPath]: { maximums: {} }
  }
  const writes = []
  const reads = []
  const events = []
  const api = {
    info,
    get: async (path) => {
      reads.push(path)
      events.push(path)
      if (!Object.hasOwn(replies, path)) throw new Error("private transport failure")
      return replies[path]
    },
    write: async (method, path, body, status = 200) => {
      writes.push({ method, path, body, status })
      events.push(method)
      if (method === "DELETE") {
        replies["sandbox-profiles"].profiles = []
        return undefined
      }
      const id = method === "POST" ? "new-profile" : profileId
      const saved = { id, createdAt, ...body }
      replies["sandbox-profiles"].profiles = [saved]
      return saved
    },
    refresh: () => events.push("refresh")
  }
  return { api, writes, reads, replies, events, account, profile }
}
