import { describe, expect, it } from "vitest"

import { makeWorld, unit, systemCat, userCat, health, ok } from "./support-test-support.js"
import {
  DEFAULT_PORT,
  logFilePath,
  pidFilePath,
  resolvePort,
  restartCommand,
  startCommand,
  stopCommand
} from "./support.js"

const portFile = "/home/user/.codevisor/data/server-port.json"

describe("codevisor CLI support", () => {
  it("resolves the port from flag, env, unit, the port file, then default", async () => {
    const world = makeWorld({ exec: { [systemCat]: unit(50123) } })
    expect(await resolvePort(world.deps, 40000)).toBe(40000)

    const env = makeWorld({ env: { CODEVISOR_PORT: "40500" } })
    expect(await resolvePort(env.deps)).toBe(40500)

    const badEnv = makeWorld({
      env: { CODEVISOR_PORT: "not-a-port" },
      exec: { [systemCat]: unit(50123) }
    })
    expect(await resolvePort(badEnv.deps)).toBe(50123)

    const preDetected = makeWorld()
    expect(
      await resolvePort(preDetected.deps, undefined, {
        kind: "systemd-user",
        unitText: "--port 51000"
      })
    ).toBe(51000)

    const noUnitPort = makeWorld({
      exec: { [systemCat]: { code: 0, stdout: "ExecStart=serve", stderr: "" } }
    })
    expect(await resolvePort(noUnitPort.deps)).toBe(DEFAULT_PORT)

    const fellBack = makeWorld({ files: { [portFile]: '{"port":49364,"pid":7}' } })
    expect(await resolvePort(fellBack.deps)).toBe(49364)
    const damaged = makeWorld({ files: { [portFile]: "{" } })
    expect(await resolvePort(damaged.deps)).toBe(DEFAULT_PORT)

    expect(pidFilePath(world.deps)).toBe("/home/user/.codevisor/data/server.pid")
    expect(logFilePath(world.deps)).toBe("/home/user/.codevisor/logs/server.log")
  })

  it("starts via systemctl and waits for health", async () => {
    const world = makeWorld({
      exec: {
        [systemCat]: unit(50000),
        "systemctl start codevisor-server.service": { code: 0, stdout: "", stderr: "" }
      },
      http: { [health(50000)]: [undefined, ok] }
    })
    expect(await startCommand(world.deps)).toBe(0)
    expect(world.logs.at(-1)).toContain("running on port 50000")
  })

  it("reports systemctl failures with a sudo hint for system units", async () => {
    const world = makeWorld({
      exec: {
        [systemCat]: unit(50000),
        "systemctl start codevisor-server.service": { code: 4, stdout: "", stderr: "access denied" }
      }
    })
    expect(await startCommand(world.deps)).toBe(4)
    expect(world.errors).toContain("access denied")
    expect(world.errors.some((line) => line.includes("sudo codevisor start"))).toBe(true)

    const rootWorld = makeWorld({
      isRoot: true,
      exec: {
        [systemCat]: unit(50000),
        "systemctl start codevisor-server.service": { code: 4, stdout: "", stderr: "" }
      }
    })
    expect(await startCommand(rootWorld.deps)).toBe(4)
    expect(rootWorld.errors).toContain("systemctl start failed")
    expect(rootWorld.errors.some((line) => line.includes("sudo"))).toBe(false)
  })

  it("fails when a systemd start never becomes healthy", async () => {
    const world = makeWorld({
      exec: {
        [userCat]: unit(50001),
        "systemctl --user start codevisor-server.service": { code: 0, stdout: "", stderr: "" }
      }
    })
    expect(await startCommand(world.deps)).toBe(1)
    expect(world.errors.some((line) => line.includes("codevisor logs"))).toBe(true)
  })

  it("starts a detached server with a pidfile when there is no unit", async () => {
    const world = makeWorld({
      http: { [health(DEFAULT_PORT)]: [undefined, ok] },
      spawnPid: 777
    })
    expect(await startCommand(world.deps)).toBe(0)
    expect(world.spawned[0]?.args).toEqual([
      "serve",
      "--host",
      "0.0.0.0",
      "--auth",
      "token",
      "--db",
      "/home/user/.codevisor/data/codevisor-server.sqlite"
    ])
    expect(world.files.get("/home/user/.codevisor/data/server.pid")).toBe("777\n")
    expect(world.logs.at(-1)).toContain("pid 777")
  })

  it("allows a Windows VM to finish a slow first startup before reporting failure", async () => {
    const loading = { status: 200, body: { ok: false, database: "migrating" } }
    const world = makeWorld({
      http: {
        [health(DEFAULT_PORT)]: [undefined, ...Array.from({ length: 70 }, () => loading), ok]
      }
    })
    expect(await startCommand({ ...world.deps, platform: "win32" })).toBe(0)
    expect(world.spawned).toHaveLength(1)
    expect(world.errors).toEqual([])
  })

  it("follows a started server to the port it claimed, and passes a pinned port through", async () => {
    const world = makeWorld({ http: { [health(49365)]: [ok] }, spawnPid: 777 })
    const spawn = world.deps.spawnDetachedServer
    const deps = {
      ...world.deps,
      spawnDetachedServer: async (args: ReadonlyArray<string>, logPath: string) => {
        world.files.set(portFile, '{"port":49365,"pid":777}')
        return spawn(args, logPath)
      }
    }
    expect(await startCommand(deps)).toBe(0)
    expect(world.logs.at(-1)).toBe("Codevisor server is running on port 49365 (pid 777)")

    const pinned = makeWorld({
      http: { [health(6000)]: [undefined, ok] },
      env: { CODEVISOR_PORT: "6000" }
    })
    expect(await startCommand(pinned.deps)).toBe(0)
    expect(pinned.spawned[0]?.args.slice(3, 5)).toEqual(["--port", "6000"])
  })

  it("does not double-start: healthy server and half-dead process are surfaced", async () => {
    const healthy = makeWorld({ http: { [health(DEFAULT_PORT)]: [ok] } })
    expect(await startCommand(healthy.deps)).toBe(0)
    expect(healthy.logs.at(-1)).toContain("already running")
    expect(healthy.spawned).toHaveLength(0)

    const halfDead = makeWorld({
      files: { "/home/user/.codevisor/data/server.pid": "900\n" },
      alivePids: [900]
    })
    expect(await startCommand(halfDead.deps)).toBe(1)
    expect(halfDead.errors.some((line) => line.includes("codevisor stop"))).toBe(true)
  })

  it("waits for a booting server to finish starting before reporting it running", async () => {
    const booting = { status: 200, body: { ok: false, database: "migrating" } }
    const spawned = makeWorld({
      http: { [health(DEFAULT_PORT)]: [undefined, booting, ok] },
      spawnPid: 777
    })
    expect(await startCommand(spawned.deps)).toBe(0)
    expect(spawned.logs.at(-1)).toContain("pid 777")
    expect(spawned.httpCalls(health(DEFAULT_PORT))).toBe(3)

    const alreadyBooting = makeWorld({ http: { [health(DEFAULT_PORT)]: [booting, booting, ok] } })
    expect(await startCommand(alreadyBooting.deps)).toBe(0)
    expect(alreadyBooting.logs.at(-1)).toContain("already running")
    expect(alreadyBooting.spawned).toHaveLength(0)
    expect(alreadyBooting.httpCalls(health(DEFAULT_PORT))).toBe(3)

    const stuck = makeWorld({ http: { [health(DEFAULT_PORT)]: [booting] } })
    expect(await startCommand(stuck.deps)).toBe(1)
    expect(stuck.errors.some((line) => line.includes("did not finish starting"))).toBe(true)
    expect(stuck.spawned).toHaveLength(0)
  })

  it("fails when the spawned server never becomes healthy", async () => {
    const world = makeWorld({ files: { "/home/user/.codevisor/data/server.pid": "garbage" } })
    expect(await startCommand(world.deps)).toBe(1)
    expect(world.errors.some((line) => line.includes("server.log"))).toBe(true)
  })

  it("stops via systemctl for unit installs", async () => {
    const world = makeWorld({
      exec: {
        [systemCat]: unit(50000),
        "systemctl stop codevisor-server.service": { code: 0, stdout: "", stderr: "" }
      }
    })
    expect(await stopCommand(world.deps)).toBe(0)
    expect(world.execCalls).toContain("systemctl stop codevisor-server.service")
    expect(world.logs).not.toContain("Codevisor server is not running")
  })

  it("stops a pidfile server with SIGTERM and clears the pidfile", async () => {
    const world = makeWorld({
      files: { "/home/user/.codevisor/data/server.pid": "555\n" },
      alivePids: [555]
    })
    expect(await stopCommand(world.deps)).toBe(0)
    expect(world.signals).toEqual([{ pid: 555, signal: "SIGTERM" }])
    expect(world.files.has("/home/user/.codevisor/data/server.pid")).toBe(false)
  })

  it("reports a process that survives SIGTERM", async () => {
    const world = makeWorld({
      files: { "/home/user/.codevisor/data/server.pid": "556\n" },
      alivePids: [556],
      killStopsPid: false
    })
    expect(await stopCommand(world.deps)).toBe(1)
    expect(world.errors[0]).toContain("did not exit")
  })

  it("asks the Windows server to release the database before clearing its pidfile", async () => {
    const shutdown = `POST http://127.0.0.1:${DEFAULT_PORT}/v1/shutdown`
    const file = "/home/user/.codevisor/data/server.pid"
    const world = makeWorld({
      files: { [file]: "555\n" },
      http: {
        [health(DEFAULT_PORT)]: [{ status: 200, body: { processId: 555 } }],
        [shutdown]: [{ status: 202 }]
      }
    })
    const deps = {
      ...world.deps,
      platform: "win32" as const,
      processAlive: () => world.httpCalls(shutdown) === 0
    }
    expect(await stopCommand(deps)).toBe(0)
    expect(world.signals).toEqual([])
    expect(world.execCalls).toEqual([])
    expect(world.httpCalls(shutdown)).toBe(1)
    expect(world.files.has(file)).toBe(false)
  })

  it("leaves a different Windows process running when the pidfile is stale", async () => {
    const file = "/home/user/.codevisor/data/server.pid"
    const world = makeWorld({
      files: { [file]: "555\n" },
      alivePids: [555],
      http: { [health(DEFAULT_PORT)]: [{ status: 200, body: { processId: 666 } }] }
    })
    expect(await stopCommand({ ...world.deps, platform: "win32" })).toBe(1)
    expect(world.signals).toEqual([])
    expect(world.httpCalls(`POST http://127.0.0.1:${DEFAULT_PORT}/v1/shutdown`)).toBe(0)
    expect(world.files.has(file)).toBe(true)
  })

  it("falls back to POST /v1/shutdown for unmanaged healthy servers", async () => {
    const world = makeWorld({
      http: {
        [health(DEFAULT_PORT)]: [ok, ok, undefined],
        [`POST http://127.0.0.1:${DEFAULT_PORT}/v1/shutdown`]: [{ status: 202, body: { ok: true } }]
      }
    })
    const shutdown = `POST http://127.0.0.1:${DEFAULT_PORT}/v1/shutdown`
    expect(await stopCommand(world.deps)).toBe(0)
    expect(world.logs.at(-1)).toBe("Codevisor server stopped")
    expect(world.httpCalls(shutdown)).toBe(1)

    const stubborn = makeWorld({ http: { [health(DEFAULT_PORT)]: [ok] } })
    expect(await stopCommand(stubborn.deps)).toBe(1)
    expect(stubborn.errors[0]).toContain("still answering")
    expect(stubborn.httpCalls(shutdown)).toBe(1)

    const notRunning = makeWorld()
    expect(await stopCommand(notRunning.deps)).toBe(0)
    expect(notRunning.logs.at(-1)).toBe("Codevisor server is not running")
    expect(notRunning.httpCalls(shutdown)).toBe(0)
  })

  it("restarts via systemctl and reports health", async () => {
    const world = makeWorld({
      exec: {
        [systemCat]: unit(50000),
        "systemctl restart codevisor-server.service": { code: 0, stdout: "", stderr: "" }
      },
      http: { [health(50000)]: [ok] }
    })
    expect(await restartCommand(world.deps)).toBe(0)

    const failing = makeWorld({
      exec: {
        [systemCat]: unit(50000),
        "systemctl restart codevisor-server.service": { code: 5, stdout: "", stderr: "boom" }
      }
    })
    expect(await restartCommand(failing.deps)).toBe(5)

    const unhealthy = makeWorld({
      exec: {
        [systemCat]: unit(50000),
        "systemctl restart codevisor-server.service": { code: 0, stdout: "", stderr: "" }
      }
    })
    expect(await restartCommand(unhealthy.deps)).toBe(1)
  })
})
