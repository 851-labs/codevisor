import { fstatSync } from "node:fs"
import { homedir } from "node:os"
import { getAsset } from "node:sea"

import { serveReader } from "../reader.mjs"
import { machineRelay } from "./cloud-relay.mjs"
import { botCrew } from "./crew.mjs"
import { checkImaging } from "./imaging-smoke.mjs"
import { imaging } from "./imaging.mjs"
import { installedPalette } from "./palette.mjs"
import { localSession } from "./session.mjs"

function socket(fd) {
  const info = fstatSync(fd)
  return info.isSocket() || info.isFIFO()
}

async function cloud(op, fields = {}) {
  return JSON.parse(await imaging.account(JSON.stringify({ op, fields })))
}

async function main() {
  if (process.argv.length !== 3) return 2
  const mode = process.argv[2]
  if (!["read-only", "interactive", "--sanity"].includes(mode)) return 2
  const art = JSON.parse(getAsset("icons", "utf8"))
  if (mode === "--sanity") {
    checkImaging(imaging)
    if (
      !installedPalette(art, []).files.length ||
      !art.harnesses.length ||
      (await botCrew()).length !== 608 * 304 * 4
    )
      return 4
    return 0
  }

  if (!socket(0) || !socket(1)) return 2
  const { input, open, callbacks } = await localSession(
    homedir(),
    mode,
    art,
    cloud,
    mode === "interactive" ? machineRelay() : undefined
  )
  try {
    await serveReader(input, open, callbacks, process.stdin, process.stdout)
    return 0
  } finally {
    await callbacks.close()
  }
}

process.exitCode = await main().catch(() => 3)
