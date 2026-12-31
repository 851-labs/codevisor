import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { decode, SessionSummary } from "@codevisor/api"
import { ChannelCipher, fromBase64Url } from "@codevisor/cloud-crypto"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import sharp from "sharp"
import { describe, expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import type { AnswerCloud } from "./stand-in-cloud.js"
import { joinedMachine } from "./stand-in-fleet.js"
import { joinCloud, joinsCloud } from "./stand-in-plugins.js"
import { homeWithStandIns, setForTest } from "./stand-in-server.js"
import { PATIENCE, startMachine } from "./tool-machine.js"

const TEAM = "A123456789"
const UDID = "00008150-000A1B2C3D4E5F60"
const RELEASE = "3f1c4b6a-0a4e-4a57-8d0b-1d2c3b4a5f60"
const RELEASES = "/api/machine/ios-releases"

const phone = {
  name: "Dana's iPhone",
  identifier: UDID,
  modelCode: "iPhone19,1",
  platform: "com.apple.platform.iphoneos",
  simulator: false,
  available: true
}
const deviceId = createHash("sha256").update(UDID).digest("hex").slice(0, 16)

const certificate = (folder: string, subject: string) => {
  const file = join(folder, `${createHash("sha256").update(subject).digest("hex")}.pem`)
  execFileSync(
    "/usr/bin/openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "/dev/null",
      "-out",
      file,
      "-subj",
      subject
    ],
    { stdio: "ignore" }
  )
  const print = execFileSync(
    "/usr/bin/openssl",
    ["x509", "-in", file, "-noout", "-fingerprint", "-sha1"],
    { encoding: "utf8" }
  )
  return {
    pem: readFileSync(file, "utf8"),
    print: (print.split("=")[1] ?? "").trim().replaceAll(":", "")
  }
}

const SETUP = { project: "App.xcodeproj", scheme: "App", teamId: TEAM, deviceId }

type PlistItem =
  | string
  | boolean
  | Date
  | ReadonlyArray<PlistItem>
  | { readonly [key: string]: PlistItem }

const plist = (value: PlistItem): string =>
  `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0">${shown(value)}</plist>`

const shown = (item: PlistItem): string => {
  if (item instanceof Date) return `<date>${item.toISOString().replace(/\.\d+Z$/, "Z")}</date>`
  if (typeof item === "boolean") return `<${item}/>`
  if (typeof item === "string") return `<string>${item}</string>`
  if (Array.isArray(item)) return `<array>${item.map(shown).join("")}</array>`
  const fields = Object.entries(item).map(([key, field]) => `<key>${key}</key>${shown(field)}`)
  return `<dict>${fields.join("")}</dict>`
}

const writeApp = async (home: string, profile: object = {}) => {
  const app = join(home, "Payload/App.app")
  mkdirSync(app, { recursive: true })
  writeFileSync(
    join(app, "Info.plist"),
    plist({
      CFBundleIdentifier: "org.example.app",
      CFBundleVersion: "42",
      CFBundleShortVersionString: " 1.2 ",
      CFBundleDisplayName: "Example",
      CFBundleIcons: {
        CFBundlePrimaryIcon: { CFBundleIconFiles: ["AppIcon20x20", "AppIcon60x60"] }
      }
    })
  )
  const icon = await sharp({ create: { width: 180, height: 180, channels: 3, background: "teal" } })
    .png()
    .toBuffer()
  writeFileSync(join(app, "AppIcon60x60@2x.png"), icon)
  writeFileSync(
    join(app, "embedded.mobileprovision"),
    plist({
      ProvisionedDevices: [UDID],
      ExpirationDate: new Date(Date.now() + 86_400_000),
      Entitlements: {
        "get-task-allow": false,
        "com.apple.developer.team-identifier": TEAM,
        "application-identifier": `${TEAM}.org.example.*`
      },
      ...profile
    })
  )
}

const openMac = async (mac: object = {}, profile: object = {}) => {
  joinsCloud()
  setForTest("BLOOD_SERVER_USES_DESKTOP", "1")
  setForTest("BLOOD_SERVER_ALLOWS_PLAIN_INSTALLS", "1")
  const home = homeWithStandIns(["xcrun", "security", "codesign"])
  const own = certificate(
    home,
    `/UID=XYZ/CN=Apple Development: Someone (ABCDEFGHIJ)/OU=${TEAM}/O=Someone/C=US`
  )
  const other = certificate(
    home,
    "/CN=Apple Development: Other (ABCDEFGHIJ)/OU=B123456789/O=Other/C=US"
  )
  writeFileSync(
    join(home, "signing.json"),
    JSON.stringify({
      identities: `  1) ${own.print} "Apple Development: Someone (ABCDEFGHIJ)"\n     1 valid identities found\n`,
      certificates: `${own.pem}${other.pem}`
    })
  )
  writeFileSync(
    join(home, "mac.json"),
    JSON.stringify({
      devices: [phone, { ...phone, identifier: "short" }, { ...phone, simulator: true }],
      ...mac
    })
  )
  await writeApp(home, profile)
  const machine = await startMachine()
  mkdirSync(join(machine.folder, "App.xcodeproj"))
  await machine.put("/v1/feature-flags/iosDistribution", { enabled: true })
  const iosOf = async (id: string) => {
    const tools = await machine.toolsOf(id)
    return async (action: string, args: object = {}) =>
      shaped<Record<string, unknown>>(
        (await tools.result(`return await ios.${action}(${JSON.stringify(args)})`)).result
      )
  }
  const chat = await machine.newChat("Build it")
  const ios = await iosOf(chat.id)
  const setUp = (more: object = {}) => ios("request_setup", { ...SETUP, ...more })
  const builds = join(dirname(machine.services.attachments.root), "ios-builds")
  return { ...machine, home, chat, ios, iosOf, setUp, builds }
}

type Mac = Awaited<ReturnType<typeof openMac>>

const buildIn = async (mac: Mac, id: string): Promise<string> => {
  const ios = await mac.iosOf(id)
  await ios("request_setup", SETUP)
  return String((await ios("build"))["buildId"])
}

const cardsIn = async ({ items }: Pick<Mac, "items">, id: string) =>
  (await items(id)).flatMap((item) => ("iosBuilds" in item ? (item.iosBuilds ?? []) : []))

describe("iPhone builds", () => {
  it("builds, offers and sends an app only when Download is tapped", async () => {
    const mac = await openMac()
    expect(await mac.ios("devices")).toEqual([{ deviceId, name: phone.name, available: true }])
    expect(await mac.ios("status")).toMatchObject({
      xcode: true,
      teamIds: [TEAM],
      cloud: { available: false }
    })
    expect(await mac.setUp()).toEqual({
      outcome: "ready",
      target: {
        project: "App.xcodeproj",
        scheme: "App",
        teamId: TEAM,
        deviceId,
        device: phone.name
      }
    })

    const built = await mac.ios("build")
    expect(built).toMatchObject({
      title: "Example",
      bundleId: "org.example.app",
      version: "42",
      device: phone.name
    })
    const buildId = String(built["buildId"])
    const log = readFileSync(join(mac.home, "xcrun.log"), "utf8")
    expect(log).toContain(`"-destination","platform=iOS,id=${UDID}"`)
    expect(log).toContain(`"DEVELOPMENT_TEAM=${TEAM}","CODE_SIGN_STYLE=Automatic","archive"`)
    expect(readFileSync(join(mac.home, "export-options.plist"), "utf8")).toContain(
      `<string>${TEAM}</string>`
    )
    expect(readFileSync(join(mac.home, "codesign.log"), "utf8")).toContain(
      `certificate leaf[subject.OU] = \\"${TEAM}\\"`
    )
    expect(readdirSync(mac.builds)).toEqual([`${buildId}.ipa`])

    const place = `/v1/ios/builds/${buildId}?sessionId=${mac.chat.id}`
    const tap = () => jsonRequest(mac.server, place, { method: "POST" })
    expect((await tap()).status).toBe(404)
    expect(await mac.ios("distribute", { buildId })).toMatchObject({ outcome: "ready" })
    expect(await mac.get(place)).toEqual({})
    expect(await cardsIn(mac, mac.chat.id)).toEqual([
      expect.objectContaining({
        buildId,
        title: "Example",
        version: "42",
        marketingVersion: "1.2",
        iconPNGBase64: expect.any(String)
      })
    ])

    expect(await tap()).toEqual({
      status: 500,
      body: { error: "Connect this Mac to Codevisor Cloud." }
    })
    const parts: Array<Uint8Array> = []
    const releases: Array<Record<string, unknown>> = []
    const release = (body: Record<string, unknown>) => {
      releases.push(body)
      return { value: { id: RELEASE } }
    }
    const keeper: AnswerCloud = ({ method, path, body }) => {
      if (method === "GET" && path === RELEASES) return { value: { available: true } }
      if (method === "POST" && path === RELEASES) return release(body)
      if (method !== "PUT" || !path.startsWith(`${RELEASES}/${RELEASE}/`)) return undefined
      parts[Number(path.split("/").at(-1))] = fromBase64Url(String(body["bytes"]))
      return { value: { expiresAt: Date.now() + 60_000 } }
    }
    const archive = readFileSync(join(mac.builds, `${buildId}.ipa`))
    const { cloud } = await joinCloud(mac, [keeper])
    const [first, second] = await Promise.all([tap(), tap()])
    expect(first.body).toEqual(second.body)
    expect(releases).toHaveLength(1)
    const key =
      new RegExp(`^${cloud.url}/ios-install/([0-9a-f]{64})/install$`).exec(
        shaped<{ url: string }>(first.body).url
      )?.[1] ?? ""
    expect(releases[0]).toMatchObject({
      title: "Example",
      size: archive.length,
      digest: createHash("sha256").update(Buffer.from(key, "hex")).digest("hex")
    })
    const cipher = new ChannelCipher(Buffer.from(key, "hex"))
    const opened = parts.map((part, index) =>
      cipher.open(RELEASE, "opener-to-responder", index, part)
    )
    expect(Buffer.concat(opened).equals(archive)).toBe(true)
    expect(await mac.get(place)).toEqual(first.body)
    expect(readdirSync(mac.builds)).toEqual([])
    expect(
      (await jsonRequest(mac.server, `/v1/ios/builds/${buildId}?sessionId=other`)).status
    ).toBe(404)
  })

  it("shows an agent's build in the chat that started it, and nowhere else", async () => {
    const mac = await openMac()
    const { body } = await mac.post("/v1/sessions", {
      projectId: "tools-project",
      harnessId: "codex",
      title: "Builder",
      createdByAgentId: mac.chat.id
    })
    const agent = decode(SessionSummary)(body)
    const buildId = await buildIn(mac, agent.id)

    const ios = await mac.iosOf(mac.chat.id)
    await ios("distribute", { buildId })
    await ios("distribute", { buildId })
    expect(await cardsIn(mac, mac.chat.id)).toEqual([
      expect.objectContaining({ buildId, sessionId: agent.id, machineId: "server-a" })
    ])
    expect(await cardsIn(mac, agent.id)).toEqual([])

    const stranger = await mac.iosOf((await mac.newChat("Somebody else")).id)
    await expect(stranger("distribute", { buildId })).rejects.toThrow("unavailable or expired")
  })

  it("shows a build from an agent on another Mac", async () => {
    const mac = await openMac()
    const { cloud } = await joinCloud(mac, [])
    const laptop = await joinedMachine(cloud, "Laptop", {
      id: "machine-laptop",
      project: "laptop-project"
    })
    const bot = await laptop.newChat("Ask for a build")
    const tools = await laptop.toolsOf(bot.id)
    const onMac = async (code: string) =>
      shaped<Record<string, unknown>>((await tools.result(`async () => ${code}`)).result)
    const { agentId } = await vi.waitFor(
      () =>
        onMac(
          `agents.start({ project: "tools-project", harness: "codex", title: "Builder", checkout: "project", prompt: "Build it", machine: "server-a" })`
        ),
      PATIENCE
    )
    const buildId = await buildIn(mac, String(agentId))

    expect(
      await onMac(`ios.distribute({ buildId: "${buildId}", machine: "server-a" })`)
    ).toMatchObject({ outcome: "ready" })
    expect(await cardsIn(laptop, bot.id)).toEqual([
      expect.objectContaining({ buildId, sessionId: agentId, machineId: "server-a" })
    ])
  })

  it("explains what stops a build", async () => {
    const mac = await openMac({ archiveError: `noise\nerror: No profiles for ${UDID}` })
    await expect(mac.ios("build")).rejects.toThrow("Run ios.request_setup for this checkout first.")
    await expect(mac.setUp({ scheme: "-exportArchive" })).rejects.toThrow(
      "Choose a valid Xcode scheme."
    )
    await expect(mac.setUp({ project: "../" })).rejects.toThrow(
      "Choose an Xcode project or workspace"
    )
    await expect(mac.setUp({ teamId: "B123456789" })).rejects.toThrow(
      "Set up this Apple Developer team"
    )
    await expect(mac.setUp({ deviceId: "unknown" })).rejects.toThrow("Pair the iPhone with Xcode")
    await mac.setUp()
    await expect(mac.ios("build")).rejects.toThrow("error: No profiles for iPhone")
    await mac.put("/v1/feature-flags/iosDistribution", { enabled: false })
    await expect(mac.ios("devices")).rejects.toThrow()
  })

  it("refuses a package signed for something else", async () => {
    const mac = await openMac({}, { ProvisionedDevices: ["another-phone"] })
    await mac.setUp()
    await expect(mac.ios("build")).rejects.toThrow(
      "Register this iPhone with the selected Apple Developer team"
    )
  })
})
