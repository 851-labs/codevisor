import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

export function buildEnvironment(source) {
  const env = { ...source }
  delete env.CODEVISOR_DESKTOP_TOKEN
  return env
}

const desktop = "codevisor-desktop"
const defaultUiPackages = [
  desktop,
  "desktop-ui",
  "desktop-icons",
  "desktop-chat",
  "desktop-bots",
  "desktop-browser",
  "desktop-transcript",
  "desktop-inspector",
  "desktop-syntax",
  "desktop-projects",
  "desktop-settings"
]
const uiPackages = new Set([...defaultUiPackages, "desktop-media", "desktop-core"])
const packageSelector = /^(?:-p|--(?:package|workspace|all|exclude)(?:$|=))/
const targetSelector = /^--(?:all-targets|bins?|lib|tests?|examples?|bench|benches|doc)(?:$|=)/

export function cargoArgs(command, args) {
  if (command === "test-ui") return uiTestArgs(args)
  if (command === "check-ui") return uiArgs("check", args)
  if (command === "clippy-ui") return uiArgs("clippy", args)
  return [command, ...args]
}

export function uiTestArgs(args) {
  return uiArgs("test", args)
}

function uiArgs(command, args) {
  const separator = args.indexOf("--")
  const end = separator < 0 ? args.length : separator
  const { selected, options } = uiSelection(args.slice(0, end))
  const targets = uiTargets(selected)
  return [command, "--locked", "--all-features", ...targets, ...options, ...args.slice(end)]
}

function uiSelection(args) {
  const selected = new Set()
  const options = []
  const tokens = args.values()
  for (const arg of tokens) {
    if (arg === "--only") selectPackage(selected, tokens.next().value)
    else if (arg.startsWith("--only=")) selectPackage(selected, arg.slice("--only=".length))
    else options.push(arg)
  }

  const conflict = selected.size > 0 && options.some(isSelector)
  if (conflict) throw new Error("Use --only without other package or target selectors.")
  return { selected, options }
}

function selectPackage(selected, name) {
  if (!name) throw new Error("Choose a desktop UI package after --only.")
  if (!uiPackages.has(name)) throw new Error(`Unknown desktop UI package for --only ${name}.`)
  if (selected.has(name)) throw new Error(`Select ${name} only once with --only.`)
  selected.add(name)
}

function isSelector(arg) {
  return packageSelector.test(arg) || targetSelector.test(arg)
}

function uiTargets(selected) {
  if (selected.size === 0) return ["--bins", "--lib", ...packageArgs(defaultUiPackages)]

  const targets = ["-p", desktop]
  if (selected.has(desktop)) targets.push("--bins")

  const libraries = [...selected].filter((name) => name !== desktop)
  if (libraries.length > 0) targets.push("--lib", ...packageArgs(libraries))
  return targets
}

function packageArgs(names) {
  return names.flatMap((name) => ["-p", name])
}

export function softwareRendering(environment, arch = process.arch, exists = existsSync) {
  const backend = environment.GDK_BACKEND?.split(",")[0].trim()
  const preferX11 = environment.DISPLAY && (!backend || backend === "*" || backend === "x11")
  let driver = "/dev/null"
  if (!preferX11 && (environment.WAYLAND_DISPLAY || environment.WAYLAND_SOCKET)) {
    const machine = { arm64: "aarch64", x64: "x86_64", ia32: "i686" }[arch] ?? arch
    const roots = ["/usr/share", "/usr/local/share", "/run/opengl-driver/share"]
    const candidates = roots.flatMap((root) => [
      join(root, "vulkan/icd.d", "lvp_icd." + machine + ".json"),
      join(root, "vulkan/icd.d/lvp_icd.json")
    ])
    driver = candidates.find(exists)
    if (!driver)
      throw new Error(
        "Install Mesa's Vulkan software driver (Lavapipe) for Wayland or use XWayland."
      )
  }
  return { LIBGL_ALWAYS_SOFTWARE: "1", VK_DRIVER_FILES: driver, VK_ICD_FILENAMES: driver }
}

export function developmentCloud(repo) {
  try {
    const file = join(repo, "tmp/.codevisor/data/cloud-endpoints.json")
    const { serverUrl, api } = JSON.parse(readFileSync(file, "utf8"))
    const origin = serverUrl === undefined ? api : serverUrl
    const url = new URL(origin)
    if (url.protocol !== "http:" || !url.port) return undefined
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return undefined
    if (origin !== url.origin && origin !== url.origin + "/") return undefined
    return url.origin
  } catch {
    return undefined
  }
}

export function macInfoPlist(name, identifier, scheme) {
  const plist = {
    CFBundleDisplayName: name,
    CFBundleName: name,
    CFBundleExecutable: name,
    CFBundleIdentifier: identifier,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: "0.1.0",
    CFBundleVersion: "1",
    NSLocalNetworkUsageDescription:
      "Connect to the Codevisor machines you choose on your local network.",
    NSMicrophoneUsageDescription: "Record your voice when you choose dictation or join a call."
  }
  const xml = Object.entries(plist)
    .map(([key, value]) => "<key>" + key + "</key><string>" + value + "</string>")
    .join("\n")
  const urls =
    "<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>" +
    scheme +
    "</string></array></dict></array>"
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n' +
    xml +
    urls +
    "<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoadsInWebContent</key><true/></dict>" +
    "\n<key>NSHighResolutionCapable</key><true/>\n</dict></plist>\n"
  )
}
