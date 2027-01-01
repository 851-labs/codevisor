const minute = 60
const hour = 60 * minute
const day = 24 * hour
const gibibyte = 1024 ** 3
const loadSampleSeconds = 3
const loadSampleCount = 100
const loadWobble = 0.18

export const workingSeconds = 108
export const started = Math.floor(Date.now() / 1000)

export const ago = (seconds) => new Date((started - seconds) * 1000).toISOString()
export const ahead = (seconds) => ago(-seconds)

export const demoId = (number) => `00000000-0000-0000-0000-${String(number).padStart(12, "0")}`

const loadHistory = (baseline, bursts, seed) =>
  Array.from({ length: loadSampleCount }, (_, index) => {
    const level = bursts.find(([from, to]) => index >= from && index < to)?.[2] ?? baseline
    const wobble = (Math.sin(index * 12.9898 + seed) * 43_758.5453) % 1
    return Math.max(1, level + wobble * level * loadWobble)
  })

export const appVersion = "0.1.107"
export const latestAppVersion = "0.1.108"

export const machines = [
  {
    deviceId: "this-mac",
    name: "This Mac",
    os: "macOS",
    icon: "laptopcomputer",
    online: true,
    chip: "Apple M4 Pro",
    cpuCores: 14,
    gpuCores: 20,
    memory: { usedBytes: Math.round(31.4 * gibibyte), totalBytes: 48 * gibibyte },
    disk: { usedBytes: 612.4e9, totalBytes: 994.66e9 },
    uptimeSeconds: 4 * day + 6 * hour + 12 * minute,
    cpuLoad: loadHistory(
      9,
      [
        [52, 84, 74],
        [91, 100, 52]
      ],
      1
    ),
    gpuLoad: loadHistory(5, [[70, 77, 22]], 2),
    hasServerUpdate: false
  },
  {
    deviceId: "mac-studio",
    name: "Mac Studio",
    os: "macOS",
    icon: "macstudio",
    online: true,
    chip: "Apple M3 Ultra",
    cpuCores: 32,
    gpuCores: 80,
    memory: { usedBytes: Math.round(96.2 * gibibyte), totalBytes: 256 * gibibyte },
    disk: { usedBytes: 1.84e12, totalBytes: 3.99e12 },
    uptimeSeconds: 23 * day + 3 * hour,
    cpuLoad: loadHistory(14, [[30, 60, 58]], 3),
    gpuLoad: loadHistory(3, [], 4),
    hasServerUpdate: true
  },
  {
    deviceId: "vps",
    name: "VPS",
    os: "linux",
    icon: "server.rack",
    online: true,
    chip: "AMD EPYC-Milan Processor",
    cpuCores: 8,
    memory: { usedBytes: 9.6e9, totalBytes: 16e9 },
    disk: { usedBytes: 141e9, totalBytes: 320e9 },
    uptimeSeconds: 61 * day + 9 * hour,
    cpuLoad: loadHistory(12, [[80, 88, 35]], 5),
    hasServerUpdate: true
  }
]

export const loadSamples = (load) =>
  load.map((usedPercent, index) => ({
    at: ago((load.length - 1 - index) * loadSampleSeconds),
    usedPercent
  }))

const harnessOf = { "this-mac": "claude-code", "mac-studio": "codex", vps: "opencode" }

export const projects = [
  {
    name: "ledger",
    machine: "this-mac",
    branch: "prompt-cache",
    chats: [
      { title: "Cache prompt prefixes between runs", state: "inProgress" },
      { title: "Chart token spend per model", state: "idle" }
    ]
  },
  {
    name: "emojis",
    machine: "this-mac",
    branch: "skin-tones",
    chats: [
      {
        title: "Add skin tones to the picker",
        state: "unread",
        tabs: [{ kind: "terminal" }, { kind: "browser", address: "http://localhost:3000" }]
      },
      { title: "Fix search for flag emoji", state: "waitingForUser", tabs: [{ kind: "review" }] }
    ]
  },
  {
    name: "website",
    machine: "mac-studio",
    branch: "pricing-refresh",
    chats: [
      {
        title: "Redesign the pricing page",
        state: "idle",
        tabs: [{ kind: "file", path: "src/picker.ts" }]
      },
      { title: "Add an RSS feed to the blog", state: "errored" }
    ]
  },
  {
    name: "menu-bar",
    machine: "mac-studio",
    branch: "fan-speed",
    chats: [{ title: "Show fan speed in the menu bar", state: "inProgress" }]
  },
  {
    name: "api",
    machine: "vps",
    branch: "rate-limits",
    chats: [
      { title: "Add rate limiting to the API", state: "idle" },
      { title: "Rotate the TLS certificates", state: "idle" }
    ]
  }
].map((project, index) => ({
  ...project,
  id: demoId(200 + index),
  folderPath: `/Users/you/code/${project.name}`,
  chats: project.chats.map((chat, offset) => ({
    ...chat,
    harness: harnessOf[project.machine],
    id: demoId(101 + index * 10 + offset),
    workspaceId: demoId(600 + index * 10 + offset),
    position: String(index * 10 + offset).padStart(4, "0")
  }))
}))

export const chats = projects.flatMap((project) =>
  project.chats.map((chat) => ({ ...chat, project }))
)

export const chatNamed = (title) => {
  const chat = chats.find((candidate) => candidate.title === title)
  if (chat === undefined) throw new Error(`The made-up world has no chat called "${title}"`)
  return chat
}

export const account = { email: "you@example.com", other: "work@example.com" }

export const harnesses = [
  {
    id: "claude-code",
    name: "Claude Code",
    version: "2.1.6",
    on: ["this-mac", "mac-studio", "vps"]
  },
  { id: "codex", name: "Codex", version: "0.41.0", on: ["this-mac", "mac-studio"] },
  { id: "opencode", name: "OpenCode", version: "2.0.24", on: ["vps"] }
]

export const outdatedHarnesses = {
  "this-mac": { "claude-code": "2.1.4", codex: "0.40.0" },
  "mac-studio": { codex: "0.40.0" },
  vps: { opencode: "2.0.23" }
}

export const model = { id: "claude-sonnet-5-6", name: "Sonnet 5.6" }

export const usageWindows = [
  {
    id: "five-hour",
    label: "5-hour limit",
    usedPercent: 41,
    durationMinutes: 300,
    resetsIn: 2 * hour
  },
  {
    id: "seven-day",
    label: "Weekly limit",
    usedPercent: 91,
    durationMinutes: 10_080,
    resetsIn: 76 * hour
  },
  {
    id: "model-0",
    label: "Weekly Fable",
    usedPercent: 30,
    durationMinutes: 10_080,
    resetsIn: 76 * hour
  }
]

export const contextCategories = [
  { name: "Messages", tokens: 41_300 },
  { name: "System tools", tokens: 12_400 },
  { name: "System prompt", tokens: 3_100 },
  { name: "Memory files", tokens: 2_700 },
  { name: "MCP tools", tokens: 1_900 },
  { name: "Skills", tokens: 1_200 },
  { name: "MCP tools (deferred)", tokens: 21_500, isDeferred: true },
  { name: "Autocompact buffer", tokens: 33_000 }
]
export const contextWindow = 200_000
