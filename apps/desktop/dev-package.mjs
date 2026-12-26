import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { alpha } from "./dev-bundle.mjs"
import { softwareRendering } from "./dev-config.mjs"

export function packageLaunch(args, source = process.env, platform = process.platform) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      app: { type: "string" },
      profile: { type: "string" },
      connect: { type: "boolean" },
      "software-rendering": { type: "boolean" }
    }
  })
  const keys = tokens.filter((token) => token.kind === "option").map((token) => token.name)
  if (!values.app || !values.profile || new Set(keys).size !== keys.length)
    throw new Error(
      "Use run-package --app PATH --profile TEST_PROFILE [--connect] [--software-rendering]"
    )
  const env = Object.fromEntries(
    Object.entries(source).filter(([key]) => !/^(CODEVISOR|HERDMAN)_/i.test(key))
  )
  env.CODEVISOR_DESKTOP_CLOUD = ""
  env.CODEVISOR_DESKTOP_DATA = resolve(values.profile)
  if (values.connect) env.CODEVISOR_DESKTOP_PICK_SERVER = "1"
  if (values["software-rendering"]) Object.assign(env, softwareRendering(env))
  const directory = resolve(values.app)
  const executable =
    platform === "darwin"
      ? join(directory, "Contents", "MacOS", alpha.name)
      : join(directory, platform === "win32" ? "codevisor-desktop.exe" : "codevisor-desktop")
  return { executable, env }
}
