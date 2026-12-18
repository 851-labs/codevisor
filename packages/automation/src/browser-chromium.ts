import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import { CdpConnection, delay } from "./browser-cdp.js"
import { windowsBrowserPaths, windowsBrowserRunning } from "./browser-windows.js"
import { isRecord } from "./unknown-values.js"

const systemChromeCandidates = (taskHome: string | undefined): Array<string> => {
  if (process.platform === "darwin")
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      ...(taskHome === undefined
        ? []
        : [join(taskHome, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome")])
    ]
  if (process.platform === "linux")
    return [
      "/usr/bin/google-chrome-stable",
      "/usr/bin/google-chrome",
      "/usr/bin/chromium-browser",
      "/usr/bin/chromium",
      "/snap/bin/chromium"
    ]
  if (process.platform === "win32") return windowsBrowserPaths(process.env)
  return []
}

const downloadedChromiumCandidates = (root: string): Array<string> => {
  if (process.platform === "darwin")
    return [
      join(
        root,
        "chrome-mac-arm64",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing"
      ),
      join(
        root,
        "chrome-mac-x64",
        "Google Chrome for Testing.app",
        "Contents",
        "MacOS",
        "Google Chrome for Testing"
      ),
      join(root, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium")
    ]
  if (process.platform === "linux")
    return [join(root, "chrome-linux64", "chrome"), join(root, "chrome-linux", "chrome")]
  if (process.platform === "win32")
    return [join(root, "chrome-win64", "chrome.exe"), join(root, "chrome-win", "chrome.exe")]
  return []
}

export const systemChromePath = (): string | undefined => {
  const taskHome = process.env.HOME
  const candidates = systemChromeCandidates(taskHome)
  return candidates.find(existsSync)
}

export const downloadedChromiumPath = (browsersDir: string): string | undefined => {
  if (!existsSync(browsersDir)) return undefined
  const roots = readdirSync(browsersDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("chromium-"))
    .map((entry) => join(browsersDir, entry.name))
    .toSorted()
    .toReversed()
  for (const root of roots) {
    const candidates = downloadedChromiumCandidates(root)
    const executable = candidates.find(existsSync)
    if (executable !== undefined) return executable
  }
  return undefined
}

export const chromiumBackend = (browsersDir: string): string => {
  if (systemChromePath() !== undefined) return "systemChrome"
  if (downloadedChromiumPath(browsersDir) !== undefined) return "downloadedChromium"
  return "missing"
}

export const chromiumInstalled = (browsersDir: string): boolean =>
  chromiumBackend(browsersDir) !== "missing"

export const runBrowserInstaller = async (browsersDir: string): Promise<void> => {
  const require = createRequire(import.meta.url)
  const packageJson = require.resolve("playwright/package.json")
  const cli = join(dirname(packageJson), "cli.js")
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "install", "chromium", "--no-shell"], {
      windowsHide: true,
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersDir },
      stdio: ["ignore", "inherit", "inherit"]
    })
    child.once("error", reject)
    child.once("exit", (code) => {
      if (code === 0) resolve()
      else reject(new Error(`Chromium installer exited with ${code}`))
    })
  })
}

const connectExistingProfile = async (profileDir: string): Promise<CdpConnection | undefined> => {
  let contents: string
  try {
    contents = readFileSync(join(profileDir, "DevToolsActivePort"), "utf8")
  } catch (cause) {
    if (isRecord(cause) && (cause.code === "ENOENT" || cause.code === "EBUSY")) return undefined
    throw cause
  }
  const [port, path] = contents.trim().split(/\r?\n/)
  if (!port || !path) return undefined
  return CdpConnection.connect(`ws://127.0.0.1:${port}${path}`).catch(() => undefined)
}

export interface ManagedBrowserLaunchEnvironment {
  readonly platform: NodeJS.Platform
  readonly uid: number | undefined
  readonly containerized: boolean
}

export const managedBrowserSandboxArguments = (
  environment: ManagedBrowserLaunchEnvironment
): ReadonlyArray<string> =>
  environment.platform === "linux" && (environment.uid === 0 || environment.containerized)
    ? ["--no-sandbox"]
    : []

const linuxContainerRuntime = (): boolean => {
  if (process.platform !== "linux") return false
  if (process.env.CODEVISOR_BROWSER_NO_SANDBOX === "1") return true
  if (existsSync("/.dockerenv") || existsSync("/run/.containerenv")) return true
  const indicators: ReadonlyArray<readonly [string, RegExp]> = [
    ["/proc/1/cgroup", /(?:docker|containerd|kubepods|podman|lxc)/i],
    ["/proc/cmdline", /(?:^|\s)init=\/sbin\/vminitd(?:\s|$)/]
  ]
  return indicators.some(([path, pattern]) => {
    try {
      return pattern.test(readFileSync(path, "utf8"))
    } catch {
      return false
    }
  })
}

export const managedBrowserStartupTimeoutMs = 90_000

const launchedProfiles = new Set<string>()

interface LaunchedBrowser {
  readonly connection: CdpConnection
  readonly processHandle: ChildProcess
}

const managedUserAgents = new Map<string, string>()

export const headedUserAgent = (version: {
  readonly product: string
  readonly userAgent: string
}): string | undefined => {
  if (version.userAgent.includes("HeadlessChrome/"))
    return version.userAgent.replace("HeadlessChrome/", "Chrome/")
  const product = /\/(\d+)\./.exec(version.product)?.[1]
  const reported = /Chrome\/(\d+)\./.exec(version.userAgent)?.[1]
  return product === reported ? version.userAgent : undefined
}

const stopLaunchedBrowser = async ({ connection, processHandle }: LaunchedBrowser) => {
  const exited = new Promise<void>((resolve) => {
    if (processHandle.exitCode !== null || processHandle.signalCode !== null) return resolve()
    const kill = setTimeout(() => processHandle.kill("SIGKILL"), 2_000)
    processHandle.once("exit", () => {
      clearTimeout(kill)
      resolve()
    })
  })
  await connection.send("Browser.close").catch(() => processHandle.kill("SIGTERM"))
  await exited
  await connection.close().catch(() => undefined)
}

const closeInheritedBrowser = async (connection: CdpConnection) => {
  await connection.sendOnce("Browser.close", {}, undefined, 5_000).catch(() => undefined)
  const deadline = Date.now() + 5_000
  while (!connection.closed && Date.now() < deadline) await delay(100)
  await connection.close().catch(() => undefined)
}

export const managedViewport = { width: 1440, height: 900 } as const
const managedWindowChromeHeight = 87
const managedWindowSize = `${managedViewport.width},${managedViewport.height + managedWindowChromeHeight}`

const startManagedBrowser = async (
  executablePath: string,
  profileDir: string,
  headless: boolean,
  userAgent: string | undefined
): Promise<LaunchedBrowser> => {
  rmSync(join(profileDir, "DevToolsActivePort"), { force: true })
  launchedProfiles.add(profileDir)
  const processHandle = spawn(
    executablePath,
    [
      `--user-data-dir=${profileDir}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--enable-features=WebMCP,WebMCPTesting",
      "--disable-blink-features=AutomationControlled",
      ...managedBrowserSandboxArguments({
        platform: process.platform,
        uid: process.getuid?.(),
        containerized: linuxContainerRuntime()
      }),
      ...(headless ? ["--headless=new", `--window-size=${managedWindowSize}`] : []),
      ...(userAgent === undefined ? [] : [`--user-agent=${userAgent}`]),
      "--no-startup-window"
    ],
    { windowsHide: true, stdio: "ignore" }
  )
  let launchError: Error | undefined
  processHandle.once("error", (cause) => {
    launchError = cause
  })
  const deadline = performance.now() + managedBrowserStartupTimeoutMs
  try {
    while (performance.now() < deadline) {
      if (launchError !== undefined) throw launchError
      if (processHandle.exitCode !== null || processHandle.signalCode) {
        throw new Error(
          `Chromium exited during startup with ${processHandle.exitCode ?? processHandle.signalCode}`
        )
      }
      const connection = await connectExistingProfile(profileDir)
      if (connection) return { connection, processHandle }
      await delay(100)
    }
    throw new Error("Timed out waiting for Chromium's debugging endpoint")
  } catch (cause) {
    launchedProfiles.delete(profileDir)
    if (processHandle.exitCode === null && !processHandle.signalCode) processHandle.kill("SIGTERM")
    throw cause
  }
}

export const launchManagedBrowser = async (
  executablePath: string,
  profileDir: string
): Promise<{
  connection: CdpConnection
  processHandle?: ChildProcess
}> => {
  const existing = await connectExistingProfile(profileDir)
  if (existing !== undefined) {
    if (launchedProfiles.has(profileDir)) return { connection: existing }
    await closeInheritedBrowser(existing)
  }
  if (!managedBrowserHeadless(process.env))
    return startManagedBrowser(executablePath, profileDir, false, undefined)
  for (let attempt = 0; ; attempt += 1) {
    const userAgent = managedUserAgents.get(executablePath)
    const launched = await startManagedBrowser(executablePath, profileDir, true, userAgent)
    const version = await launched.connection
      .send<{ product: string; userAgent: string }>("Browser.getVersion")
      .catch(() => undefined)
    const wanted = version === undefined ? undefined : headedUserAgent(version)
    if (version === undefined || wanted === version.userAgent || attempt === 2) return launched
    if (wanted === undefined) managedUserAgents.delete(executablePath)
    else managedUserAgents.set(executablePath, wanted)
    await stopLaunchedBrowser(launched)
  }
}

export const userChromiumIsRunning = (): boolean => {
  if (process.env.CODEVISOR_BROWSER_CDP_URL !== undefined) return true
  if (process.platform === "win32") return windowsBrowserRunning()
  if (process.platform !== "darwin" && process.platform !== "linux") return false
  const names =
    process.platform === "darwin"
      ? ["Google Chrome", "Chromium", "Brave Browser", "Microsoft Edge"]
      : ["google-chrome", "chromium", "chromium-browser", "brave-browser", "microsoft-edge"]
  return names.some((name) => spawnSync("pgrep", ["-x", name], { stdio: "ignore" }).status === 0)
}

export const managedBrowserHeadless = (env: NodeJS.ProcessEnv): boolean =>
  env.CODEVISOR_BROWSER_HEADLESS !== "0"
