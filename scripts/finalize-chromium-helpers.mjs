import { cp, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  chromiumHelperName,
  chromiumHelperSuffixes,
  runTool as run
} from "../packages/devtools/src/chromium-artifact.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const env = process.env
const signing = env.EXPANDED_CODE_SIGN_IDENTITY || "-"
const runtimeOptions =
  env.CONFIGURATION === "Debug" && signing === "-" ? [] : ["--options", "runtime"]
const frameworks = join(env.TARGET_BUILD_DIR, env.FRAMEWORKS_FOLDER_PATH)
const icon = join(
  env.TARGET_BUILD_DIR,
  env.UNLOCALIZED_RESOURCES_FOLDER_PATH,
  `${env.ASSETCATALOG_COMPILER_APPICON_NAME}.icns`
)

for (const suffix of chromiumHelperSuffixes) {
  const bundle = join(frameworks, `${chromiumHelperName(env.PRODUCT_NAME)}${suffix}.app`)
  const resources = join(bundle, "Contents/Resources")
  await mkdir(resources, { recursive: true })
  await cp(icon, join(resources, "AppIcon.icns"))
  await run(
    "codesign",
    [
      "--force",
      "--sign",
      signing,
      ...runtimeOptions,
      "--timestamp=none",
      ...(suffix === " (Renderer)"
        ? ["--entitlements", join(root, "apps/macos/ChromiumHelper/entitlements.plist")]
        : []),
      bundle
    ],
    root
  )
}
await mkdir(env.DERIVED_FILE_DIR, { recursive: true })
await writeFile(join(env.DERIVED_FILE_DIR, "chromium-helpers-signed.stamp"), signing)
