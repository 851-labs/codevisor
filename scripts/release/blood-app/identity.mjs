import { execFileSync } from "node:child_process"
import { join } from "node:path"

const repo = join(import.meta.dirname, "../../..")

export const IDENTITY = {
  bundleIdentifier: "com.851labs.HerdMan",
  team: "C4M7D4G7LG",
  name: "Codevisor",
  urlScheme: "codevisor",
  minimumSystemVersion: "26.0"
}

export const SERVER_PROGRAM = "Contents/Resources/server/darwin-arm64/bin/codevisor-server"

export const MICROPHONE_REASON =
  "Codevisor uses the microphone so you can talk to a bot on a call and dictate messages."

export const DESIGNATED_REQUIREMENT = [
  `identifier "${IDENTITY.bundleIdentifier}"`,
  "anchor apple generic",
  "certificate 1[field.1.2.840.113635.100.6.2.6]",
  "certificate leaf[field.1.2.840.113635.100.6.1.13]",
  `certificate leaf[subject.OU] = ${IDENTITY.team}`
].join(" and ")

const BUILD_SETTINGS = {
  "$(PRODUCT_BUNDLE_IDENTIFIER)": IDENTITY.bundleIdentifier,
  "$(CODEVISOR_URL_SCHEME)": IDENTITY.urlScheme
}

export function infoPlist({ version, build, publicKey, settings = {} }) {
  const source = JSON.parse(
    execFileSync("plutil", ["-convert", "json", "-o", "-", join(repo, "apps/macos/Info.plist")], {
      encoding: "utf8"
    })
  )
  const info = withSettings(source, { ...BUILD_SETTINGS, ...settings })
  return {
    ...info,
    ...(publicKey === undefined ? {} : { SUPublicEDKey: publicKey }),
    CFBundleDevelopmentRegion: "en",
    CFBundleDisplayName: IDENTITY.name,
    CFBundleExecutable: IDENTITY.name,
    CFBundleIconFile: "AppIcon",
    CFBundleIconName: "AppIcon",
    CFBundleIdentifier: IDENTITY.bundleIdentifier,
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: IDENTITY.name,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: version,
    CFBundleSupportedPlatforms: ["MacOSX"],
    CFBundleVersion: String(build),
    LSMinimumSystemVersion: IDENTITY.minimumSystemVersion,
    NSHighResolutionCapable: true,
    NSMicrophoneUsageDescription: MICROPHONE_REASON
  }
}

function withSettings(value, settings) {
  if (typeof value === "string") {
    return value.startsWith("$(") ? settings[value] : value
  }
  if (Array.isArray(value)) return value.map((item) => withSettings(item, settings))
  if (typeof value !== "object" || value === null) return value
  const filled = Object.entries(value).map(([key, item]) => [key, withSettings(item, settings)])
  return Object.fromEntries(filled.filter(([, item]) => item !== undefined))
}
