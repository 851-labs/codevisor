import { createRequire } from "node:module"
import { basename, dirname, join } from "node:path"

import type { BloodPrograms } from "./dev-server-archive.ts"

type Environment = Readonly<Record<string, string | undefined>>

export interface DevServerCommand {
  readonly program: string
  readonly entry: string
  readonly environment: Environment
}

export const devServerCommand = (repoRoot: string, environment: Environment): DevServerCommand => {
  const entry = join(repoRoot, "apps/server/dist/main.js")
  const program = environment.CODEVISOR_BLOOD_SERVER
  if (program === undefined) return { program: "node", entry, environment }

  return {
    program,
    entry,
    environment: { ...bloodServerPlaces(repoRoot, program), ...environment }
  }
}

export const bloodProgramsFor = (
  repoRoot: string,
  environment: Environment
): BloodPrograms | undefined => {
  const chosen = devServerCommand(repoRoot, environment).environment
  if (chosen.CODEVISOR_BLOOD_SERVER === undefined) return undefined
  if (chosen.CODEVISOR_BLOOD_RUNNER === undefined) return undefined

  return { server: chosen.CODEVISOR_BLOOD_SERVER, runner: chosen.CODEVISOR_BLOOD_RUNNER }
}

const bloodServerPlaces = (repoRoot: string, program: string): Environment => ({
  CODEVISOR_BLOOD_RUNNER: runnerNextTo(program),
  CODEVISOR_PLUGINS_FOLDER: join(repoRoot, "plugins"),
  CODEVISOR_TERMINAL_RESOURCES: join(repoRoot, "packages/terminal/resources"),
  CODEVISOR_VIDEO_TOOL: videoTool(repoRoot)
})

const runnerNextTo = (program: string): string =>
  join(dirname(program), basename(program).replace("server", "runner"))

const videoTool = (repoRoot: string): string => {
  const load = createRequire(join(repoRoot, "packages/files/package.json"))
  return load("ffmpeg-static")
}
