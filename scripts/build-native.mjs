import { realpath } from "node:fs/promises"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

import { bootstrapDevelopment } from "../packages/devtools/src/dev-bootstrap.ts"
import {
  developmentLayout,
  ensureBuildDirectories,
  IOS_DEVELOPMENT_BUNDLE_IDENTIFIER,
  localDevelopmentEnvironment
} from "../packages/devtools/src/dev-layout.ts"
import { runXcodebuild } from "../packages/devtools/src/xcodebuild.ts"

const repoRoot = await realpath(fileURLToPath(new URL("..", import.meta.url)))
const target = process.argv[2]
const forwardedArguments = process.argv.slice(3)
const layout = developmentLayout(repoRoot)
await ensureBuildDirectories(layout)
const environment = localDevelopmentEnvironment(layout)

if (target === "macos") {
  await bootstrapDevelopment(repoRoot, {
    environment,
    ghostty: true,
    architectures: forwardedArguments
      .find((arg) => arg.startsWith("ARCHS="))
      ?.slice(6)
      .split(/\s+/)
  })
  await runXcodebuild(
    repoRoot,
    "macos",
    [
      "-project",
      "apps/macos/Codevisor.xcodeproj",
      "-scheme",
      "Codevisor",
      "-configuration",
      "Debug",
      "CODEVISOR_DEV_PRODUCT_NAME=Codevisor",
      "CODEVISOR_DEV_DISPLAY_NAME=Codevisor",
      "CODE_SIGNING_ALLOWED=NO",
      ...forwardedArguments,
      "build"
    ],
    { environment, layout, compilationCache: true }
  )
  console.log(
    `\nBuilt macOS app: ${join(layout.build.macos.derivedData, "Build/Products/Debug/Codevisor.app")}`
  )
} else if (target === "ios") {
  await bootstrapDevelopment(repoRoot, { environment, ghosttyKit: true })
  await runXcodebuild(
    repoRoot,
    "ios",
    [
      "-project",
      "apps/ios/Codevisor.xcodeproj",
      "-scheme",
      "Codevisor",
      "-configuration",
      "Debug",
      "-destination",
      "generic/platform=iOS Simulator",
      `CODEVISOR_IOS_BUNDLE_IDENTIFIER=${IOS_DEVELOPMENT_BUNDLE_IDENTIFIER}`,
      `ARCHS=${process.arch === "arm64" ? "arm64" : "x86_64"}`,
      ...forwardedArguments,
      "build"
    ],
    { environment, layout, compilationCache: true }
  )
  console.log(
    `\nBuilt iOS simulator app: ${join(layout.build.ios.derivedData, "Build/Products/Debug-iphonesimulator/Codevisor.app")}`
  )
} else if (target === "pixelbook") {
  await runXcodebuild(
    repoRoot,
    "pixelbook",
    [
      "-project",
      "apps/pixelbook/PixelBook.xcodeproj",
      "-scheme",
      "PixelBook",
      "-configuration",
      "Debug",
      "CODE_SIGNING_ALLOWED=NO",
      ...forwardedArguments,
      "build"
    ],
    { environment, layout, compilationCache: true }
  )
  console.log(
    `\nBuilt PixelBook app: ${join(layout.build.pixelbook.derivedData, "Build/Products/Debug/PixelBook.app")}`
  )
} else if (target === "list:macos") {
  await bootstrapDevelopment(repoRoot, { environment })
  await runXcodebuild(
    repoRoot,
    "macos",
    ["-list", "-project", "apps/macos/Codevisor.xcodeproj", ...forwardedArguments],
    { environment, layout }
  )
} else {
  console.error(
    "usage: bun scripts/build-native.mjs <macos|ios|pixelbook|list:macos> [xcodebuild arguments]"
  )
  process.exitCode = 2
}
