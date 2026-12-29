import { execFile } from "node:child_process"
import { createHash, X509Certificate } from "node:crypto"
import { mkdtemp, open, readdir, realpath, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve } from "node:path"
import { promisify } from "node:util"

import { IOS_MAX_BYTES } from "@codevisor/api"

import { isPathInside } from "../project-recommendations.js"
import { asRecord, stringField } from "../unknown-values.js"
import { verifyPackage, type SignedPackage } from "./verify-package.js"

export interface Phone {
  readonly deviceId: string
  readonly name: string
  readonly available: boolean
  readonly udid: string
}

export interface Target {
  readonly root: string
  readonly project: string
  readonly scheme: string
  readonly teamId: string
  readonly phone: Phone
}

const run = promisify(execFile)
const inspect = async (executable: string, args: string[]) =>
  (await run(executable, args, { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 })).stdout

export const signingStatus = async () => {
  const directory = await inspect("/usr/bin/xcrun", ["--find", "xcodebuild"]).catch(() => "")
  const identities = await inspect("/usr/bin/security", [
    "find-identity",
    "-v",
    "-p",
    "codesigning"
  ])
  const teams = new Set<string>()
  if (!/Apple (Development|Distribution):/.test(identities))
    return { xcode: directory.includes("/Contents/Developer/"), teamIds: [] }
  const certificates = await inspect("/usr/bin/security", [
    "find-certificate",
    "-a",
    "-c",
    "Apple ",
    "-p"
  ])
  for (const pem of certificates.match(
    /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g
  ) ?? []) {
    const certificate = new X509Certificate(pem)
    if (!identities.includes(certificate.fingerprint.replaceAll(":", ""))) continue
    if (!/^CN=Apple (Development|Distribution):/m.test(certificate.subject)) continue
    const teamId = /^OU=([A-Z0-9]{10})$/m.exec(certificate.subject)?.[1]
    if (teamId) teams.add(teamId)
  }
  return { xcode: directory.includes("/Contents/Developer/"), teamIds: [...teams] }
}

export const phones = async (): Promise<Phone[]> => {
  const json: unknown = JSON.parse(
    await inspect("/usr/bin/xcrun", ["xcdevice", "list", "--timeout", "3"])
  )
  if (!Array.isArray(json)) throw new Error("Xcode couldn't list the devices on this Mac.")
  return json.flatMap((item: unknown) => {
    const d = asRecord(item)
    if (d.simulator !== false || d.platform !== "com.apple.platform.iphoneos") return []
    if (typeof d.modelCode !== "string" || !d.modelCode.startsWith("iPhone")) return []
    const udid = d.identifier
    if (typeof udid !== "string" || !/^[a-fA-F0-9-]{24,40}$/.test(udid)) return []
    const deviceId = createHash("sha256").update(udid).digest("hex").slice(0, 16)
    return [
      { deviceId, name: stringField(d, "name") ?? "iPhone", udid, available: d.available === true }
    ]
  })
}

export const checkedProject = async (root: string, project: string, scheme: string) => {
  if (!/^(?![-\s])[^\p{Cc}/]{1,160}$/u.test(scheme)) throw new Error("Choose a valid Xcode scheme.")
  if (isAbsolute(project) || /\p{Cc}/u.test(project))
    throw new Error("Use a relative project path.")
  const base = await realpath(root)
  const path = await realpath(resolve(base, project))
  if (
    !isPathInside(path, base) ||
    !/\.(xcodeproj|xcworkspace)$/.test(path) ||
    !(await stat(path)).isDirectory()
  )
    throw new Error("Choose an Xcode project or workspace in this chat's checkout.")
  return { root: base, project: relative(base, path) }
}

export const archiveApp = async (target: Target, signal?: AbortSignal): Promise<SignedPackage> => {
  const directory = await mkdtemp(join(tmpdir(), "codevisor-ios-"))
  try {
    const archive = join(directory, "Build.xcarchive")
    const output = join(directory, "Export")
    await archiveProject(target, archive, signal)
    await exportApp(target, archive, output, signal)
    const files = (await readdir(output)).filter((file) => file.endsWith(".ipa"))
    if (files.length !== 1) throw new Error("The scheme must export one iPhone application.")
    const path = join(output, files[0]!)
    const { size } = await stat(path)
    if (size <= 0 || size > IOS_MAX_BYTES)
      throw new Error("The iOS download must be at most 512 MiB.")
    const metadata = await verifyPackage(directory, path, target)
    return { ...metadata, size, file: await open(path, "r") }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const archiveProject = async (target: Target, archive: string, signal?: AbortSignal) => {
  const { root, project, scheme, teamId, phone } = target
  const checked = await checkedProject(root, project, scheme)
  if (checked.project !== project || checked.root !== root)
    throw new Error("Project changed. Run setup again.")
  const destination = phone.available ? "platform=iOS,id=" + phone.udid : "generic/platform=iOS"
  await xcode(
    target,
    [
      project.endsWith(".xcworkspace") ? "-workspace" : "-project",
      join(root, project),
      "-scheme",
      scheme,
      "-destination",
      destination,
      "-archivePath",
      archive,
      ...(phone.available ? ["-allowProvisioningDeviceRegistration"] : []),
      "DEVELOPMENT_TEAM=" + teamId,
      "CODE_SIGN_STYLE=Automatic",
      "archive"
    ],
    signal
  )
}

const exportApp = async (target: Target, archive: string, output: string, signal?: AbortSignal) => {
  const options = archive + ".plist"
  await writeFile(
    options,
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>method</key><string>release-testing</string>
<key>teamID</key><string>${target.teamId}</string>
<key>signingStyle</key><string>automatic</string>
<key>thinning</key><string>&lt;none&gt;</string>
</dict></plist>`
  )
  await xcode(
    target,
    [
      "-exportArchive",
      "-archivePath",
      archive,
      "-exportOptionsPlist",
      options,
      "-exportPath",
      output
    ],
    signal
  )
}

const xcode = async (target: Target, args: string[], signal?: AbortSignal) => {
  try {
    await run("/usr/bin/xcrun", ["xcodebuild", "-quiet", "-allowProvisioningUpdates", ...args], {
      cwd: target.root,
      timeout: 20 * 60_000,
      maxBuffer: 16 * 1024 * 1024,
      signal
    })
  } catch (error) {
    signal?.throwIfAborted()
    const log = [stringField(error, "stderr"), stringField(error, "stdout")].join("\n")
    const reason = log.split("\n").find((line) => /error:/i.test(line))
    if (reason)
      throw new Error(reason.replaceAll(target.phone.udid, "iPhone").slice(0, 500), {
        cause: error
      })
    throw new Error(
      "Xcode couldn't archive or export this scheme. Check the shared scheme and automatic signing in Xcode.",
      { cause: error }
    )
  }
}
