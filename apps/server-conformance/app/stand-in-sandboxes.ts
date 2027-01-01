import { execFileSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { makeSkillStore } from "@codevisor/skills"
import { makeBlobStore } from "@codevisor/sync"
import { onTestFinished, vi } from "vitest"

import { parsed, portOf, shaped } from "./reading.js"
import type { StandInCloud } from "./stand-in-cloud.js"
import { setForTest, temporaryHome } from "./stand-in-server.js"
import { startMachine } from "./tool-machine.js"

const LOOK_MS = 25

type Machine = Awaited<ReturnType<typeof startMachine>>

interface Asked {
  readonly name: string
  readonly invite: string
  readonly machineName: string
}

interface Container {
  readonly configuration: {
    readonly id: string
    readonly image: string
    readonly labels: Record<string, string>
  }
  readonly status: { readonly state: string }
}

export interface Guest extends Machine {
  readonly deviceId: string
  readonly container: string
  readonly machineName: string
}

export const ownSkills = () => {
  const folder = temporaryHome()
  return {
    skills: makeSkillStore({ dir: join(folder, "skills") }),
    syncBlobs: makeBlobStore(join(folder, "blobs"))
  }
}

export type StandInContainers = Awaited<ReturnType<typeof openContainers>>

export const openContainers = async (cloud: StandInCloud) => {
  const folder = join(temporaryHome(), "containers")
  const machines = join(folder, "machines")
  mkdirSync(machines, { recursive: true })
  const program = join(folder, "container")
  const script = fileURLToPath(new URL("stand-ins/container.mjs", import.meta.url))
  writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(program, 0o755)
  setForTest("STAND_IN_CONTAINERS", folder)
  setForTest("CODEVISOR_CONTAINER_PATH", program)
  setForTest("CODEVISOR_TART_PATH", emptyTart(folder))
  setForTest("CODEVISOR_DEV_INSTANCE_ID", "blood-tests")
  setForTest("CODEVISOR_DEV_CLOUD_URL", cloud.url)
  setForTest("CODEVISOR_DEV_EPHEMERAL_ARTIFACTS_URL", await serveArtifacts())

  const guests: Array<Guest> = []
  const refusals: Array<string> = []
  const seen = new Set<string>()
  const problems: Array<unknown> = []
  const place = (name: string, ending: string) => join(machines, `${name}.${ending}`)

  const admit = async ({ name, invite, machineName }: Asked): Promise<void> => {
    const refusal = refusals.shift()
    if (refusal !== undefined) {
      rmSync(place(name, "asked"))
      seen.delete(`${name}.asked`)
      return writeFileSync(place(name, "refused"), refusal)
    }
    const id = `guest-${guests.length + 1}`
    const machine = await startMachine({ id, project: `${id}-project`, services: ownSkills() })
    const joined = await machine.post("/v1/cloud/connect", { inviteCode: invite, machineName })
    const { deviceId } = shaped<{ deviceId: string }>(joined.body)
    await cloud.waitForLine(deviceId)
    guests.push({ ...machine, deviceId, container: name, machineName })
    writeFileSync(place(name, "joined"), machine.server.url)
  }

  const look = (): void => {
    for (const file of readdirSync(machines)) {
      if (!file.endsWith(".asked") || seen.has(file)) continue
      seen.add(file)
      admit(parsed<Asked>(readFileSync(join(machines, file), "utf8"))).catch((cause: unknown) =>
        problems.push(cause)
      )
    }
  }
  const looking = setInterval(look, LOOK_MS)
  onTestFinished(() => {
    clearInterval(looking)
    if (problems.length > 0) throw problems[0]
  })

  return {
    guests,
    program,
    command: (words: ReadonlyArray<string>) => {
      if (process.platform === "win32") return execFileSync(process.execPath, [script, ...words])
      return execFileSync(program, words)
    },
    refuseNext: (reason: string) => refusals.push(reason),
    calls: () => lines(join(folder, "calls")).map((line) => parsed<Array<string>>(line)),
    running: () =>
      readdirSync(machines)
        .filter((file) => file.endsWith(".json"))
        .map((file) => parsed<Container>(readFileSync(join(machines, file), "utf8"))),
    setState: (name: string, state: string) => {
      const known = parsed<Container>(readFileSync(place(name, "json"), "utf8"))
      writeFileSync(place(name, "json"), JSON.stringify({ ...known, status: { state } }))
    },
    lose: (name: string) => rmSync(place(name, "json")),
    wasStarted: (name: string) => existsSync(place(name, "started")),
    guest: (at = 0) =>
      vi.waitFor(
        () => {
          const guest = guests[at]
          if (guest === undefined) throw problems[0] ?? new Error(`No sandbox ${at + 1} yet`)
          return guest
        },
        { timeout: 20_000, interval: LOOK_MS }
      )
  }
}

const emptyTart = (folder: string): string => {
  const program = join(folder, "tart")
  writeFileSync(program, "#!/bin/sh\necho '[]'\n")
  chmodSync(program, 0o755)
  return program
}

const lines = (path: string): Array<string> =>
  existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []

const serveArtifacts = async (): Promise<string> => {
  const server = createServer((request, response) => {
    response.end(request.url?.endsWith(".sha256") ? "0".repeat(64) : "#!/bin/sh\nexit 0\n")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => void server.close())
  return `http://127.0.0.1:${portOf(server)}`
}
