import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

export function buildEnvironment(source) {
  const env = { ...source }
  delete env.CODEVISOR_DESKTOP_TOKEN
  return env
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
