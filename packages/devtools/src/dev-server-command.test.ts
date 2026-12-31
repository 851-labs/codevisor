import { existsSync } from "node:fs"
import { resolve } from "node:path"

import { expect, it } from "vitest"

import { bloodProgramsFor, devServerCommand } from "./dev-server-command.ts"

const repoRoot = resolve(import.meta.dirname, "../../..")

it("starts the Node server with the environment it was given", () => {
  const environment = { HOME: "/home/me" }

  expect(devServerCommand(repoRoot, environment)).toEqual({
    program: "node",
    entry: `${repoRoot}/apps/server/dist/main.js`,
    environment
  })
})

it("tells a Blood server where this checkout keeps what a release bundles", () => {
  const { program, environment } = devServerCommand(repoRoot, {
    CODEVISOR_BLOOD_SERVER: "/programs/codevisor-server-dev"
  })

  expect(program).toBe("/programs/codevisor-server-dev")
  expect(environment.CODEVISOR_BLOOD_RUNNER).toBe("/programs/codevisor-runner-dev")
  expect(existsSync(`${environment.CODEVISOR_PLUGINS_FOLDER}/popular.json`)).toBe(true)
  expect(existsSync(`${environment.CODEVISOR_TERMINAL_RESOURCES}`)).toBe(true)
  expect(existsSync(`${environment.CODEVISOR_VIDEO_TOOL}`)).toBe(true)
})

it("keeps a place that was set by hand", () => {
  const { environment } = devServerCommand(repoRoot, {
    CODEVISOR_BLOOD_SERVER: "/programs/codevisor-server",
    CODEVISOR_BLOOD_RUNNER: "/elsewhere/runner"
  })

  expect(environment.CODEVISOR_BLOOD_RUNNER).toBe("/elsewhere/runner")
})

it("names the Blood programs that new VMs get", () => {
  expect(bloodProgramsFor(repoRoot, {})).toBeUndefined()
  expect(
    bloodProgramsFor(repoRoot, { CODEVISOR_BLOOD_SERVER: "/programs/codevisor-server-dev" })
  ).toEqual({
    server: "/programs/codevisor-server-dev",
    runner: "/programs/codevisor-runner-dev"
  })
})
