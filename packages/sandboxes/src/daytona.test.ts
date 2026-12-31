import { spawn } from "node:child_process"
import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { fakeDaytona, linuxRequest, ok, spec, tagged } from "./daytona-test-support.js"
import {
  DAYTONA_DEFINITION,
  DAYTONA_SETUP_COMMANDS,
  daytonaAdapter,
  makeDaytonaProvider,
  type DaytonaClient,
  type DaytonaCredentials
} from "./daytona.js"
import { readAccountValues, readProfileOptions } from "./options.js"
import type { ExecRequest, ExecResult } from "./provider.js"

const recordingProgress = () => {
  const lines: string[] = []
  const progress = {
    stage: () => {},
    log: (line: string) => {
      lines.push(line)
    },
    output: () => {}
  }
  return { progress, lines }
}

describe("Daytona provider", () => {
  it("builds the image with Codevisor's packages, sized and labelled, and never auto-stops", async () => {
    const { client, calls } = fakeDaytona()
    const provider = makeDaytonaProvider(client)
    const { progress, lines } = recordingProgress()

    const created = await provider.create(
      { ...spec, linuxServerVersion: "0.1.121-alpha.3139" },
      readProfileOptions(DAYTONA_DEFINITION, {}),
      progress
    )

    expect(created).toMatchObject({ providerMachineId: "sb-1", platform: "linux" })
    expect(created).not.toHaveProperty("notes")
    expect(calls).toEqual([
      {
        create: {
          ...linuxRequest,
          source: {
            kind: "image",
            image: "debian:bookworm-slim",
            setupCommands: [
              ...DAYTONA_SETUP_COMMANDS,
              expect.stringContaining("CODEVISOR_VERSION='0.1.121-alpha.3139'")
            ],
            resources: { cpu: 2, memory: 4, disk: 10 }
          }
        }
      }
    ])
    expect(DAYTONA_SETUP_COMMANDS[0]).toContain("curl ca-certificates git sudo")
    expect(lines).toEqual(["Building image"])
  })

  it("uses Windows VM sizes without Linux resources and preserves the PowerShell input across reconnects", async () => {
    const { client, calls } = fakeDaytona()
    const options = readProfileOptions(DAYTONA_DEFINITION, {
      platform: "win32",
      cpu: 16,
      snapshot: "debian",
      macImage: "base-macos"
    })
    expect(options).toEqual({ platform: "win32", windowsSize: "windows-medium", pauseAfter: "30" })
    const created = await makeDaytonaProvider(client).create(spec, options)
    expect(created).toEqual({ providerMachineId: "sb-1", platform: "win32" })
    const command = {
      shell: "powershell" as const,
      script: "[Console]::In.ReadToEnd()",
      stdin: "hello"
    }
    await makeDaytonaProvider(client).exec(created.providerMachineId, command)
    expect(calls).toEqual([
      {
        create: { ...linuxRequest, source: { kind: "windows", snapshot: "windows-medium" } }
      },
      { windows: "sb-1", request: command, timeoutMs: 600000 }
    ])
  })

  it("explains a failed Windows agent check and keeps the sandbox ID for support", async () => {
    const { client } = fakeDaytona()
    const id = "00000000-1234-4000-8000-000000000001"
    const cause = new Error(
      `Sandbox ${id} failed to start with status: error, error reason: daemon not ready: tcp not ready`
    )
    const provider = makeDaytonaProvider({ ...client, create: () => Promise.reject(cause) })
    await expect(provider.create(spec, { platform: "win32" })).rejects.toMatchObject({
      message: expect.stringMatching(new RegExp(`Daytona.*Windows agent.*new sandbox.*${id}`)),
      cause
    })
  })

  it("preserves more specific startup diagnostics from Daytona", async () => {
    const { client } = fakeDaytona()
    const cause = new Error(
      "Sandbox sb-1 failed to start with status: error, error reason: daemon not ready: certificate expired"
    )
    const provider = makeDaytonaProvider({ ...client, create: () => Promise.reject(cause) })
    await expect(provider.create(spec, { platform: "win32" })).rejects.toBe(cause)
  })

  it("uses the custom Windows snapshot in place of a built-in size", async () => {
    const { client, calls } = fakeDaytona()
    const options = readProfileOptions(DAYTONA_DEFINITION, {
      platform: "win32",
      windowsSize: "windows-small",
      windowsSnapshot: " custom-vm "
    })
    await makeDaytonaProvider(client).create(spec, options)
    expect(calls).toEqual([
      {
        create: { ...linuxRequest, source: { kind: "windows", snapshot: "custom-vm" } }
      }
    ])
  })

  it("checks a Windows size against Windows capacity in the selected region before provisioning", async () => {
    const { client, calls } = fakeDaytona([], {
      limits: [
        { regionId: "us", sandboxClass: "windows", maxCpu: 1, maxMemoryGiB: 4, maxDiskGiB: 30 },
        { regionId: "us", sandboxClass: "container", maxCpu: 8, maxMemoryGiB: 32, maxDiskGiB: 60 },
        { regionId: "eu", sandboxClass: "windows", maxCpu: 4, maxMemoryGiB: 16, maxDiskGiB: 50 }
      ]
    })
    const options = { platform: "win32", windowsSize: "windows-medium" }
    const provider = makeDaytonaProvider(client, "us")

    expect(await provider.availability?.(options)).toContain("smaller Windows size")
    await expect(provider.create(spec, options)).rejects.toThrow("smaller Windows size")
    expect(await makeDaytonaProvider(client, "eu").availability?.(options)).toBeUndefined()
    expect(await makeDaytonaProvider(client, "au").availability?.(options)).toContain("region")
    expect(
      await daytonaAdapter(() => client).accountMaximums?.({ apiKey: "k", target: "us" })
    ).toEqual({ cpu: 8, memoryGiB: 32, diskGiB: 60 })
    expect(calls).toEqual([])
    await expect(
      provider.create(spec, { ...options, windowsSize: "windows-small" })
    ).resolves.toMatchObject({ platform: "win32" })
  })

  it("rejects a built-in Windows snapshot under a Linux profile without creating a VM", async () => {
    const { client, calls } = fakeDaytona()
    const options = readProfileOptions(DAYTONA_DEFINITION, { snapshot: "windows-medium" })

    await expect(makeDaytonaProvider(client).create(spec, options)).rejects.toThrow(
      "Select Windows"
    )
    expect(calls).toEqual([])
  })

  it("refuses resources above the account's limits, and leaves them to Daytona when it has none to give", () => {
    const limits = { cpu: 4, memoryGiB: 8, diskGiB: 10 }

    expect(() => readProfileOptions(DAYTONA_DEFINITION, { cpu: 6 }, limits)).toThrow(
      "CPUs must be between 1 and 4"
    )
    expect(() => readProfileOptions(DAYTONA_DEFINITION, { memoryGiB: 16 }, limits)).toThrow(
      "Memory must be between 1 and 8 GB"
    )
    expect(() => readProfileOptions(DAYTONA_DEFINITION, { diskGiB: 20 }, limits)).toThrow(
      "Disk must be between 1 and 10 GB"
    )
    expect(readProfileOptions(DAYTONA_DEFINITION, { memoryGiB: 16 })).toMatchObject({
      memoryGiB: 16
    })
  })

  it("maps sandbox states so stopped and archived ones resume and only dead ones are gone", async () => {
    const names = [
      "started",
      "creating",
      "stopping",
      "stopped",
      "archived",
      "paused",
      "destroyed",
      "destroying",
      "error",
      "build_failed",
      "hibernating"
    ]
    const sandboxes = [
      ...names.map((state) => ({ id: state, state, labels: {} })),
      { id: "stateless", labels: {} }
    ]
    const provider = makeDaytonaProvider(fakeDaytona(sandboxes).client)
    const ids = [...names, "stateless", "missing"]

    const states = await Promise.all(ids.map(async (id) => (await provider.status(id)).state))

    expect(Object.fromEntries(ids.map((id, index) => [id, states[index]]))).toEqual({
      started: "running",
      creating: "starting",
      stopping: "starting",
      stopped: "stopped",
      archived: "stopped",
      paused: "stopped",
      destroyed: "gone",
      destroying: "gone",
      error: "gone",
      build_failed: "gone",
      hibernating: "starting",
      stateless: "starting",
      missing: "gone"
    })
  })

  it("lists labelled sandboxes by owner, starts stopped ones and deletes them", async () => {
    const { client, calls } = fakeDaytona([
      { id: "sb-1", state: "started", labels: tagged },
      { id: "sb-2", state: "started", labels: { "codevisor-owner": "device-a" } }
    ])
    const provider = makeDaytonaProvider(client)

    const listed = await provider.list("device-a")
    await provider.resume?.("sb-1")
    await provider.destroy("sb-1")

    expect(listed).toEqual([
      { providerMachineId: "sb-1", tags: { owner: "device-a", machine: "m1" } }
    ])
    expect(calls).toEqual([
      { list: { "codevisor-owner": "device-a" } },
      { start: "sb-1" },
      { remove: "sb-1" }
    ])
  })

  it("pauses by stopping the sandbox and wakes by starting it again", async () => {
    const { client, calls } = fakeDaytona()
    const pausing = makeDaytonaProvider(client).pausing

    const paused = await pausing?.pause("sb-1")
    const woken = await pausing?.wake({ providerMachineId: "sb-1" }, spec, {})

    expect([paused, woken]).toEqual([{ providerMachineId: "sb-1" }, { providerMachineId: "sb-1" }])
    expect(calls).toEqual([{ stop: "sb-1" }, { start: "sb-1" }])
  })
})

describe("Daytona root command", () => {
  const scratch: string[] = []

  afterEach(async () => {
    await Promise.all(scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })))
  })

  const stubBin = async (uid: string): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "codevisor-daytona-"))
    scratch.push(dir)
    await stub(dir, "id", `echo ${uid}`)
    await stub(dir, "timeout", 'echo "timeout $1 $2 $3" >&2; shift 3; exec "$@"')
    await stub(dir, "sudo", 'echo "sudo $1" >&2; shift; exec "$@"')
    return dir
  }

  const runLocally = async (uid: string, request: ExecRequest) => {
    const bin = await stubBin(uid)
    const uploads: string[] = []
    const runs: Array<{ readonly command: string; readonly timeoutMs: number }> = []
    const local: DaytonaClient = {
      ...fakeDaytona().client,
      upload: (_sandboxId, path, content) => {
        uploads.push(path)
        scratch.push(path)
        return writeFile(path, content)
      },
      run: (_sandboxId, command, timeoutMs) => {
        runs.push({ command, timeoutMs })
        return Promise.resolve(ok)
      }
    }
    await makeDaytonaProvider(local).exec("sb-1", request)
    const result = await shell(runs.map((run) => run.command).join(""), bin)
    return { result, uploads, timeouts: runs.map((run) => run.timeoutMs) }
  }

  it("keeps the script's quoting, feeds stdin, returns its exit code and removes the stdin file", async () => {
    const { result, uploads, timeouts } = await runLocally("0", {
      script: `printf '%s|' "it's"; cat; exit 3`,
      stdin: "invite\n",
      timeoutMs: 1500
    })

    expect(result).toEqual({
      exitCode: 3,
      stdout: "it's|invite\n",
      stderr: "timeout -s KILL 2\n"
    })
    expect(timeouts).toEqual([1500])
    expect(uploads).toHaveLength(1)
    await expect(stat(uploads[0] ?? "")).rejects.toThrow("ENOENT")
  })

  it("runs a script without stdin through non-interactive sudo for a non-root user, with a 10 minute default timeout", async () => {
    const { result, uploads, timeouts } = await runLocally("1000", { script: "cat; echo hi" })

    expect(result).toEqual({
      exitCode: 0,
      stdout: "hi\n",
      stderr: "sudo -n\ntimeout -s KILL 600\n"
    })
    expect(timeouts).toEqual([600_000])
    expect(uploads).toEqual([])
  })
})

describe("Daytona adapter", () => {
  it("connects with the API key, the default API URL and an optional region", () => {
    const credentials: DaytonaCredentials[] = []
    const adapter = daytonaAdapter((given) => {
      credentials.push(given)
      return fakeDaytona().client
    })

    adapter.connect(readAccountValues(DAYTONA_DEFINITION, { apiKey: "key-1" }))
    adapter.connect({ apiKey: "key-2", apiUrl: "https://daytona.example/api", target: "eu" })
    adapter.connect({ apiKey: "key-3" })

    expect(credentials).toEqual([
      { apiKey: "key-1", apiUrl: "https://app.daytona.io/api" },
      { apiKey: "key-2", apiUrl: "https://daytona.example/api", target: "eu" },
      { apiKey: "key-3", apiUrl: "https://app.daytona.io/api" }
    ])
  })

  it.each([
    { identity: "dylan@851.sh", expected: { identity: "dylan@851.sh" } },
    { identity: undefined, expected: {} }
  ])("names the account by what Daytona reports: $identity", async ({ identity, expected }) => {
    const account = identity === undefined ? {} : { identity }
    const { client, calls } = fakeDaytona([], account)

    expect(await daytonaAdapter(() => client).verify?.({ apiKey: "key-1" })).toEqual(expected)
    expect(calls).toEqual([])
  })

  it("reads the per-sandbox limits of the account's region, or the tightest of every region without one", async () => {
    const us = { regionId: "us", maxCpu: 4, maxMemoryGiB: 8, maxDiskGiB: 10 }
    const eu = { regionId: "eu", maxCpu: 8, maxMemoryGiB: 16, maxDiskGiB: 20 }
    const adapter = daytonaAdapter(() => fakeDaytona([], { limits: [us, eu] }).client)

    expect(await adapter.accountMaximums?.({ apiKey: "k", target: "eu" })).toEqual({
      cpu: 8,
      memoryGiB: 16,
      diskGiB: 20
    })
    expect(await adapter.accountMaximums?.({ apiKey: "k" })).toEqual({
      cpu: 4,
      memoryGiB: 8,
      diskGiB: 10
    })
  })

  it("keeps Daytona's default limit for each size the account doesn't report, or can't be asked about", async () => {
    const raisedMemory = { regionId: "us", maxMemoryGiB: 12 }
    const unreadable = {
      ...fakeDaytona().client,
      sandboxLimits: () => Promise.reject(new Error("403"))
    }

    const partly = daytonaAdapter(() => fakeDaytona([], { limits: [raisedMemory] }).client)
    const never = daytonaAdapter(() => unreadable)

    expect(await partly.accountMaximums?.({ apiKey: "k" })).toEqual({
      cpu: 4,
      memoryGiB: 12,
      diskGiB: 10
    })
    expect(await never.accountMaximums?.({ apiKey: "k" })).toEqual({
      cpu: 4,
      memoryGiB: 8,
      diskGiB: 10
    })
  })
})

const stub = async (dir: string, name: string, body: string): Promise<void> => {
  const path = join(dir, name)
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
}

const shell = (command: string, bin: string): Promise<ExecResult> =>
  new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", ["-c", command], { env: { PATH: `${bin}:/usr/bin:/bin` } })
    const output = { stdout: "", stderr: "" }
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output.stdout += chunk
    })
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      output.stderr += chunk
    })
    child.on("error", reject)
    child.on("close", (code) => {
      resolve({ exitCode: code ?? -1, ...output })
    })
  })
