import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { describe, expect, it } from "vitest"

import { parsed, shaped, type JsonFields } from "./reading.js"
import { openMacApp } from "./stand-in-mac-app.js"
import { setForTest, startWithStandIns } from "./stand-in-server.js"

const udid = "8C2D33A1-7E5B-4F0A-9C3D-2B1E4F6A7D90"
const watch = "11111111-7E5B-4F0A-9C3D-2B1E4F6A7D90"
const older = "22222222-7E5B-4F0A-9C3D-2B1E4F6A7D90"
const ios = "com.apple.CoreSimulator.SimRuntime.iOS-27-0"
const old = "com.apple.CoreSimulator.SimRuntime.iOS-9-3"

const macIn = (home: string) => ({
  created: udid.toLowerCase(),
  list: {
    devicetypes: [
      { identifier: "phone", name: "iPhone 17", bundlePath: join(home, "phone.simdevicetype") },
      { identifier: "plain", name: "iPhone 16", bundlePath: join(home, "plain.simdevicetype") },
      {
        identifier: "screen",
        name: "Apple TV",
        productFamily: "Apple TV",
        bundlePath: join(home, "screen.simdevicetype")
      },
      { identifier: "wrist", name: "Watch", productFamily: "Apple Watch" }
    ],
    runtimes: [
      {
        identifier: ios,
        name: "iOS 27.0",
        version: "27.0",
        supportedDeviceTypes: [{ identifier: "phone" }]
      },
      { identifier: old, version: "9.3" },
      { identifier: "gone", isAvailable: false }
    ],
    devices: {
      [old]: [{ udid: older, name: "Phone 2", deviceTypeIdentifier: "a.b.Mystery" }],
      [ios]: [
        {
          udid: watch.toLowerCase(),
          name: "Wrist",
          state: "Shutdown",
          deviceTypeIdentifier: "wrist"
        },
        {
          udid,
          name: "Phone 10",
          state: "Booted",
          deviceTypeIdentifier: "phone",
          lastBootedAt: "2026-01-01"
        },
        { udid: "nonsense", name: "Bad" }
      ]
    }
  },
  ui: { appearance: "dark", content_size: "extra-Small", increase_contrast: "disabled" },
  device: {
    appearance: {
      liquidGlassOpacity: 0.4,
      colorFilter: { enabled: true, filterType: { name: "Grayscale" } },
      reduceMotion: { enabled: true },
      showBorders: false
    },
    voiceover: { enabled: true },
    audio: {
      volume: 60,
      audioOutputDevice: { systemDefault: {} },
      audioInputDevice: { device: { _0: "mic" } }
    },
    audioDevices: {
      outputDevices: [{ uid: "speakers", name: "Speakers", rate: 1 }],
      inputDevices: [{ uid: "mic", name: "Mic" }, { uid: "nameless" }]
    }
  }
})

const writeDeviceFromXcode26 = (home: string, name: string, profile: JsonFields): void => {
  const resources = join(home, `${name}.simdevicetype/Contents/Resources`)
  mkdirSync(resources, { recursive: true })
  writeFileSync(join(resources, "round.pdf"), "a mask")
  writeFileSync(join(resources, "profile.plist"), JSON.stringify(profile))
  writeFileSync(
    join(resources, "capabilities.plist"),
    JSON.stringify({ capabilities: { DeviceCornerRadius: 62 } })
  )
}
const writeDevicesFromXcode26 = (home: string): void => {
  writeDeviceFromXcode26(home, "plain", {
    mainScreenWidth: 1206,
    mainScreenHeight: 2622,
    mainScreenScale: 3,
    framebufferMask: "round"
  })
  writeDeviceFromXcode26(home, "screen", {
    mainScreenWidth: "3840",
    mainScreenHeight: "2160",
    mainScreenScale: 2
  })
}

const openMac = async (changed: Record<string, unknown> = {}) => {
  setForTest("BLOOD_SERVER_USES_DESKTOP", "1")
  const stand = await startWithStandIns(["xcrun"], {}, {}, (home) => {
    const tools = join(home, "Developer/usr/bin")
    mkdirSync(tools, { recursive: true })
    writeFileSync(join(tools, "simctl"), "#!/bin/sh\n")
    chmodSync(join(tools, "simctl"), 0o755)
    setForTest("DEVELOPER_DIR", join(home, "Developer"))
    const resources = join(home, "phone.simdevicetype/Contents/Resources")
    mkdirSync(resources, { recursive: true })
    writeFileSync(join(resources, "round.pdf"), "a mask")
    writeFileSync(
      join(resources, "profile.plist"),
      JSON.stringify({
        chromeIdentifier: "com.apple.dt.devicekit.chrome.phone11",
        supportedFeatures: { zoom: true, camera: "1", crown: false },
        supportedFeaturesConditionalOnRuntime: { zoom: true }
      })
    )
    writeFileSync(
      join(resources, "capabilities.plist"),
      JSON.stringify({
        capabilities: {
          displays: [
            {
              displayType: "integrated",
              width: 1206,
              height: 2622,
              scale: 3,
              cornerRadiusUL: 55,
              framebufferMaskIdentifier: "round",
              hasDigitizer: true
            },
            { displayType: "external", width: 1, height: 1 },
            { powerState: 1, width: 10.5, height: 20, deviceName: "cover" }
          ]
        }
      })
    )
    writeDevicesFromXcode26(home)
    writeFileSync(join(home, "mac.json"), JSON.stringify({ ...macIn(home), ...changed }))
  })
  await openMacApp(stand.data, () => ({}))
  const commands = (): ReadonlyArray<ReadonlyArray<string>> =>
    readFileSync(join(stand.home, "xcrun.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => parsed<ReadonlyArray<string>>(line))
      .map((words) =>
        words.map((word) => (word.includes("codevisor-simulator-") ? "<file>" : word))
      )
  const ask = async (path: string, request: RequestInit = {}) => {
    const { status, body } = await jsonRequest(stand.server, path, request)
    return { status, body: shaped<JsonFields>(body, {}) }
  }
  const get = (path: string) => ask(path)
  const post = (path: string, body: unknown) =>
    ask(path, { method: "POST", body: JSON.stringify(body) })
  return { ...stand, commands, get, post }
}

describe("simulators", () => {
  it("lists devices by family, name and newest version", async () => {
    const mac = await openMac()
    const { body, status } = await mac.get("/v1/simulators")
    expect(status).toBe(200)
    expect(body.devices).toEqual([
      {
        udid: older,
        name: "Phone 2",
        state: "Shutdown",
        runtime: { identifier: old, name: old, platform: "iOS", version: "9.3" },
        deviceType: { identifier: "a.b.Mystery", name: "Mystery", productFamily: "iPhone" }
      },
      {
        udid,
        name: "Phone 10",
        state: "Booted",
        runtime: { identifier: ios, name: "iOS 27.0", platform: "iOS", version: "27.0" },
        deviceType: { identifier: "phone", name: "iPhone 17", productFamily: "iPhone" },
        lastBootedAt: "2026-01-01"
      },
      expect.objectContaining({ udid: watch, name: "Wrist" })
    ])
    expect(body.runtimes).toHaveLength(2)
    expect(body.runtimes[0].deviceTypeIdentifiers).toEqual(["phone"])
    const info = await mac.get("/v1/info")
    expect(info.body.features).toEqual(
      expect.arrayContaining(["screen-sharing-v1", "simulator-v1"])
    )
  })

  it("describes a device's screens and features", async () => {
    const mac = await openMac()
    const { body } = await mac.get("/v1/simulators/device-type?identifier=phone")
    expect(body).toEqual({
      identifier: "phone",
      name: "iPhone 17",
      productFamily: "iPhone",
      features: ["camera", "zoom"],
      chromeIdentifier: "com.apple.dt.devicekit.chrome.phone11",
      displays: [
        {
          name: "primary",
          width: 1206,
          height: 2622,
          scale: 3,
          cornerRadii: [55, 0, 0, 0],
          mask: Buffer.from("a mask").toString("base64"),
          hasDigitizer: true
        },
        {
          name: "cover",
          width: 10.5,
          height: 20,
          scale: 1,
          cornerRadii: [0, 0, 0, 0],
          hasDigitizer: false
        }
      ]
    })
    expect((await mac.get("/v1/simulators/device-type?identifier=wrist")).status).toBe(404)
    expect((await mac.get("/v1/simulators/chrome?identifier=..%2Fetc")).status).toBe(400)
    expect((await mac.get("/v1/simulators/chrome?identifier=no-such-chrome")).status).toBe(404)
  })

  it("finds the only screen of a device in its profile", async () => {
    const mac = await openMac()
    const { body } = await mac.get("/v1/simulators/device-type?identifier=plain")
    expect(body.displays).toEqual([
      {
        name: "primary",
        width: 1206,
        height: 2622,
        scale: 3,
        cornerRadii: [62, 62, 62, 62],
        mask: Buffer.from("a mask").toString("base64"),
        hasDigitizer: true
      }
    ])
    const television = await mac.get("/v1/simulators/device-type?identifier=screen")
    expect(television.body.displays).toEqual([
      expect.objectContaining({ width: 3840, height: 2160, scale: 2, hasDigitizer: false })
    ])
  })

  it("starts, stops, makes, renames and removes devices", async () => {
    const mac = await openMac()
    expect((await mac.post("/v1/simulators/devices/action", { udid, action: "boot" })).status).toBe(
      200
    )
    expect(
      (
        await mac.post("/v1/simulators/devices/action", {
          udid: udid.toLowerCase(),
          action: "restart"
        })
      ).status
    ).toBe(200)
    expect(
      (await mac.post("/v1/simulators/devices/action", { udid: watch, action: "delete" })).status
    ).toBe(200)
    const made = await mac.post("/v1/simulators/devices", {
      name: "  New  ",
      deviceTypeIdentifier: "phone",
      runtimeIdentifier: ios
    })
    expect(made).toEqual({ status: 201, body: { udid } })
    expect((await mac.post("/v1/simulators/devices/rename", { udid, name: "Work" })).status).toBe(
      200
    )
    expect(mac.commands().filter((words) => words[1] !== "list")).toEqual([
      ["simctl", "shutdown", udid],
      ["simctl", "boot", udid],
      ["simctl", "delete", watch],
      ["simctl", "create", "New", "phone", ios],
      ["simctl", "rename", udid, "Work"]
    ])
    const refused = await mac.post("/v1/simulators/devices/rename", { udid, name: " " })
    expect(refused).toEqual({ status: 400, body: { error: "Choose a name for the simulator" } })
    const unknown = await mac.post("/v1/simulators/devices/action", {
      udid: watch.replaceAll("1", "3"),
      action: "boot"
    })
    expect(unknown).toEqual({ status: 404, body: { error: "Simulator not found" } })
  })

  it("reads and changes a device's settings", async () => {
    const mac = await openMac()
    const audio = {
      audioOutputs: [{ uid: "speakers", name: "Speakers" }],
      audioInputs: [{ uid: "mic", name: "Mic" }]
    }
    const settings = {
      appearance: "dark",
      contentSize: "extra-small",
      increaseContrast: false,
      liquidGlass: 0.4,
      colorFilter: "grayscale",
      reduceMotion: true,
      showBorders: false,
      voiceOver: true,
      volume: 60,
      audioOutput: "system",
      audioInput: "mic",
      ...audio
    }
    expect((await mac.get(`/v1/simulators/settings?udid=${udid}`)).body).toEqual({
      ...settings,
      location: "none"
    })
    const changed = await mac.post("/v1/simulators/settings", {
      udid,
      appearance: "light",
      increaseContrast: true,
      location: "city-run",
      liquidGlass: 0.256,
      colorFilter: "none",
      reduceMotion: false,
      voiceOver: false,
      volume: 41.6,
      audioOutput: "speakers",
      audioInput: "system"
    })
    expect(changed.body.location).toBe("city-run")
    const asked = mac.commands().map((words) => words.join(" "))
    expect(asked).toEqual(
      expect.arrayContaining([
        `simctl ui ${udid} appearance light`,
        `simctl ui ${udid} increase_contrast enabled`,
        `simctl location ${udid} run City Run`,
        `devicectl device settings appearance --device ${udid} --liquid-glass-opacity 0.26 --color-filter off --reduce-motion off --json-output <file>`,
        `devicectl device settings voiceover --device ${udid} --disable --json-output <file>`,
        `devicectl device settings audio --device ${udid} --volume 42 --output-device speakers --input-device systemDefault --json-output <file>`
      ])
    )
    const strange = await mac.post("/v1/simulators/settings", { udid, audioOutput: "mic" })
    expect(strange).toEqual({ status: 400, body: { error: "That audio device isn't on this Mac" } })
  })

  it("says why a device refuses a setting, without the numbers of Apple's tool", async () => {
    const mac = await openMac({ refuses: ["appearance"] })
    const change = { udid, colorFilter: "grayscale" }
    expect(await mac.post("/v1/simulators/settings", change)).toEqual({
      status: 502,
      body: { error: "Changing appearance is not supported on this device." }
    })
  })

  it("takes a screenshot and reports refusals", async () => {
    const mac = await openMac({ refuses: ["rename"] })
    const picture = await fetch(`${mac.server.url}/v1/simulators/screenshot?udid=${udid}`)
    expect(picture.headers.get("content-type")).toBe("image/png")
    expect(picture.headers.get("cache-control")).toBe("no-store")
    expect(await picture.text()).toBe("png bytes")
    expect(await mac.post("/v1/simulators/devices/rename", { udid, name: "Work" })).toEqual({
      status: 502,
      body: { error: "rename was refused" }
    })
    expect((await mac.get("/v1/simulators/device-type")).body.error).toBe("Missing identifier")
    expect((await mac.get("/v1/simulators/teleport")).body.error).toBe("Simulator route not found")
    const website = await fetch(`${mac.server.url}/v1/simulators`, {
      headers: { Origin: "https://example.com" }
    })
    expect(website.status).toBe(403)
  })

  it("needs the Codevisor app to be open", async () => {
    setForTest("BLOOD_SERVER_USES_DESKTOP", "1")
    const { server } = await startWithStandIns([])
    expect((await jsonRequest(server, "/v1/simulators")).status).toBe(501)
  })
})
