import { createHash } from "node:crypto"
import { parseArgs } from "node:util"

import { parseFrameArgs } from "./dev-settings.mjs"

export function parseBuildArgs(command, args, options) {
  const parse = command === "frame" ? parseFrameArgs : parseArgs
  const {
    values: { dev, ...values },
    tokens
  } = parse({ args, options })
  const build = buildPlan(dev)
  if (command === "preview") {
    if (values["no-build"] && values["build-only"])
      throw new Error("Choose either --no-build or --build-only.")
    build.directory = dev ? "preview-dev" : "preview"
    build.args.push("codevisor.preview.main")
  }
  return { values, tokens, build }
}

export function developmentBundleId(checkout, build) {
  const hash = createHash("sha256").update(checkout)
  if (build.directory !== "build") hash.update("\0").update(build.directory)
  return `com.851labs.Codevisor.Blood.Development.${hash.digest("hex").slice(0, 12)}`
}

export function buildPlan(dev) {
  return dev
    ? { directory: "build-dev", args: ["--frozen", "build", "--dev"] }
    : { directory: "build", args: ["--frozen", "build"] }
}

export async function testClient(filters = [], invoke, prepare, portable = false) {
  if (filters.some((term) => !term.trim() || term.startsWith("-")))
    throw new Error("Use a nonempty test name for each --filter.")
  if (portable) invoke(["--frozen", "lint"])
  invoke(["--frozen", "check"])
  const libraries = await prepare()
  invoke(["--frozen", "test", ...filters.flatMap((term) => ["-k", term])], libraries)
}
