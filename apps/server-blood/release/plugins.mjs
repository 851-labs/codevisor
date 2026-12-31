import { copyFileSync, cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import { build } from "esbuild"

import { bundledPlugins } from "../../../scripts/release/runtime-bundle.mjs"

const COMMONJS_NAMES = [
  'import { createRequire as nodeRequire } from "node:module";',
  "const require = nodeRequire(import.meta.url);",
  "const __dirname = import.meta.dirname;"
].join("\n")

export async function stagePlugins(repo, root) {
  const plugins = bundledPlugins(repo)
  const inputs = await Promise.all(plugins.map((plugin) => stagePlugin(repo, root, plugin)))
  copyFileSync(join(repo, "plugins/popular.json"), join(root, "plugins/popular.json"))
  return inputs.flat()
}

async function stagePlugin(repo, root, { descriptor, entry }) {
  const folder = join(root, dirname(descriptor))
  mkdirSync(join(root, dirname(entry)), { recursive: true })
  const { metafile } = await build({
    absWorkingDir: repo,
    entryPoints: [join(repo, entry)],
    outfile: join(root, entry),
    platform: "node",
    target: "node24",
    format: "esm",
    bundle: true,
    minify: true,
    legalComments: "none",
    metafile: true,
    banner: { js: COMMONJS_NAMES },
    logLevel: "warning"
  })
  copyFileSync(join(repo, descriptor), join(root, descriptor))
  writeFileSync(join(folder, "package.json"), `${JSON.stringify({ type: "module" })}\n`)
  if (descriptor.includes("1password")) copyVaultCore(join(repo, entry), join(root, entry))
  return Object.keys(metafile.inputs)
}

function copyVaultCore(entry, bundled) {
  const sdk = realpathSync(createRequire(entry).resolve("@1password/sdk"))
  const core = dirname(createRequire(sdk).resolve("@1password/sdk-core"))
  cpSync(join(core, "core_bg.wasm"), join(dirname(bundled), "core_bg.wasm"))
}
