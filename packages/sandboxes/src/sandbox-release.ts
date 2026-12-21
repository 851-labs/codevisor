import type { SandboxReleaseChannel } from "./provider.js"

const updates = "https://updates.codevisor.dev"

export const serverManifestUrl = (channel: SandboxReleaseChannel = "stable"): string =>
  channel === "alpha" ? updates + "/server/alpha.json" : updates + "/server/stable.json"

export const serverArchiveBase = (version: string): string => `${updates}/updates/v${version}`

export const stableImageVersion = async (): Promise<string | undefined> => {
  try {
    const response = await fetch(serverManifestUrl(), { signal: AbortSignal.timeout(3000) })
    if (!response.ok) return undefined
    const manifest: unknown = await response.json()
    if (typeof manifest !== "object" || !manifest || !("version" in manifest)) return undefined
    const { version } = manifest
    if (typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version)) return version
  } catch {
    return undefined
  }
  return undefined
}

export const alphaInstallEnvironment = (manifest: unknown): Readonly<Record<string, string>> => {
  const version =
    typeof manifest === "object" && manifest !== null && "version" in manifest
      ? manifest.version
      : undefined
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+-alpha\.\d+$/.test(version))
    throw new Error("The Alpha server manifest has an invalid version.")
  return {
    CODEVISOR_VERSION: version,
    CODEVISOR_SERVER_ARCHIVE_BASE: serverArchiveBase(version)
  }
}

export const alphaRelease = async (): Promise<Readonly<Record<string, string>>> => {
  const response = await fetch(serverManifestUrl("alpha"), { signal: AbortSignal.timeout(30_000) })
  if (!response.ok)
    throw new Error(`Cannot read the Alpha server release (HTTP ${response.status}).`)
  return alphaInstallEnvironment(await response.json())
}
