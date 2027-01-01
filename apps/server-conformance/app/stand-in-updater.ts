import { chmodSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { text } from "node:stream/consumers"
import { fileURLToPath } from "node:url"

import { parsed, portOf } from "./reading.js"
import { windowsStandIn } from "./windows-stand-ins.js"

const NAME = "codevisor-update"
const SCRIPT = new URL("stand-ins/updater.mjs", import.meta.url)

export interface Asked {
  readonly what: string
  readonly given: Readonly<Record<string, unknown>>
}

export interface StandInUpdater {
  readonly settings: { readonly updateProgram: string; readonly updateKey: string }
  readonly quit: () => Promise<void>
}

export const offered = (state: string, version: string, build: number, staged = "") => ({
  state,
  offer: { version, build, package: {} },
  staged
})

export const failed = (why: string) => ({ state: { failed: { why } }, staged: "" })

export const openStandInUpdater = async (
  folder: string,
  answer: (asked: Asked) => Promise<object>
): Promise<StandInUpdater> => {
  const desk = createServer(async (request, response) => {
    const asked = parsed<Asked>(await text(request))
    const said = await answer(asked).catch(() => failed("unreachable"))
    const status = JSON.stringify(said).includes('"failed"') ? 1 : 0
    response.end(JSON.stringify({ said, status }))
  })
  await new Promise<void>((resolve) => desk.listen(0, "127.0.0.1", resolve))
  return {
    settings: {
      updateProgram: install(folder, `http://127.0.0.1:${portOf(desk)}/`),
      updateKey: "a made-up key"
    },
    quit: async () => {
      desk.closeAllConnections()
      await new Promise((resolve) => desk.close(resolve))
    }
  }
}

const install = (folder: string, address: string): string => {
  if (process.platform === "win32") {
    windowsStandIn(folder, NAME, SCRIPT, { STAND_IN_UPDATER: address })
    return join(folder, `${NAME}.exe`)
  }
  const program = join(folder, NAME)
  const start = `exec "${process.execPath}" "${fileURLToPath(SCRIPT)}" "$@"`
  writeFileSync(program, `#!/bin/sh\nSTAND_IN_UPDATER="${address}" ${start}\n`)
  chmodSync(program, 0o755)
  return program
}
