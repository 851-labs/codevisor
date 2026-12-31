import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { isBuiltin } from "node:module"
import { join, resolve } from "node:path"

import { build } from "esbuild"

import { buildArtwork } from "./artwork-build.mjs"
import { standaloneNotices } from "./notices.mjs"

async function link(repo, outfile) {
  const target = import.meta.dirname
  const socket = realpathSync(
    join(repo, "packages/machine-routes/node_modules/ws/lib/websocket.js")
  )
  const result = await build({
    absWorkingDir: repo,
    inject: [join(target, "loopback.mjs"), join(target, "terminal-socket.mjs")],
    conditions: ["@codevisor/source"],
    alias: { ws: socket, "@codevisor/api": join(target, "relay-api.mjs") },
    define: { "process.env.WS_NO_BUFFER_UTIL": "true", "process.env.WS_NO_UTF_8_VALIDATE": "true" },
    banner: { js: "const require = process.getBuiltinModule;" },
    entryPoints: [join(target, "helper.mjs")],
    format: "esm",
    platform: "node",
    target: "node26",
    bundle: true,
    outfile,
    metafile: true,
    legalComments: "none",
    minify: true,
    plugins: [
      {
        name: "installed-images",
        setup(context) {
          context.onResolve({ filter: /\/bot-mascot\/dist\/index\.js$/ }, () => ({
            path: join(repo, "packages/bot-mascot/src/index.ts")
          }))
          context.onResolve(
            { filter: /^\.\/(crew|raster|mascot-pixels|recycle)\.mjs$/ },
            ({ path }) => ({
              path: resolve(target, path)
            })
          )
        }
      }
    ]
  })
  const products = Object.values(result.metafile.outputs)
  if (products.length !== 1 || products[0].imports.some((item) => !isBuiltin(item.path)))
    throw new Error("Unexpected reader dependency")
  return Object.keys(products[0].inputs)
}

export async function bundleReader({ runtime, repo, scratch, output }) {
  mkdirSync(scratch)
  const main = join(scratch, "reader.mjs")
  const modules = await link(repo, main)
  const notices = standaloneNotices({
    repo,
    license: runtime.license,
    modules,
    terminal: true,
    relay: true
  })
  const { crew, ...art } = await buildArtwork(repo)
  const assets = { icons: join(scratch, "icons.json"), crew: join(scratch, "crew.rgba") }
  writeFileSync(assets.icons, JSON.stringify(art))
  writeFileSync(assets.crew, Buffer.from(crew, "base64"))
  const config = join(scratch, "node.json")
  const pack = {
    main,
    output,
    mainFormat: "module",
    assets,
    disableExperimentalSEAWarning: true,
    execArgv: ["--jitless", "--no-global-search-paths", "--disable-warning=ExperimentalWarning"],
    execArgvExtension: "none"
  }
  writeFileSync(config, JSON.stringify(pack))
  execFileSync(runtime.node, ["--build-sea", config], {
    cwd: scratch,
    env: { PATH: "/usr/bin:/bin" },
    stdio: "inherit",
    timeout: 120000
  })
  return notices
}
