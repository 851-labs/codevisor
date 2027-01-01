import assert from "node:assert/strict"
import test from "node:test"

import { planChecks, relativeImports } from "./check-plan.mjs"

const context = {
  workspaces: [
    { directory: "apps/server", name: "@codevisor/server" },
    { directory: "packages/db", name: "@codevisor/db" },
    { directory: "packages/vitest-config", name: "@codevisor/vitest-config" }
  ],
  scriptInputs: {
    "scripts/test-swift.mjs": [
      "scripts/test-swift.mjs",
      "packages/devtools/src/swift-artifacts.ts"
    ],
    "scripts/release": ["packages/devtools/src/chromium-artifact.ts"]
  },
  swiftLinks: [{ link: "packages/swift/Transcript/Sources", target: "apps/macos/Transcript" }]
}

const planned = (files, options = {}) =>
  Object.fromEntries(
    planChecks({ files, context, ...options })
      .filter(({ run, step }) => run && step.always !== true)
      .map(({ step, args }) => [step.name, args])
  )

test("a change with no matching inputs runs only the always-on checks", () => {
  assert.deepEqual(planned(["docs/plans/example.md", ".github/workflows/build.yml"]), {})
  assert.deepEqual(
    planChecks({ files: [], context })
      .filter(({ run }) => run)
      .map(({ step }) => step.name),
    ["format:check", "lint", "comments:check", "ratchet:check", "boundaries", "dev:scripts:test"]
  )
})

test("pre-push runs only static checks even when tooling changes would select every suite", () => {
  const files = [
    "apps/server/src/server.ts",
    "scripts/release/build.mjs",
    "packages/swift/UI/Button.swift",
    "scripts/check-cloud-migrations.mjs"
  ]
  for (const changes of [files, [...files, "bun.lock"]]) {
    const plan = planChecks({ files: changes, context, prePush: true })
    assert.deepEqual(
      plan.filter(({ run }) => run).map(({ step }) => step.name),
      [
        "format:check",
        "lint",
        "comments:check",
        "ratchet:check",
        "boundaries",
        "cloud:migrations:check",
        "swift:format:check",
        "swift:lint"
      ]
    )
  }
})

test("pre-push targets the changed files and leaves unrelated Swift checks to the full plan", () => {
  const files = ["scripts/check.mjs", "apps/server/src/server.ts"]
  const paths = ["./scripts/check.mjs", "./apps/server/src/server.ts"]
  assert.deepEqual(planned(files, { prePush: true }), {
    "format:check": paths,
    lint: [],
    "comments:check": files,
    boundaries: ["--filter=@codevisor/server"]
  })
})

test("pre-push looks at everything when what decides the answer has changed", () => {
  const boundariesOf = (file) => planned([file], { prePush: true }).boundaries
  for (const file of ["bun.lock", "turbo.json", "packages/db/package.json", "tsconfig.base.json"]) {
    assert.deepEqual(boundariesOf(file), [], file)
  }
  assert.equal(boundariesOf("docs/plans/example.md"), undefined)
  const checker = planned(["scripts/check-comments.mjs"], { prePush: true })
  assert.deepEqual(checker["comments:check"], [])
})

const prePushLint = (file) => planned([file], { prePush: true }).lint

test("pre-push lints everything when JavaScript changed, because one file's types decide what is right in another", () => {
  for (const file of ["packages/blood/scripts/ci.mjs", "packages/db/src/db.ts", "bun.lock"]) {
    assert.deepEqual(prePushLint(file), [], file)
  }
  for (const file of ["apps/client/main.blood", "docs/plans/example.md"]) {
    assert.equal(prePushLint(file), undefined, file)
  }
})

test("pre-push checks the style of Blood in the changed files", () => {
  const blood = ["apps/client/main.blood", "packages/blood/kit/list.blood"]
  const plan = planned([...blood, "packages/blood/scripts/ci.sh"], { prePush: true })
  assert.deepEqual(plan["blood:style"], blood)
  assert.ok(!("blood:style" in planned(["packages/db/src/db.ts"], { prePush: true })))
})

test("JavaScript changes run turbo for the changed packages and their dependents", () => {
  assert.deepEqual(planned(["packages/db/src/db.ts", "apps/server/src/server.ts"]), {
    typecheck: ["--filter=...@codevisor/db", "--filter=...@codevisor/server"],
    "test:coverage": ["--filter=...@codevisor/db", "--filter=...@codevisor/server"]
  })
  assert.deepEqual(planned(["tsconfig.base.json"]), {
    typecheck: [],
    "test:coverage": [],
    "typecheck:configs": []
  })
})

test("Vitest config changes type-check every Vitest config", () => {
  assert.deepEqual(planned(["packages/db/vitest.config.ts"]), {
    typecheck: ["--filter=...@codevisor/db"],
    "test:coverage": ["--filter=...@codevisor/db"],
    "typecheck:configs": []
  })
  assert.deepEqual(planned(["tsconfig.configs.json"]), { "typecheck:configs": [] })
  assert.deepEqual(planned(["packages/vitest-config/src/index.ts"]), {
    typecheck: ["--filter=...@codevisor/vitest-config"],
    "test:coverage": ["--filter=...@codevisor/vitest-config"],
    "typecheck:configs": []
  })
})

test("release tests follow the release scripts, the installer, and the modules they import", () => {
  for (const file of [
    "scripts/release/install.test.mjs",
    "apps/www/public/install.sh",
    "packages/devtools/src/chromium-artifact.ts"
  ]) {
    assert.deepEqual(planned([file]), { "release:scripts:test": [] }, file)
  }
  assert.deepEqual(planned(["scripts/dev.mjs"]), {})
})

test("API changes check that the Blood client's types were written again", () => {
  assert.deepEqual(planned(["packages/blood/api/generated/feed.blood"]), { "blood:api:check": [] })
  assert.ok("blood:api:check" in planned(["packages/api/src/feed.ts"]))
  assert.ok(!("blood:api:check" in planned(["packages/blood/api/api.blood"])))
})

test("Cloud migration changes run the additive-migration check", () => {
  for (const file of [
    "apps/cloud/drizzle/0001_add_column.sql",
    "apps/cloud/drizzle/meta/_journal.json",
    "apps/cloud/migration-contracts.json",
    "scripts/check-cloud-migrations.mjs"
  ]) {
    assert.deepEqual(planned([file]), { "cloud:migrations:check": [] }, file)
  }
})

test("Swift changes run the Swift style checks and tests, and never build iOS", () => {
  const swiftChecks = ["swift:format:check", "swift:lint", "swift:test"]
  const changes = {
    "packages/swift/UI/Button.swift": swiftChecks,
    "packages/swift/UI/Vendor/grammar.c": ["swift:test"],
    "packages/swift/README.md": ["swift:test"],
    "packages/swift/Package.resolved": ["swift:test"],
    "apps/ios/Codevisor/App.swift": ["swift:format:check", "swift:lint"],
    "packages/devtools/src/xcodebuild.ts": [],
    "apps/macos/Transcript/Row.swift": swiftChecks,
    "apps/macos/Settings/Pane.swift": ["swift:format:check", "swift:lint"],
    "packages/devtools/src/swift-artifacts.ts": ["swift:test"],
    "packages/net/src/lib.rs": ["swift:test"],
    ".xcode-version": swiftChecks
  }
  for (const [file, checks] of Object.entries(changes)) {
    assert.deepEqual(Object.keys(planned([file])), checks, file)
  }
})

const swiftTestArgs = (files, options) => planned(files, options)["swift:test"]

test("Swift tests skip the hardware codec suites unless screen sharing or what it builds on changed, even for tooling changes", () => {
  for (const file of [
    "packages/swift/UI/Button.swift",
    "packages/swift/main-serial-executor-suites.json",
    "packages/swift/ScreenSharingPane/Sources/Pane.swift",
    "apps/macos/Transcript/Row.swift",
    "packages/devtools/src/swift-artifacts.ts",
    "scripts/test-swift.mjs",
    "scripts/check-plan.mjs",
    "lefthook.yml"
  ]) {
    assert.deepEqual(swiftTestArgs([file]), ["--skip-hardware-codec-tests"], file)
  }
  for (const file of [
    "packages/swift/ScreenSharing/Sources/ScreenSharing/Encoder.swift",
    "packages/swift/ScreenSharing/Tests/ScreenSharingV2Tests/LoopbackTests.swift",
    "packages/swift/CodevisorNet/Sources/CodevisorNet/Session.swift",
    "packages/swift/TestSupport/HardwareCodecLock.swift",
    "packages/swift/Package.swift",
    "packages/swift/Package.resolved",
    "packages/net/src/lib.rs",
    ".xcode-version"
  ]) {
    assert.deepEqual(swiftTestArgs([file]), [], file)
  }
  assert.deepEqual(
    swiftTestArgs([
      "packages/swift/UI/Button.swift",
      "packages/swift/ScreenSharing/Sources/A.swift"
    ]),
    []
  )
  assert.deepEqual(
    swiftTestArgs(["scripts/check.mjs", "packages/swift/ScreenSharing/Sources/A.swift"]),
    []
  )
  assert.deepEqual(swiftTestArgs([], { all: true }), [])
})

test("tooling changes and --all run every check", () => {
  const everything = planChecks({ files: [], context }).map(({ step }) => step.name)
  for (const options of [
    { files: ["lefthook.yml"] },
    { files: ["scripts/check.mjs"] },
    { files: [], all: true }
  ]) {
    const plan = planChecks({ context, ...options })
    assert.deepEqual(
      plan.filter(({ run }) => run).map(({ step }) => step.name),
      everything
    )
    assert.deepEqual(plan.find(({ step }) => step.name === "typecheck").args, [])
  }
})

test("script inputs follow static and dynamic relative imports", () => {
  assert.deepEqual(
    relativeImports(`import { a } from "./a.mjs"
import "node:fs"
import b from "../b.mjs"
const c = await import("./c.mjs")
export { d } from './d.mjs'`),
    ["./a.mjs", "../b.mjs", "./c.mjs", "./d.mjs"]
  )
})
