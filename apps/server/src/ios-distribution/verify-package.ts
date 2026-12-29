import { execFile } from "node:child_process"
import { readdir, type FileHandle } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { asRecord, stringField } from "../unknown-values.js"
import { appIconPNG } from "./app-icon.js"
import type { Target } from "./xcode.js"

export interface SignedPackage {
  readonly title: string
  readonly bundleId: string
  readonly version: string
  readonly marketingVersion?: string
  readonly iconPNGBase64?: string
  readonly size: number
  readonly file: FileHandle
}

const exec = promisify(execFile)
const read = async (command: string, args: string[]) => {
  const result = await exec(command, args, { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 })
  return result.stdout.trim()
}

export const verifyPackage = async (directory: string, path: string, target: Target) => {
  const folder = join(directory, "verification")
  await read("/usr/bin/ditto", ["-x", "-k", path, folder])
  const payload = join(folder, "Payload")
  const apps = (await readdir(payload)).filter((file) => file.endsWith(".app"))
  if (apps.length !== 1) throw new Error("Expected one signed iPhone app.")
  const app = join(payload, apps[0]!)
  await read("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    "-R",
    '=anchor apple generic and certificate leaf[subject.OU] = "' + target.teamId + '"',
    app
  ])
  const info = asRecord(
    JSON.parse(
      await read("/usr/bin/plutil", ["-convert", "json", "-o", "-", join(app, "Info.plist")])
    )
  )
  const profile = join(folder, "profile.plist")
  await read("/usr/bin/security", [
    "cms",
    "-D",
    "-i",
    join(app, "embedded.mobileprovision"),
    "-o",
    profile
  ])
  const devices: unknown = JSON.parse(await extract(profile, "ProvisionedDevices", "json"))
  const expiration = Date.parse(await extract(profile, "ExpirationDate", "raw"))
  const entitlements = asRecord(JSON.parse(await extract(profile, "Entitlements", "json")))
  const metadata = validateExport({ info, devices, entitlements, expiration }, target)
  const iconPNGBase64 = await appIconPNG(app, info, join(directory, "icon.png"))
  return iconPNGBase64 ? { ...metadata, iconPNGBase64 } : metadata
}

const extract = (file: string, key: string, format: string) =>
  read("/usr/bin/plutil", ["-extract", key, format, "-o", "-", file])

interface Profile {
  readonly info: unknown
  readonly devices: unknown
  readonly entitlements: unknown
  readonly expiration: number
}

export const validateExport = (
  { info, devices, entitlements, expiration }: Profile,
  target: Target
) => {
  if (!Array.isArray(devices) || !devices.includes(target.phone.udid))
    throw new Error(
      "Register this iPhone with the selected Apple Developer team, then rebuild its ad hoc profile."
    )
  const rights = asRecord(entitlements)
  if (
    rights["get-task-allow"] !== false ||
    rights["com.apple.developer.team-identifier"] !== target.teamId
  )
    throw new Error("Expected a distribution profile for the selected Apple Developer team.")
  if (!(expiration > Date.now())) throw new Error("The iOS provisioning profile has expired.")
  const bundleId = stringField(info, "CFBundleIdentifier")
  const version = stringField(info, "CFBundleVersion")
  const title = stringField(info, "CFBundleDisplayName") ?? stringField(info, "CFBundleName")
  if (!bundleId || !title || !version)
    throw new Error("The iOS app is missing its name, bundle ID or build number.")
  const appId = stringField(rights, "application-identifier")?.split(".").slice(1).join(".")
  const matches = appId?.endsWith("*")
    ? bundleId.startsWith(appId.slice(0, -1))
    : bundleId === appId
  if (!matches) throw new Error("The iOS app doesn't match its provisioning profile.")
  const marketingVersion = stringField(info, "CFBundleShortVersionString")?.trim()
  return { title, bundleId, version, ...(marketingVersion ? { marketingVersion } : {}) }
}
