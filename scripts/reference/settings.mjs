import { serverId } from "./records.mjs"
import { chatNamed, demoId, harnesses, machines } from "./world.mjs"

const skills = [
  ["release-notes", "Turn merged changes into a short changelog."],
  ["review-copy", "Check labels and messages for clarity."],
  ["test-plan", "List the steps to verify a change."]
].map(([name, description]) => ({ name, description, directoryName: name, path: "" }))

const servers = [
  ["browser", "Browser Use", "browserUse"],
  ["computer", "Computer Use", "computerUse"],
  ["notes", "Notebook", "managed"]
].map(([id, name, kind]) => ({
  id,
  name,
  kind,
  canEdit: kind === "managed",
  canRemove: kind === "managed",
  transport: "http",
  args: [],
  enabled: true,
  authType: "none",
  connectionState: "connected",
  toolCount: 1,
  createdAt: "",
  updatedAt: "",
  catalogId: id
}))

const catalog = [
  ["notes", "Notebook", "Find project notes and meeting summaries."],
  ["library", "Library", "Search reference documents and follow new publications."],
  ["plans", "Roadmap", "Read milestones and track changes to a plan."]
].map(([id, name, description]) => ({
  id,
  name,
  description,
  publisher: "Example",
  version: "1.0",
  source: "popular",
  transport: "http",
  install: { kind: "bundled" },
  capabilities: {
    tools: [{ name: "search", description: "Find matching documents.", effects: "read" }],
    events: [{ name: "published" }],
    skills: [],
    panes: [],
    ingress: id === "library" ? [{ name: "published" }] : []
  },
  accounts:
    id === "plans"
      ? {
          label: "Team",
          oauth: {
            provider: "Roadmap",
            authorizeUrl: "https://example.invalid/authorize",
            tokenUrl: "https://example.invalid/token",
            scopes: [],
            client: "byo"
          },
          fields: [
            { key: "team", type: "string", label: "Team", required: true },
            { key: "token", type: "secret", label: "Client secret", required: true }
          ]
        }
      : {
          label: "Workspace",
          ...(id === "notes" && {
            guide: { title: "Connect Notebook", summary: "Choose a workspace.", steps: [] }
          }),
          fields: [
            { key: "workspace", label: "Workspace", type: "string", required: true },
            { key: "app", label: "App key", type: "secret", required: false },
            { key: "token", label: "Access token", type: "secret", required: false }
          ]
        }
}))

const vendor = {
  id: "orchard",
  displayName: "Orchard",
  sandboxNoun: "sandbox",
  platform: "linux",
  tested: true,
  accountFields: [{ key: "token", label: "Access token", type: "secret", required: true }],
  profileFields: [
    {
      key: "base",
      label: "Custom image",
      type: "string",
      section: "advanced",
      required: false,
      supportsImageInstall: true
    },
    { key: "image", label: "Image", type: "string", required: true, default: "Linux 24" },
    {
      key: "size",
      label: "Size",
      type: "choice",
      required: true,
      default: "small",
      choices: [
        { value: "small", label: "Small" },
        { value: "gpu", label: "GPU" }
      ]
    }
  ]
}
const provider = {
  id: "orchard",
  provider: vendor.id,
  values: {},
  secretsSet: ["token"],
  createdAt: ""
}
const profiles = [
  ["small", "Linux"],
  ["full", "GPU · At capacity"],
  ["clone", "Linux · Private repository"],
  ["stopped", "Linux · Interrupted setup"],
  ["disconnected", "Linux · Offline"],
  ["lost", "Linux · Unconfirmed start"],
  ["paused", "Linux · Paused"],
  ["host", "Desktop · No eligible host"],
  ["timeout", "Linux · Setup timeout"]
].map(([id, name]) => ({
  id,
  name,
  provider: vendor.id,
  accountId: provider.id,
  values: { image: "Linux 24", size: id === "full" ? "gpu" : "small" },
  createdAt: ""
}))

export const settingsRoutes = {
  "/v1/harnesses/pi/providers": () => [{ id: "orchard", name: "Orchard", methods: ["oauth"] }],
  "/v1/voice/settings": () => ({
    hasApiKey: false,
    voice: "nova",
    voices: [{ id: "nova", title: "Nova", detail: "Bright" }]
  }),
  "/v1/storage": ({ os, disk }) => ({
    diskId: "internal",
    connected: true,
    disks: [
      {
        id: "internal",
        name: os === "linux" ? "System" : "Macintosh HD",
        kind: "internal",
        folder: "/Users/you/code",
        freeBytes: disk.totalBytes - disk.usedBytes
      }
    ]
  }),
  "/v1/browser-use": () => ({
    chromeAvailable: true,
    chromeConnected: false,
    managedAvailable: true,
    extensionSetupMode: "webStore"
  }),
  "/v1/sync/mcps/reconcile": () => ({ published: [], applied: [], removed: [] }),
  "/v1/sync/skills/reconcile": () => ({
    published: [],
    applied: [],
    removed: [],
    missingBlobs: []
  }),
  "/v1/sync/accounts/publish": () => ({}),
  "/v1/sandbox-accounts/orchard/maximums": () => ({ maximums: {} }),
  "/v1/skills": (machine) => ({ dir: "", skills: machine.emptySettings ? [] : skills }),
  ...Object.fromEntries(
    skills.map(({ name }) => [
      `/v1/skills/${name}`,
      () => ({ content: `---\nname: ${name}\ndescription: Instructions\n---\nWrite a summary.` })
    ])
  ),
  "/v1/mcps": (machine) =>
    machine.emptySettings
      ? []
      : servers.map((server) => ({
          ...server,
          enabled: server.id !== "computer" || machine.deviceId !== "this-mac"
        })),
  "/v1/mcps/notes/tools": () => [
    {
      serverId: "notes",
      serverName: "Notebook",
      name: "search",
      description: "Find matching documents."
    }
  ],
  "/v1/plugins/catalog": () => ({ entries: catalog }),
  ...Object.fromEntries(
    catalog.flatMap((entry) => [
      [`/v1/plugins/catalog/${entry.id}`, () => entry],
      [`/v1/plugins/catalog/${entry.id}/sign-in`, () => ({ oauth: "optional" })],
      [`/v1/plugins/${entry.id}/accounts`, () => ({ accounts: [] })]
    ])
  ),
  "/v1/sandbox-providers": () => ({ providers: [vendor], capabilities: [] }),
  "/v1/sandbox-accounts": (machine) => ({ accounts: machine.emptySettings ? [] : [provider] }),
  "/v1/sandbox-profiles": (machine) => ({ profiles: machine.emptySettings ? [] : profiles }),
  "/v1/sandbox-profiles/availability": () => ({
    profiles: [
      { profileId: "full", disabledReason: "No GPU capacity available", full: true },
      { profileId: "host", disabledReason: "No eligible host" }
    ]
  }),
  "/v1/sandboxes": () => []
}

const fleet = [
  ["claude-code", "Claude Code", "2.4.1"],
  ["codex", "Codex", "0.98.0"],
  ["cursor", "Cursor", "1.9.0"],
  ["gemini", "Gemini CLI", "0.30.1"],
  ["pi", "Pi", "0.61.0"]
]
const report = (device, id) => {
  if (id === "pi") return { state: "disabled" }
  if (id === "claude-code" && device === "mac-studio")
    return { state: "signInRequired", needsSignIn: true }
  if (id === "gemini" && device === "mac-studio")
    return { state: "blocked", reason: "Node 18 is there, and it needs Node 20." }
  if (id === "cursor" && device === "this-mac") return { state: "ready", version: "1.8.2" }
  return { state: "ready" }
}
const entry = (key, value) => ({
  key,
  value,
  timestamp: { wallMs: 1, counter: 0, deviceId: "this-mac" }
})
const synced = {
  harnesses: fleet.map(([id, name]) => entry(id, { name, enabled: id !== "pi", installed: true })),
  "harness-readiness": machines.map((machine) =>
    entry(serverId(machine), {
      harnesses: fleet.map(([id, name, version]) => ({
        id,
        name,
        version,
        installed: true,
        ...report(machine.deviceId, id)
      }))
    })
  ),
  "mcp-readiness": machines.map((machine) =>
    entry(serverId(machine), {
      servers: servers.map(({ name, toolCount, id }) => ({
        name,
        toolCount,
        state: id === "computer" && machine.deviceId === "this-mac" ? "disabled" : "ready"
      }))
    })
  )
}

export const syncedSettings = (namespace, entries, machine) => {
  if (entries.length > 0) return entries
  if (namespace === "workspace-sections" && machine?.sections) {
    const later = demoId(780)
    return [
      entry("section:" + later, { name: "Later", position: "0000000000001" }),
      entry("section:" + demoId(781), { name: "Ideas", position: "0000000000002" }),
      entry("member:" + chatNamed("Rotate the TLS certificates").workspaceId, { section: later })
    ]
  }
  if (namespace === "harnesses" && machine && !machine.fleet)
    return harnesses.map(({ id, name }) => entry(id, { name, enabled: true, installed: true }))
  return synced[namespace] ?? []
}
