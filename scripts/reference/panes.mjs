import { fileEntries, uploadedFile } from "./files.mjs"

const documents = {
  "README.md": "# Emoji picker\n\nFind a symbol by name.\n",
  "src/search.ts": "export const limit = 20\n",
  "src/picker.ts":
    "export function tones(id: string) {\n  const values = all[id]\n  return values ?? []\n}\n",
  "package.json": '{\n  "name": "picker"\n}\n'
}
const media = { "logo.png": "icon", "Northern.mp4": "film" }

function nameFor(path) {
  return [...Object.keys(documents), ...Object.keys(media)].find(
    (name) => path === name || path.endsWith("/" + name)
  )
}

const oldText = `export function tones(id: string) {
  const values = tonesById[id]
  return values
}

export type Tone = {
  id: string
  name: string
  value: string
}

export type Group = {
  label: string
  tones: Tone[]
}

export function visible(items: Tone[]) {
  return items.slice(0, 5)
}
`
const newText = oldText
  .replace("[id]", "[id.trim()]")
  .replace("return values", "return values ?? []")
  .replace("0, 5", "0, 12")
export const sampleDiff = (path, mode, base) => ({
  mode,
  repositoryRoot: path,
  base: base ?? "main",
  truncated: false,
  files:
    mode === "staged"
      ? []
      : [
          { path: "src/picker.ts", status: "modified", fingerprint: "picker-2", oldText, newText },
          { path: "assets/picker.png", status: "added", fingerprint: "image-1", omitted: "binary" },
          {
            path: "generated/shades.ts",
            status: "added",
            fingerprint: "colors-1",
            oldText: "",
            newText: Array.from(
              { length: 50000 },
              (_, i) => "export const shade" + i + " = " + i
            ).join("\n")
          }
        ]
})

export function paneAnswer(url) {
  const params = url.searchParams
  const path = params.get("path") ?? ""
  switch (url.pathname) {
    case "/v1/simulators":
      return simulatorList
    case "/v1/simulators/settings":
      if (!simulatorList.devices.some((device) => device.udid === params.get("udid")))
        return undefined
      return {
        appearance: "light",
        liquidGlass: 0.35,
        colorFilter: "none",
        contentSize: "large",
        increaseContrast: false,
        reduceMotion: false,
        showBorders: false,
        reduceTransparency: false,
        voiceOver: false,
        location: "none",
        volume: 60,
        audioOutput: "system",
        audioInput: "system",
        audioOutputs: [{ uid: "speakers", name: "Speakers" }],
        audioInputs: [{ uid: "mic", name: "Microphone" }]
      }
    case "/v1/simulators/device-type": {
      const type = deviceTypes.find(
        (candidate) => candidate.identifier === params.get("identifier")
      )
      if (!type) return undefined
      return {
        ...type,
        features: [],
        displays: [
          {
            name: "Main",
            width: type.identifier === "phone" ? 148 : 222,
            height: 320,
            scale: 1,
            cornerRadii: [0, 0, 0, 0],
            hasDigitizer: true
          }
        ]
      }
    }
    case "/v1/fs/git/diff":
      return sampleDiff(path, params.get("mode") ?? "branch", params.get("base"))
    case "/v1/fs/git/refs":
      return {
        currentBranch: "fix-search-for-flag-emoji",
        defaultBase: "main",
        branches: ["main", "fix-search-for-flag-emoji"].map((name) => ({ name, remote: false }))
      }
    case "/v1/fs/search": {
      const query = (params.get("query") ?? "").toLowerCase()
      const entries = [...fileEntries(path).entries, ...fileEntries(path + "/src").entries].filter(
        (e) => e.name.toLowerCase().includes(query)
      )
      return { path, entries, truncated: false, skippedDirectories: 0 }
    }
    case "/v1/fs/document": {
      const name = nameFor(path)
      if (!name) return undefined
      const content = documents[name]
      return {
        path,
        content,
        version: "original",
        size: content?.length ?? uploadedFile(media[name]).size,
        writable: content !== undefined,
        ...(!content && { reason: "binary" })
      }
    }
    case "/v1/fs/file": {
      const name = nameFor(path)
      if (!name) return undefined
      return new Response(
        documents[name] ?? uploadedFile(media[name], params.get("preview") === "1"),
        { headers: { ETag: '"original"' } }
      )
    }
  }
  return undefined
}

const prompt = "\x1b]133;A\x07\x1b[36mpicker\x1b[0m  \x1b[35mmain\x1b[0m  › \x1b]133;B\x07"
export const terminalReplay = {
  type: "output",
  seq: 1,
  data:
    "\x1b]2;picker\x07\x1b[?2004h" +
    prompt +
    "bun test\r\n\x1b[32m✓\x1b[0m  search by name\r\n\x1b[32m✓\x1b[0m  match emoji variants\r\n\r\n\x1b[32m2 passed\x1b[0m  \x1b[90m12 ms\x1b[0m\r\n\r\n" +
    prompt
}

const deviceTypes = [
  { identifier: "phone", name: "iPhone 17", productFamily: "iPhone" },
  { identifier: "tablet", name: "iPad Air", productFamily: "iPad" }
]
const runtime = { identifier: "os", name: "iOS 26", platform: "iOS", version: "26" }
export const simulatorList = {
  devices: deviceTypes.map((deviceType, i) => ({
    udid: i === 0 ? "one" : "two",
    name: deviceType.name,
    state: i === 0 ? "Booted" : "Shutdown",
    runtime,
    deviceType
  })),
  deviceTypes,
  runtimes: [{ ...runtime, deviceTypeIdentifiers: deviceTypes.map((type) => type.identifier) }]
}

export const simulatorTours = {
  simulator: {
    device: "simulator",
    shots: {
      "simulator-device": [["await", "Simulator, iPhone 17"]],
      "simulator-picker": [
        ["press", "Simulator, iPhone 17"],
        ["await", "iPad Air"]
      ]
    }
  },
  "simulator-settings": {
    size: [1920, 900],
    device: "simulator",
    shots: {
      "simulator-settings": [
        ["await", "Device Settings"],
        ["press", "Device Settings"],
        ["await", "Reduce Motion"]
      ]
    }
  }
}
