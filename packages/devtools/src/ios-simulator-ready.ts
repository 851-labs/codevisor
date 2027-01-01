import { join } from "node:path"

import {
  iosProject,
  type SimulatorManifest,
  type SimulatorOptions,
  simulatorManifestPath
} from "./ios-simulator-state.ts"

export const xcodeWindowStillOpening =
  "project window still opening; the simulator does not wait for it"

export const xcodeNotOpened =
  "not opened; start the simulator with bun run ios-simulator --xcode if you need it"

export const simulatorStaysUp =
  "The simulator keeps running after this command exits; stop it with bun run ios-simulator --stop. Archiving the worktree (deleting its tmp/) also deletes it."

export function simulatorReadyBlock(manifest: SimulatorManifest): string {
  const repoRoot = manifest.repoRoot ?? ""
  return [
    `Simulator ready: ${manifest.name}`,
    `  Device: ${manifest.udid}`,
    `  Project: ${join(repoRoot, iosProject)}`,
    `  State: ${simulatorManifestPath(repoRoot)}`,
    `  Xcode: ${manifest.xcode ?? xcodeNotOpened}`
  ].join("\n")
}

export function simulatorMatchesRequest(
  manifest: SimulatorManifest,
  options: SimulatorOptions
): boolean {
  return (
    deviceMatches(manifest, options.device) &&
    runtimeMatches(manifest, options.runtime) &&
    !lacksXcode(manifest, options)
  )
}

export function simulatorMismatch(manifest: SimulatorManifest, options: SimulatorOptions): string {
  if (lacksXcode(manifest, options))
    return `This worktree's simulator is already running without Xcode. Stop it with bun run ios-simulator --stop, then start it with --xcode. Or open only the project with xed ${iosProject}, and close it yourself when you are done.`

  const device = manifest.deviceName ?? manifest.deviceType ?? "another device"
  return `This worktree's simulator is already running as ${device} (${manifest.runtime ?? "unknown runtime"}). Stop it with bun run ios-simulator --stop, then start the one you want.`
}

function lacksXcode(manifest: SimulatorManifest, options: SimulatorOptions): boolean {
  return options.xcode && (manifest.xcode ?? xcodeNotOpened) === xcodeNotOpened
}

function deviceMatches(manifest: SimulatorManifest, device: string | undefined): boolean {
  if (device === undefined) return true

  return device === manifest.deviceName || device === manifest.deviceType
}

function runtimeMatches(manifest: SimulatorManifest, runtime: string | undefined): boolean {
  if (runtime === undefined) return true

  const version = manifest.runtime?.replace(/^iOS /, "")
  return [manifest.runtimeIdentifier, manifest.runtime, version].includes(runtime)
}
