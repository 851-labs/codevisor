import { readFileSync } from "node:fs"
import { join } from "node:path"

export function developmentCloud(repo) {
  try {
    const file = join(repo, "tmp/.codevisor/data/cloud-endpoints.json")
    const { api } = JSON.parse(readFileSync(file, "utf8"))
    const url = new URL(api)
    if (url.protocol !== "http:" || !url.port) return undefined
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return undefined
    if (api !== url.origin && api !== url.origin + "/") return undefined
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
