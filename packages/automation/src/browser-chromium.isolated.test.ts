import { EventEmitter } from "node:events"

import { afterEach, expect, it, vi } from "vitest"

import { launchManagedBrowser } from "./browser-chromium.js"

const profile = vi.hoisted(() => ({
  running: false,
  read: vi.fn<() => string>(),
  kill: vi.fn()
}))
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>()
  return {
    ...fs,
    rmSync: vi.fn(),
    existsSync: (path: string) =>
      path.endsWith("DevToolsActivePort") ? profile.running : fs.existsSync(path),
    readFileSync: (path: string, encoding: "utf8") => {
      if (!path.endsWith("DevToolsActivePort")) return fs.readFileSync(path, encoding)
      if (!profile.running) throw Object.assign(new Error("File missing"), { code: "ENOENT" })
      return profile.read()
    }
  }
})
vi.mock("node:child_process", () => ({
  spawn: () => {
    profile.running = true
    return Object.assign(new EventEmitter(), { exitCode: null, kill: profile.kill })
  }
}))
vi.mock("./browser-cdp.js", () => ({
  delay: async () => {},
  CdpConnection: { connect: async (endpoint: string) => ({ endpoint }) }
}))

afterEach(() => {
  profile.running = false
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

it("connects after Chromium releases its Windows startup file", async () => {
  vi.stubEnv("CODEVISOR_BROWSER_HEADLESS", "0")
  profile.read.mockImplementationOnce(() => {
    throw Object.assign(new Error("File locked"), { code: "EBUSY" })
  })
  profile.read.mockReturnValue("49953\r\n/devtools/browser/example")
  const browser = await launchManagedBrowser("chrome.exe", "profile")
  expect(browser.connection).toEqual({ endpoint: "ws://127.0.0.1:49953/devtools/browser/example" })
})

it("stops the browser when its startup file is unreadable", async () => {
  profile.read.mockImplementation(() => {
    throw Object.assign(new Error("Cannot read profile"), { code: "EACCES" })
  })
  await expect(launchManagedBrowser("chrome.exe", "profile")).rejects.toThrow("Cannot read profile")
  expect(profile.kill).toHaveBeenCalledOnce()
})
