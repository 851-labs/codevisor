import { z } from "zod"

import { run } from "./processes.js"

const Releases = z.array(
  z.looseObject({
    Version: z.union([z.number(), z.string()]),
    ImageRef: z.string().optional(),
    Status: z.string().optional()
  })
)

const Machines = z.array(
  z.looseObject({
    id: z.string(),
    state: z.string(),
    config: z
      .looseObject({
        image: z.string().optional(),
        metadata: z.record(z.string(), z.string()).optional()
      })
      .optional(),
    checks: z.array(z.looseObject({ status: z.string() })).optional()
  })
)

type Machine = z.infer<typeof Machines>[number]

export const releaseImage = (releasesJson: string, version: string): string => {
  const release = Releases.parse(JSON.parse(releasesJson)).find(
    (entry) => String(entry.Version) === version
  )
  if (release === undefined) throw new Error(`Fly has no release ${version}`)
  if (release.ImageRef === undefined || release.ImageRef === "") {
    throw new Error(`Fly's release ${version} has no image to redeploy`)
  }
  return release.ImageRef
}

export const appMachines = (machinesJson: string): ReadonlyArray<Machine> =>
  Machines.parse(JSON.parse(machinesJson))
    .filter((machine) => machine.state !== "destroyed" && machine.state !== "destroying")
    .filter((machine) => (machine.config?.metadata?.["fly_process_group"] ?? "app") === "app")
    .toSorted((a, b) => a.id.localeCompare(b.id))

const healthy = (machine: Machine | undefined): boolean =>
  machine?.state === "started" &&
  (machine.checks ?? []).length > 0 &&
  (machine.checks ?? []).every((check) => check.status === "passing")

export type Flyctl = (args: ReadonlyArray<string>) => Promise<string>

export interface FlyRollback {
  readonly app: string
  readonly version: string
  readonly log: (line: string) => void
  readonly flyctl?: Flyctl
  readonly sleep?: (ms: number) => Promise<void>
  readonly healthTimeoutMs?: number
}

const HEALTH_POLL_MS = 2_000
const HEALTH_TIMEOUT_MS = 180_000

export const flyRollback = async (rollback: FlyRollback): Promise<void> => {
  const flyctl = rollback.flyctl ?? ((args) => run("flyctl", args))
  const sleep = rollback.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const { app, log } = rollback
  const image = releaseImage(
    await flyctl(["releases", "--app", app, "--image", "--json"]),
    rollback.version
  )
  const machines = appMachines(await flyctl(["machines", "list", "--app", app, "--json"]))
  log(`rolling ${app} back to release ${rollback.version} (${image}), one machine at a time`)

  const waitUntilHealthy = async (id: string): Promise<void> => {
    const deadline = (rollback.healthTimeoutMs ?? HEALTH_TIMEOUT_MS) / HEALTH_POLL_MS
    for (let attempt = 0; attempt <= deadline; attempt += 1) {
      const current = appMachines(await flyctl(["machines", "list", "--app", app, "--json"]))
      if (healthy(current.find((machine) => machine.id === id))) return
      await sleep(HEALTH_POLL_MS)
    }
    throw new Error(
      `${id} didn't pass its health checks on release ${rollback.version}; it stays cordoned and the rest of ${app} is untouched`
    )
  }

  for (const machine of machines) {
    if (machine.config?.image === image && healthy(machine)) {
      log(`${machine.id} already runs release ${rollback.version}`)
      continue
    }
    await flyctl(["machine", "cordon", machine.id, "--app", app])
    await flyctl(["machine", "update", machine.id, "--app", app, "--image", image, "--yes"])
    if (machine.state === "stopped") await flyctl(["machine", "start", machine.id, "--app", app])
    await waitUntilHealthy(machine.id)
    await flyctl(["machine", "uncordon", machine.id, "--app", app])
    log(`${machine.id} runs release ${rollback.version} and passes its health checks`)
  }
  log(`${app} runs release ${rollback.version}'s image again`)
}
