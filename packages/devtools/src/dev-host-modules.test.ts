import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createServer, type RequestListener } from "node:http"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { waitForExit } from "./child-processes.ts"
import { colorFromHash } from "./color.ts"
import { makeCommandRunner } from "./commands.ts"
import { developmentAppProcessIDs, terminateExactDevelopmentApp } from "./dev-app.ts"
import {
  cloudWranglerEnvironment,
  prepareCloudSession,
  resolveCloudDevInstance,
  spawnCloudDev,
  wranglerVariables,
  type CloudDevStack
} from "./dev-cloud.ts"
import { createDevelopmentAppIcon, createDevelopmentBrowserExtensionIcons } from "./dev-icons.ts"
import { developmentLayout } from "./dev-layout.ts"
import { resolveDevelopmentSigning } from "./dev-signing.ts"

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

const scratch = async () => {
  const directory = await mkdtemp(join(tmpdir(), "codevisor-host-test-"))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  return directory
}

const listen = async (handler: RequestListener, host = "127.0.0.1"): Promise<number> => {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, host, resolve))
  cleanups.push(() => new Promise((resolve) => server.close(resolve)))
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("expected a TCP address")
  return address.port
}

const running = (child: ChildProcess) => {
  cleanups.push(async () => child.kill("SIGKILL"))
  return child
}

describe("makeCommandRunner", () => {
  it("captures output and reports failures with their exit", async () => {
    const runner = makeCommandRunner(process.cwd())
    expect(await runner.capture(process.execPath, ["-e", "process.stdout.write('hi')"])).toBe("hi")
    await expect(runner.capture(process.execPath, ["-e", "process.exit(4)"])).rejects.toThrow(
      /failed \(code 4\)/
    )
    await runner.run(process.execPath, ["-e", ""])
    await expect(runner.run(process.execPath, ["-e", "process.exit(5)"])).rejects.toThrow(
      /failed \(code 5\)/
    )
  })
})

describe("development icons", () => {
  it("tints the dev app icon with the instance color", async () => {
    const repoRoot = await scratch()
    const template = join(repoRoot, "apps/macos/Codevisor/Resources/AppIconDev.icon")
    await mkdir(join(template, "Assets"), { recursive: true })
    await writeFile(join(template, "icon.json"), JSON.stringify({ fill: "old" }))
    await writeFile(join(template, "Assets/icon-v2.svg"), "<svg/>")

    const generated = await createDevelopmentAppIcon(repoRoot, colorFromHash("00000000"), "ios")

    expect(generated).toBe(join(repoRoot, "apps/ios/Codevisor/Resources/AppIconDevGenerated.icon"))
    expect(JSON.parse(await readFile(join(generated, "icon.json"), "utf8")).fill).toEqual({
      "automatic-gradient": colorFromHash("00000000").composer
    })
    expect(await readFile(join(generated, "Assets/icon-v2.svg"), "utf8")).toBe("<svg/>")
  })

  it("converts the built app's icon into the browser extension iconset", async () => {
    const calls: Array<Array<string>> = []
    const layout = developmentLayout("/repo", {})
    const iconset = await createDevelopmentBrowserExtensionIcons({
      appName: "Codevisor (x)",
      derivedDataPath: "/dd",
      layout,
      run: async (command, args) => {
        calls.push([command, ...args])
      }
    })

    expect(iconset).toBe(join(layout.build.generated, "BrowserExtensionDev.iconset"))
    expect(calls).toEqual([
      [
        "iconutil",
        "--convert",
        "iconset",
        "--output",
        iconset,
        "/dd/Build/Products/Debug/Codevisor (x).app/Contents/Resources/AppIconDevGenerated.icns"
      ]
    ])
  })
})

const identities =
  '  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Apple Development: Test Person (ABCDE12345)"\n     1 valid identities found'
const certificate = (subject: string) =>
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      "/dev/null",
      "-days",
      "1",
      "-subj",
      subject
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }
  )

const noIdentities = "0 valid identities found"
const revoked =
  '  1) FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF "Apple Development: Gone Person (ZZZZZ99999)" (CSSMERR_TP_CERT_REVOKED)'

describe("resolveDevelopmentSigning", () => {
  it("prefers valid Apple Development signing over generating a local key", async () => {
    const pem = certificate("/CN=Apple Development: Test Person (ABCDE12345)/OU=TEAM123456")
    const signing = await resolveDevelopmentSigning(async (_command, args) => {
      if (args[0] === "find-identity") return `${revoked}\n${identities}`
      return pem
    })

    expect(signing).toEqual({
      signLocally: false,
      xcodeArguments: [
        "CODE_SIGN_IDENTITY=0123456789ABCDEF0123456789ABCDEF01234567",
        "DEVELOPMENT_TEAM=TEAM123456",
        "CODE_SIGN_STYLE=Manual",
        "PROVISIONING_PROFILE_SPECIFIER="
      ]
    })
  })

  it.each([noIdentities, revoked, identities])(
    "uses a local identity when Apple signing is unavailable (%s)",
    async (listing) => {
      const signing = await resolveDevelopmentSigning(async (_command, args) => {
        if (args[0] === "find-identity") return listing
        return certificate("/CN=No team")
      })
      expect(signing).toEqual({ xcodeArguments: ["CODE_SIGN_IDENTITY=-"], signLocally: true })
    }
  )

  it("skips Apple identity discovery for explicit signing modes", async () => {
    const capture = vi.fn(async () => identities)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    expect((await resolveDevelopmentSigning(capture, "local")).signLocally).toBe(true)
    expect(await resolveDevelopmentSigning(capture, "adhoc")).toEqual({
      xcodeArguments: ["CODE_SIGN_IDENTITY=-"],
      signLocally: false
    })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Accessibility"))
    expect(capture).not.toHaveBeenCalled()
  })

  it("rejects unknown signing modes before touching the keychain", async () => {
    const capture = vi.fn(async () => identities)
    await expect(resolveDevelopmentSigning(capture, "typo")).rejects.toThrow(
      "CODEVISOR_DEV_SIGNING"
    )
    expect(capture).not.toHaveBeenCalled()
  })
})

describe("terminateExactDevelopmentApp", () => {
  it("stops only the process whose whole command is the app executable", async () => {
    const directory = await scratch()
    const executable = join(directory, "Codevisor (test)")
    await symlink(process.execPath, executable)
    const keepAlive = ["-e", "setTimeout(() => {}, 60000)"]
    const exact = running(spawn(executable, keepAlive))
    const unrelated = running(spawn(process.execPath, keepAlive))
    await new Promise((resolve) => setTimeout(resolve, 200))

    terminateExactDevelopmentApp(`${executable} ${keepAlive.join(" ")}`)
    terminateExactDevelopmentApp(join(directory, "missing"))

    expect((await waitForExit(exact)).signal).toBe("SIGTERM")
    expect(unrelated.exitCode).toBeNull()
  })

  it("stops the app with the arguments the runner gives it, and no app beside it", async () => {
    const executable = join(await scratch(), "Codevisor (test)")
    const keepAlive = ["--eval", "setTimeout(() => {}, 60000)"]
    const app = running(spawn(process.execPath, keepAlive, { argv0: executable }))
    const beside = running(spawn(process.execPath, keepAlive, { argv0: `${executable} 2` }))
    await vi.waitFor(() => expect(developmentAppProcessIDs(executable)).toEqual([app.pid]), 5_000)

    terminateExactDevelopmentApp(executable)

    expect((await waitForExit(app)).signal).toBe("SIGTERM")
    expect(beside.exitCode).toBeNull()
  })
})

describe("cloud dev", () => {
  it("uses an explicit free cloud port and passes non-dev variables to wrangler", async () => {
    const repoRoot = await scratch()
    await mkdir(join(repoRoot, "apps/cloud"), { recursive: true })
    await writeFile(
      join(repoRoot, "apps/cloud/.dev.vars"),
      '# comment\nSECRET="value"\nCODEVISOR_DEV_SKIP=1\nbroken\n'
    )

    const cloud = await resolveCloudDevInstance({
      environment: { CODEVISOR_DEV_CLOUD_PORT: "47123" },
      instanceHash: "abcdef1234",
      layout: developmentLayout(repoRoot, {}),
      repoRoot
    })

    expect(cloud).toEqual({
      cloudExtraVariables: ["--var", "SECRET:value"],
      cloudPersistPath: join(repoRoot, "tmp/.wrangler"),
      cloudPort: 47123,
      cloudServerPort: expect.any(Number),
      hostedMcpPort: expect.any(Number),
      cloudUrl: "http://localhost:47123"
    })
    expect(cloud.cloudServerPort).not.toBe(cloud.cloudPort)
    expect(new Set([cloud.cloudPort, cloud.cloudServerPort, cloud.hostedMcpPort]).size).toBe(3)
    expect(cloudWranglerEnvironment({ A: "1" }).WRANGLER_BUILD_CONDITIONS).toContain(
      "@codevisor/source"
    )
  })

  it("keeps wrangler's trace store off unless somebody asks for it", () => {
    expect(cloudWranglerEnvironment({}).X_LOCAL_OBSERVABILITY).toBe("false")
    expect(cloudWranglerEnvironment({ X_LOCAL_OBSERVABILITY: "true" }).X_LOCAL_OBSERVABILITY).toBe(
      "true"
    )
  })

  it("refuses an explicit cloud port that's taken", async () => {
    const port = await listen(() => {}, "0.0.0.0")
    await expect(
      resolveCloudDevInstance({
        environment: { CODEVISOR_DEV_CLOUD_PORT: String(port) },
        instanceHash: "abcdef1234",
        layout: developmentLayout("/repo", {}),
        repoRoot: "/repo"
      })
    ).rejects.toThrow(/already in use/)
  })

  it("gives the Node cloud the same variables wrangler gets", () => {
    expect(
      wranglerVariables([
        "--var",
        "A:1",
        "--var",
        'RELAY_MAP:[{"url":"https://x"}]',
        "--ip",
        "0.0.0.0"
      ])
    ).toEqual({ A: "1", RELAY_MAP: '[{"url":"https://x"}]' })
    expect(wranglerVariables(["--var", "missing-separator", "--var"])).toEqual({})
  })

  it.each([
    {
      watch: true,
      server: "--enable-source-maps --watch-path=dist dist/server.mjs"
    },
    {
      watch: false,
      server: "--enable-source-maps dist/server.mjs"
    }
  ])(
    "starts the realtime Worker and the Node cloud, logging to a file (watch: $watch)",
    async ({ watch, server }) => {
      const repoRoot = await scratch()
      const bin = join(repoRoot, "bin")
      for (const directory of [
        bin,
        join(repoRoot, "apps/cloud"),
        join(repoRoot, "apps/mcp"),
        join(repoRoot, "apps/realtime")
      ])
        await mkdir(directory, { recursive: true })
      for (const command of ["bun", "node"]) {
        await writeFile(join(bin, command), `#!/bin/sh\necho "${command} $*"\nexec sleep 60\n`)
        await chmod(join(bin, command), 0o755)
      }
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`)
      const logFile = join(repoRoot, "cloud.log")
      const ports = { https: 1, quic: 2, router: 3, internal: 4, metrics: 5 }
      const relay = { name: "relay-1", host: "127.0.0.1", url: "https://127.0.0.1:1", ports }

      const stack = spawnCloudDev({
        cloud: {
          cloudExtraVariables: ["--var", "SECRET:value"],
          cloudPersistPath: join(repoRoot, "wrangler"),
          cloudPort: 41_001,
          cloudServerPort: 12_001,
          hostedMcpPort: 12_002,
          cloudUrl: "http://localhost:41001"
        },
        database: { connectionString: "postgres://db", stop: async () => {} },
        net: {
          relayHost: "127.0.0.1",
          relays: [relay],
          netRoot: repoRoot,
          caFile: join(repoRoot, "ca.pem"),
          authorizeToken: "relay-token"
        },
        listensBeyondLoopback: false,
        repoRoot,
        worktreeName: "test",
        watch,
        logFile
      })
      cleanups.push(async () => {
        stack.kill("SIGKILL")
        await stack.exited
      })
      const lines = async () => (await readFile(logFile, "utf8")).trim().split("\n")
      await vi.waitFor(async () => expect(await lines()).toHaveLength(2), 5_000)

      const log = await lines()
      expect(log).toContainEqual(expect.stringMatching(/^bun x wrangler dev --port 41001 /))
      expect(log.find((line) => line.startsWith("bun x wrangler"))).toContain(
        "--var SECRET:value --var RELAY_MAP:"
      )
      expect(log).toContain(`node ${server}`)
      expect(log.find((line) => line.startsWith("bun x wrangler"))).toContain(
        "--var FORWARD_MCP_TO:http://127.0.0.1:12002"
      )
      expect(stack.running()).toBe(true)

      const caller = connect(12_002, "127.0.0.1").on("error", () => {})
      cleanups.push(async () => void caller.destroy())
      await vi.waitFor(async () => expect(await lines()).toHaveLength(3), 5_000)
      expect((await lines()).filter((line) => line === `node ${server}`)).toHaveLength(2)
    }
  )

  it("hands the dev login token to the app once the cloud is healthy", async () => {
    const port = await listen((request, response) => {
      response.setHeader("content-type", "application/json")
      response.end(request.url === "/dev/login" ? JSON.stringify({ token: "dev-token" }) : "{}")
    })
    const sharedEnvironment: Record<string, string | undefined> = {}
    const cloudProcess = stackOf(running(spawn("/bin/sleep", ["60"])))

    await prepareCloudSession({
      cloudProcess,
      cloudUrl: `http://127.0.0.1:${port}`,
      sharedEnvironment
    })

    expect(sharedEnvironment.CODEVISOR_DEV_CLOUD_TOKEN).toBe("dev-token")
  })

  it("continues without a session when the cloud exits or login fails", async () => {
    const exited = spawn(process.execPath, ["-e", ""])
    await waitForExit(exited)
    const sharedEnvironment: Record<string, string | undefined> = {}
    await prepareCloudSession({
      cloudProcess: stackOf(exited),
      cloudUrl: "http://127.0.0.1:1",
      sharedEnvironment
    })

    const port = await listen((request, response) => {
      response.statusCode = request.url === "/.well-known/codevisor" ? 200 : 500
      response.end()
    })
    await prepareCloudSession({
      cloudProcess: stackOf(running(spawn("/bin/sleep", ["60"]))),
      cloudUrl: `http://127.0.0.1:${port}`,
      sharedEnvironment
    })

    expect(sharedEnvironment.CODEVISOR_DEV_CLOUD_TOKEN).toBeUndefined()
  })
})

const stackOf = (child: ChildProcess): CloudDevStack => ({
  exited: new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal }))),
  running: () => child.exitCode === null && child.signalCode === null,
  kill: (signal) => {
    child.kill(signal)
  }
})
