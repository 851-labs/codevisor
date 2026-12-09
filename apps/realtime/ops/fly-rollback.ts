import { writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { z } from "zod"

import { run } from "./processes.js"

const Releases = z.array(
  z.looseObject({
    Version: z.union([z.number(), z.string()]),
    ImageRef: z.string().optional(),
    Status: z.string().optional()
  })
)

const Machines = z.array(z.looseObject({ id: z.string(), state: z.string() }))

export const stoppedMachines = (machinesJson: string): ReadonlyArray<string> =>
  Machines.parse(JSON.parse(machinesJson))
    .filter((machine) => machine.state === "stopped")
    .map((machine) => machine.id)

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

export interface FlyRollback {
  readonly app: string
  readonly version: string
  readonly config: string
  readonly configBeside: string
  readonly env: Readonly<Record<string, string>>
  readonly log: (line: string) => void
}

export const flyRollback = async (rollback: FlyRollback): Promise<void> => {
  const releases = await run("flyctl", ["releases", "--app", rollback.app, "--image", "--json"])
  const image = releaseImage(releases, rollback.version)
  const config = join(dirname(rollback.configBeside), "fly.rollback.toml")
  writeFileSync(config, rollback.config)
  rollback.log(`redeploying ${rollback.app} release ${rollback.version} (${image})`)
  const env = Object.entries(rollback.env).flatMap(([name, value]) => ["--env", `${name}=${value}`])
  await run("flyctl", [
    "deploy",
    "--app",
    rollback.app,
    "--config",
    config,
    "--image",
    image,
    ...env
  ])
  const machines = await run("flyctl", ["machines", "list", "--app", rollback.app, "--json"])
  for (const machine of stoppedMachines(machines)) {
    await run("flyctl", ["machine", "start", machine, "--app", rollback.app])
    rollback.log(`started ${machine}, which a failed deploy had left stopped`)
  }
  rollback.log(`${rollback.app} runs release ${rollback.version}'s image again`)
}
