import { skipHardwareCodecTests } from "./test-swift.mjs"

const toolingInputs = [
  "package.json",
  "bun.lock",
  "lefthook.yml",
  "scripts/check.mjs",
  "scripts/check-plan.mjs"
]
const javascriptInputs = [".node-version", "tsconfig.base.json", "tsconfig.json", "turbo.json"]
const lintInputs = [
  ...["js", "mjs", "cjs", "jsx", "ts", "tsx"].map((extension) => `**/*.${extension}`),
  ".oxlintrc.json",
  "scripts/lint/**",
  "**/tsconfig*.json",
  "**/package.json",
  "bun.lock"
]
const bloodInputs = ["apps/client/**", "apps/server-blood/**", "packages/blood/**/*.blood"]
const nativeInputs = [
  "packages/net/**",
  "scripts/net-build.lock.json",
  "rust-toolchain.toml",
  "scripts/build-net-swift.sh",
  "scripts/net-build.mjs",
  "scripts/net-artifact.mjs",
  "packages/devtools/src/net-artifact.ts",
  "packages/devtools/src/net-build.ts",
  "packages/devtools/src/net-build-cache.ts",
  "packages/devtools/src/build-progress.ts"
]

const xcodeInputs = [".xcode-version"]

const hardwareCodecInputs = [
  "packages/swift/Package.swift",
  "packages/swift/Package.resolved",
  "packages/swift/ScreenSharing/**",
  "packages/swift/CodevisorNet/**",
  "packages/swift/TestSupport/**",
  ...xcodeInputs,
  ...nativeInputs
]

const swiftTestArgs = (files) =>
  files.some((file) => matchesAny(file, hardwareCodecInputs)) ? [] : [skipHardwareCodecTests]

const alwaysStep = (name) => ({
  name,
  lane: "javascript",
  always: true,
  command: () => ["bun", "run", name]
})

const changedFilesStep = (name) => ({
  name,
  lane: "javascript",
  command: (paths) => ["bun", "run", name, "--no-error-on-unmatched-pattern", ...paths],
  select: ({ files }) => {
    if (files.length === 0) return undefined
    return { inputs: files, args: files.map((path) => `./${path}`), reason: "changed files" }
  }
})

const turboStep = (name, program = ["bun", "run", name]) => ({
  name,
  lane: "javascript",
  command: (filters) => [...program, ...filters],
  select: ({ files, context }) => {
    const shared = files.filter((file) => matchesAny(file, javascriptInputs))
    if (shared.length > 0) return { inputs: files, args: [], reason: shared[0] }
    const names = new Set()
    const inputs = files.filter((file) => {
      const workspace = context.workspaces.find(({ directory }) => file.startsWith(`${directory}/`))
      if (workspace !== undefined) names.add(workspace.name)
      return workspace !== undefined
    })
    if (inputs.length === 0) return undefined
    const sorted = [...names].toSorted(byCodeUnit)
    return {
      inputs,
      args: sorted.map((workspaceName) => `--filter=...${workspaceName}`),
      reason: sorted.join(", ")
    }
  }
})

const everythingFor = (files, patterns) => {
  const shared = files.find((file) => matchesAny(file, patterns))
  return shared && { inputs: files, args: [], reason: shared }
}

const changedComments = {
  ...alwaysStep("comments:check"),
  always: false,
  command: (paths) => ["bun", "run", "comments:check", ...paths],
  select: ({ files }) => {
    if (files.length === 0) return undefined
    const all = everythingFor(files, ["scripts/check-comments.mjs"])
    return all ?? { inputs: files, args: files, reason: "changed files" }
  }
}

const changedBoundaries = {
  ...alwaysStep("boundaries"),
  always: false,
  command: (filters) => ["bun", "run", "boundaries", ...filters],
  select: ({ files, context }) => {
    const all = everythingFor(files, [
      "bun.lock",
      "**/package.json",
      "**/turbo.json",
      "**/tsconfig*.json"
    ])
    if (all !== undefined) return all
    const changed = context.workspaces.filter(({ directory }) =>
      files.some((file) => file.startsWith(`${directory}/`))
    )
    if (changed.length === 0) return undefined
    const names = changed.map(({ name }) => name).toSorted(byCodeUnit)
    return {
      inputs: files,
      args: names.map((name) => `--filter=${name}`),
      reason: names.join(", ")
    }
  }
}

const pathStep = (name, lane, patterns) => ({
  name,
  lane,
  command: () => ["bun", "run", name],
  select: ({ files, context }) => {
    const inputs = files.filter((file) =>
      matchesAny(file, typeof patterns === "function" ? patterns(context) : patterns)
    )
    return inputs.length === 0 ? undefined : { inputs, args: [], reason: inputs[0] }
  }
})

const swiftTestScript = (context) => context.scriptInputs["scripts/test-swift.mjs"] ?? []

const pathSteps = [
  pathStep("cloud:migrations:check", "javascript", [
    "apps/cloud/drizzle/**",
    "apps/cloud/migration-contracts.json",
    "scripts/check-cloud-migrations.mjs"
  ]),
  pathStep("blood:api:check", "javascript", [
    "packages/api/src/**",
    "packages/api/blood/**",
    "packages/blood/api/generated/**"
  ]),
  pathStep("swift:format:check", "swift-style", [
    "**/*.swift",
    ".swift-format",
    "scripts/swift-format.sh",
    ...xcodeInputs
  ]),
  pathStep("swift:lint", "swift-style", [
    "**/*.swift",
    ".swiftlint.yml",
    ".swiftlint-baseline.json",
    "scripts/swift-lint.mjs",
    ...xcodeInputs
  ])
]

const bloodStyle = {
  name: "blood:style",
  lane: "javascript",
  command: (paths) => ["node", "scripts/check-blood-style.mjs", ...paths],
  select: ({ files }) => {
    const inputs = files.filter((file) => matchesAny(file, bloodInputs))
    return inputs.length === 0 ? undefined : { inputs, args: inputs, reason: inputs[0] }
  }
}

const prePushSteps = [
  changedFilesStep("format:check"),
  pathStep("lint", "javascript", lintInputs),
  changedComments,
  alwaysStep("ratchet:check"),
  changedBoundaries,
  bloodStyle,
  ...pathSteps
]

const checkSteps = [
  alwaysStep("format:check"),
  alwaysStep("lint"),
  alwaysStep("comments:check"),
  alwaysStep("ratchet:check"),
  alwaysStep("boundaries"),
  ...pathSteps,
  alwaysStep("dev:scripts:test"),
  turboStep("typecheck"),
  turboStep("test:coverage", ["node", "scripts/test-part.mjs"]),
  pathStep("typecheck:configs", "javascript", [
    "**/vitest*.config.ts",
    "packages/vitest-config/**",
    "tsconfig.base.json",
    "tsconfig.configs.json"
  ]),
  pathStep("release:scripts:test", "javascript", (context) => [
    "scripts/release/**",
    "apps/www/public/install.sh",
    "apps/macos/ChromiumHelper/**",
    ...(context.scriptInputs["scripts/release"] ?? [])
  ]),
  {
    name: "swift:test",
    lane: "swift",
    command: (args) => ["node", "scripts/test-swift.mjs", ...args],
    toolingArgs: swiftTestArgs,
    select: ({ files, context }) => {
      const inputs = files.filter((file) =>
        matchesAny(file, [
          "packages/swift/**",
          ...xcodeInputs,
          ...nativeInputs,
          ...swiftTestScript(context)
        ])
      )
      return inputs.length === 0
        ? undefined
        : { inputs, args: swiftTestArgs(inputs), reason: inputs[0] }
    }
  }
]

export function planChecks({ files: changed, all = false, prePush = false, context }) {
  const files = changed.flatMap((file) => [
    file,
    ...context.swiftLinks
      .filter(({ target }) => file.startsWith(`${target}/`))
      .map(({ link, target }) => `${link}${file.slice(target.length)}`)
  ])
  const steps = prePush ? prePushSteps : checkSteps
  const tooling = files.find((file) => matchesAny(file, toolingInputs))
  return steps.map((step) => {
    if (step.always) return { step, run: true, args: [], inputs: files, reason: "always" }
    if (all || (!prePush && tooling !== undefined)) {
      const args = all ? [] : (step.toolingArgs?.(files) ?? [])
      return { step, run: true, args, inputs: files, reason: all ? "--all" : tooling }
    }
    const selection = step.select({ files, context })
    if (selection === undefined) {
      return { step, run: false, args: [], inputs: [], reason: "unchanged" }
    }
    return { step, run: true, ...selection }
  })
}

export const byCodeUnit = (a, b) => {
  if (a < b) return -1
  return a > b ? 1 : 0
}

export function relativeImports(source) {
  return [...source.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)].map(
    (match) => match[1]
  )
}

function matchesAny(path, patterns) {
  return patterns.some((pattern) => globExpression(pattern).test(path))
}

const globParts = new Map([
  ["**/", "(?:.*/)?"],
  ["**", ".*"],
  ["*", "[^/]*"]
])

const expressions = new Map()
export function globExpression(pattern) {
  let expression = expressions.get(pattern)
  if (expression === undefined) {
    const source = pattern
      .split(/(\*\*\/|\*\*|\*)/)
      .map((part) => globParts.get(part) ?? part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join("")
    expression = new RegExp(`^${source}$`)
    expressions.set(pattern, expression)
  }
  return expression
}
