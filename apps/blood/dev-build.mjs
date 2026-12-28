import { parseArgs } from "node:util"

import { parseFrameArgs } from "../desktop/dev-settings.mjs"

export function parseBuildArgs(command, args, options) {
  const parse = command === "frame" ? parseFrameArgs : parseArgs
  const {
    values: { dev, ...values },
    tokens
  } = parse({ args, options })
  return { values, tokens, build: buildPlan(dev) }
}

export function buildPlan(dev) {
  return dev
    ? { directory: "build-dev", args: ["--frozen", "build", "--dev"] }
    : { directory: "build", args: ["--frozen", "build"] }
}

export async function testClient(filters = [], invoke, prepare) {
  if (filters.some((term) => !term.trim() || term.startsWith("-")))
    throw new Error("Use a nonempty test name for each --filter.")
  invoke(["--frozen", "check"])
  const libraries = await prepare()
  invoke(["--frozen", "test", ...filters.flatMap((term) => ["-k", term])], libraries)
}
