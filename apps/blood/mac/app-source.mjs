import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"

import { voiceHeader } from "./voice-peer.mjs"

const sources = [
  "Connect.m",
  "Handshake.m",
  "Host.m",
  "LoginItem.m",
  "CloudIdentity.m",
  "DeviceReset.m",
  "ResetFiles.m",
  "Trust.m",
  "Worker.m"
].map((name) => "mac/" + name)
const hostFunctions = [
  "connect_choice",
  "check_reader",
  "start_reader",
  "read_launch",
  "stop_reader"
].map((name) => "codevisor_" + name)

function once(text, before, after) {
  if (text.split(before).length !== 2) throw new Error("Unexpected Blood package manifest")
  return text.replace(before, after)
}

function insert(text, key, values) {
  const start = key + ": ["
  return once(text, start, start + values.map((item) => JSON.stringify(item)).join(", ") + ", ")
}

export function appManifest(source) {
  const boundary = "macos: Link {"
  const end = "linux: Link {"
  let text = once(source, 'entry: "codevisor.main"', 'entry: "codevisor.installed.main"')
  text = insert(text, "symbols", hostFunctions)
  const [before, rest, extra] = text.split(boundary)
  if (!rest || extra !== undefined || text.split(end).length !== 2 || !rest.includes(end))
    throw new Error("Unexpected platform links in the Blood manifest")
  const [mac, other] = rest.split(end)
  let link = insert(mac, "c_sources", sources)
  link = insert(link, "c_flags", ["-DCODEVISOR_INSTALLED=1"])
  link = insert(link, "frameworks", ["Security", "ServiceManagement"])
  return before + boundary + link + end + other
}

const deps = `    deps: [
        Dep { name: "ui", allow_ffi: true }
        Dep { name: "ui.desktop", allow_ffi: true }
        Dep { name: "ui.doc" }
        Dep { name: "motion", source: .Blood }
        Dep { name: "kit", allow_ffi: true }
        Dep { name: "giftapfel", allow_ffi: true }
    ]`

function kitManifest(source) {
  const [original] = source.match(/^    deps: \[\n(?:        Dep \{[^\n]+\n)+    \]/m) ?? []
  if (!original || source.split("deps: [").length !== 2)
    throw new Error("Invalid Blood dependencies")
  return once(source, original, deps)
}

const portable = new Set([
  "form_controls.blood",
  "switch_thumb.blood",
  "switch_thumb_tests.blood",
  "toolbar.blood",
  "mode_lens_tests.blood",
  "mode_hold_tests.blood",
  "grab_path_tests.blood",
  "segment_velocity_tests.blood"
])

const terminalSources = [
  "terminal_ghostty.m",
  "terminal_keyboard.m",
  "terminal_surface.m",
  "terminal_drop.m",
  "terminal_host.m"
]
const terminalFiles = new Set([...terminalSources, "terminal_surface.h"])
const voiceFiles = new Set(["voice_audio.m", "voice_pill.m", "voice_pill.h"])
export const terminalFrameworks = [
  "Metal",
  "MetalKit",
  "CoreText",
  "CoreVideo",
  "IOSurface",
  "IOKit",
  "Carbon",
  "Foundation",
  "CoreFoundation",
  "ApplicationServices",
  "AudioToolbox",
  "GameController",
  "Combine"
]

function withTerminal(manifest, installed) {
  const [before, rest] = manifest.split("macos: Link {")
  const [mac, other] = rest.split("linux: Link {")
  let link = once(
    mac,
    '"terminal_stub.c"',
    terminalSources.map((file) => JSON.stringify(file)).join(", ")
  )
  link = once(link, '"voice_stub.c"', '"voice_audio.m", "voice_pill.m"')
  link = insert(link, "libs", ["codevisor_ghostty"])
  link = insert(
    link,
    "frameworks",
    installed ? terminalFrameworks : [...terminalFrameworks, "Security"]
  )
  return before + "macos: Link {" + link + "linux: Link {" + other
}

export function appSources(root, output, installed = true, terminal) {
  const manifest = readFileSync(join(root, "package.blood"), "utf8")
  const files = new Map()
  for (const dir of [root, join(root, "mac/kit")]) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const name = item.name
      if (!item.isFile() || !/\.(blood|m|h)$/.test(name) || name === "package.blood") continue
      if (installed && name.endsWith("_tests.blood")) continue
      if (dir === root && (portable.has(name) || name.startsWith("portable_"))) continue
      if (!terminal && (terminalFiles.has(name) || voiceFiles.has(name))) continue
      files.set(name, join(dir, name))
    }
  }
  if (terminal) {
    files.set("ghostty.h", terminal.header)
    files.set("voice_peer.h", null)
  } else {
    files.set("terminal_stub.c", join(root, "terminal_stub.c"))
    files.set("voice_stub.c", join(root, "voice_stub.c"))
  }
  files.set("win_titlebar.c", join(root, "win_titlebar.c"))
  if (installed) {
    for (const name of [...sources, "mac/CloudIdentity.h", "mac/installed.blood"])
      files.set(name, join(root, name))
  }
  mkdirSync(output, { recursive: true, mode: 0o700 })
  if (installed) mkdirSync(join(output, "mac"), { recursive: true })
  for (const file of readdirSync(output, { recursive: true })) {
    if (file !== "package.blood" && /\.(blood|m|h|c)$/.test(file) && !files.has(file))
      unlinkSync(join(output, file))
  }
  const write = (name, bytes) => {
    const path = join(output, name)
    if (!existsSync(path) || !readFileSync(path).equals(bytes)) writeFileSync(path, bytes)
  }
  for (const [name, path] of files) {
    if (name === "voice_peer.h") {
      write(name, voiceHeader())
      continue
    }
    const data = readFileSync(path)
    write(
      name,
      name.endsWith(".blood")
        ? Buffer.from(data.toString().replaceAll("ui.FieldSelection", "ui.doc.Selection"))
        : data
    )
  }
  const packageText = kitManifest(installed ? appManifest(manifest) : manifest)
  write("package.blood", Buffer.from(terminal ? withTerminal(packageText, installed) : packageText))
}
