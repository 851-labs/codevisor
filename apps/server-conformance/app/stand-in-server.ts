import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  fakeHarnessAuth,
  fakeHarnessLifecycle
} from "@codevisor/server/src/routes/harness-auth-test-support.js"
import type {
  CodevisorServerServices,
  RunningCodevisorServer
} from "@codevisor/server/src/server-context-types.js"
import { makeServices, run, startWithApp } from "@codevisor/server/src/test-support.js"
import { onTestFinished } from "vitest"

import { removeSoon } from "./removing.js"
import { windowsEnvironment, windowsStandIn } from "./windows-stand-ins.js"

export interface StandInServer {
  readonly server: RunningCodevisorServer
  readonly startAgain: () => Promise<RunningCodevisorServer>
  readonly home: string
  readonly data: string
  readonly agents: Awaited<ReturnType<typeof makeServices>>["agents"]
}

export const temporaryHome = (parent = tmpdir()): string => {
  mkdirSync(parent, { recursive: true })
  const home = realpathSync(mkdtempSync(join(parent, "cvs-home-")))
  onTestFinished(() => removeSoon(home))
  return home
}

export const setForTest = (name: string, value: string): void => {
  const before = process.env[name]
  process.env[name] = value
  onTestFinished(() => {
    if (before === undefined) delete process.env[name]
    else process.env[name] = before
  })
}

export const clearForTest = (names: ReadonlyArray<string>): void => {
  for (const name of names) {
    setForTest(name, "")
    delete process.env[name]
  }
}

export const startWithStandIns = async (
  names: ReadonlyArray<string>,
  settings: Readonly<Record<string, unknown>> = {},
  signIns: Partial<CodevisorServerServices> = { auth: fakeHarnessAuth({}) },
  prepare: (home: string) => void = () => undefined,
  prepareData: (data: string) => void = () => undefined
): Promise<StandInServer> => {
  const home = homeWithStandIns(names, prepare)
  const { agents, services } = await makeServices("server-a")
  prepareData(dirname(services.attachments.root))
  const start = () =>
    startWithApp(
      { ...services, ...signIns, lifecycle: fakeHarnessLifecycle() },
      undefined,
      settings
    )
  const server = await start()
  const startAgain = async () => {
    await run(server.close)
    return start()
  }
  return { server, startAgain, home, data: dirname(services.attachments.root), agents }
}

export const homeWithStandIns = (
  names: ReadonlyArray<string>,
  prepare: (home: string) => void = () => undefined
): string => {
  const home = temporaryHome()
  prepare(home)
  const programs = join(home, ".local/bin")
  mkdirSync(programs, { recursive: true })
  if (process.platform === "win32") {
    for (const name of names)
      windowsStandIn(
        programs,
        name,
        new URL(`stand-ins/${name.toLowerCase()}.mjs`, import.meta.url)
      )
    for (const [key, value] of Object.entries(windowsEnvironment(home, programs)))
      setForTest(key, value)
    return home
  }
  for (const name of names) installStandIn(programs, name)
  setForTest("HOME", home)
  setForTest("SHELL", quietShell(home))
  setForTest("PATH", [programs, "/usr/bin", "/bin"].join(delimiter))
  return home
}

export const quietShell = (home: string): string => {
  const path = join(home, "shell")
  writeScript(
    path,
    'for last; do :; done\ncase "$last" in\n  *" update") exec /bin/sh -c "$last" ;;\n  *) exec /usr/bin/env ;;\nesac'
  )
  return path
}

const installStandIn = (folder: string, name: string): void => {
  const script = fileURLToPath(new URL(`stand-ins/${name.toLowerCase()}.mjs`, import.meta.url))
  writeScript(join(folder, name), `exec "${process.execPath}" "${script}" "$@"`)
}

const writeScript = (path: string, command: string): void => {
  writeFileSync(path, `#!/bin/sh\n${command}\n`)
  chmodSync(path, 0o755)
}
