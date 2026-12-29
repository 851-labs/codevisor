import type { SandboxReleaseChannel } from "./provider.js"

const updates = "https://updates.codevisor.dev"

export const serverManifestUrl = (channel: SandboxReleaseChannel = "stable"): string =>
  channel === "alpha" ? updates + "/server/alpha.json" : updates + "/server/stable.json"

export const serverArchiveBase = (version: string): string => `${updates}/updates/v${version}`

const linuxArtifacts = (manifest: unknown, version: string) => {
  const base = serverArchiveBase(version)
  const includesRunner =
    typeof manifest === "object" &&
    manifest !== null &&
    "runnerProtocol" in manifest &&
    manifest.runnerProtocol === 1 &&
    "runnerArchiveBaseURL" in manifest &&
    manifest.runnerArchiveBaseURL === base
  const managed = includesRunner && "managedServer" in manifest && manifest.managedServer === true
  return {
    linuxServerVersion: version,
    ...(includesRunner && { runnerArchiveBase: base }),
    ...(managed && { managedServer: true as const })
  }
}

export const stableImageRelease = async () => {
  try {
    const response = await fetch(serverManifestUrl(), { signal: AbortSignal.timeout(3000) })
    if (!response.ok) return undefined
    const manifest: unknown = await response.json()
    if (typeof manifest !== "object" || !manifest || !("version" in manifest)) return undefined
    const { version } = manifest
    if (typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version))
      return linuxArtifacts(manifest, version)
  } catch {
    return undefined
  }
  return undefined
}

export const alphaInstallEnvironment = (manifest: unknown) => {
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

export const alphaRelease = async () => {
  const response = await fetch(serverManifestUrl("alpha"), { signal: AbortSignal.timeout(30_000) })
  if (!response.ok)
    throw new Error(`Cannot read the Alpha server release (HTTP ${response.status}).`)
  const manifest: unknown = await response.json()
  const installEnvironment = alphaInstallEnvironment(manifest)
  return { installEnvironment, ...linuxArtifacts(manifest, installEnvironment.CODEVISOR_VERSION) }
}
