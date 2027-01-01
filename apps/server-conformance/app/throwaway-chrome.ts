import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, vi } from "vitest"

import { portOf } from "./reading.js"
import { windowsBrowsers, windowsProfile } from "./windows-browser.js"

const CHROMES =
  process.platform === "win32"
    ? windowsBrowsers()
    : [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium"
      ]
const FLAGS = [
  "--headless=new",
  ...(process.platform === "win32" ? ["--disable-background-networking", "--disable-sync"] : []),
  "--use-mock-keychain",
  "--password-store=basic",
  "--remote-debugging-port=0",
  "--no-first-run",
  "--no-default-browser-check",
  "--no-startup-window"
]
const PATIENCE = { timeout: 15_000, interval: 50 }

export const chromeProgram = CHROMES.find((path) => existsSync(path))

export const openThrowawayChrome = async (): Promise<string> => {
  const profile = mkdtempSync(join(tmpdir(), "cvs-chrome-"))
  const child = spawn(chromeProgram!, [...FLAGS, `--user-data-dir=${profile}`], {
    stdio: "ignore",
    env: process.platform === "win32" ? windowsProfile(profile) : process.env
  })
  const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()))
  onTestFinished(async () => {
    child.kill("SIGKILL")
    await ended
    await rm(profile, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 })
  })
  const [port, path] = await vi.waitFor(() => {
    const lines = readFileSync(join(profile, "DevToolsActivePort"), "utf8").trim().split(/\r?\n/)
    if (lines.length < 2) throw new Error("Chrome is still starting")
    return lines
  }, PATIENCE)
  return `ws://127.0.0.1:${port}${path}`
}

export const servePages = async (pages: Readonly<Record<string, string>>): Promise<string> => {
  const server = createServer((request, response) => {
    const page = pages[request.url ?? "/"]
    response.writeHead(page === undefined ? 404 : 200, { "content-type": "text/html" })
    response.end(page === undefined ? "" : `<!doctype html>${page}`)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => {
    server.closeAllConnections()
    server.close()
  })
  return `http://127.0.0.1:${portOf(server)}`
}
