import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "esbuild"

import {
  bundledPlugins,
  bundledProviders,
  runtimePackages,
  serverExternals,
  workerEntries,
  workspaceResources
} from "./runtime-bundle.mjs"

const entryPoints = (root) => [
  "apps/server/dist/main.js",
  "apps/server/dist/cli.js",
  "apps/server/dist/windows-launcher.js",
  "apps/server/dist/terminal-proxy.js",
  "apps/server/test/windows/main.mjs",
  "packages/runner/dist/main.js",
  ...workerEntries,
  ...bundledPlugins(root).map(({ entry }) => entry)
]

const forward = (path) => path.split(sep).join("/")

const bundle = async (root) => {
  const outdir = join(root, "runtime", "modules")
  const entries = entryPoints(root)
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: entries,
    platform: "node",
    target: "node24",
    format: "esm",
    bundle: true,
    splitting: true,
    external: serverExternals,
    outdir,
    banner: {
      js: 'import {createRequire as _createRequire} from "node:module"; const require = _createRequire(import.meta.url);'
    },
    entryNames: "[name]-[hash]",
    metafile: true,
    outExtension: { ".js": ".mjs" },
    plugins: [workspaceResources(outdir), bundledProviders(root)]
  })
  const pending = new Set(entries)
  for (const [output, { entryPoint }] of Object.entries(metafile.outputs)) {
    if (!pending.delete(entryPoint)) continue
    const path = forward(relative(dirname(join(root, entryPoint)), join(root, output)))
    writeFileSync(join(root, entryPoint), "import " + JSON.stringify(path) + "\n")
  }
  if (pending.size) throw new Error("Missing Windows entry points: " + [...pending].join(", "))
  return new Set(entries)
}

const neededPackageFile = (file) => {
  if (/\/(license|copying|notice)/i.test(file)) return true
  if (/\.(?:[cm]?tsx?|map|md|markdown|pdb)$/i.test(file)) return false
  if (file.startsWith("node_modules/node-pty/prebuilds/"))
    return file.startsWith("node_modules/node-pty/prebuilds/win32-x64/")
  return !/^node_modules\/better-sqlite3\/(deps|src)\//.test(file)
}

const fileList = (root, entries) => {
  const packages = runtimePackages(root, serverExternals)
  const files = []
  const notices = []
  const visit = (directory, included) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        const parent =
          (entry.name !== "node_modules" || path.startsWith(join(root, "runtime") + sep)) &&
          included
        visit(path, parent || packages.has(path))
        continue
      }
      if (!entry.isFile()) continue
      const file = forward(relative(root, path))
      if (!included) {
        if (/^(license|copying|notice)(\..+)?$/i.test(entry.name))
          notices.push(file + "\n" + readFileSync(path, "utf8"))
        continue
      }
      if (file.startsWith("node_modules/") && !neededPackageFile(file)) continue
      if (
        /^(?:(apps|packages|plugins)\/[^/]+\/dist|apps\/server\/test\/windows)\/.*\.[cm]?js$/.test(
          file
        ) &&
        !entries.has(file)
      )
        continue
      files.push(file)
    }
  }
  visit(root, true)
  const licenses = "THIRD-PARTY-NOTICES.txt"
  writeFileSync(join(root, licenses), notices.join("\n\n"))
  files.push(licenses)
  return files
}

export const packageWindows = async (root, output) => {
  if (existsSync(join(root, "apps/server/src")) || !existsSync(join(root, "runtime/node/node.exe")))
    throw new Error("Only bundle a staged Windows release.")
  const entries = await bundle(root)
  if (process.platform === "win32")
    execFileSync(process.execPath, ["scripts/windows-links.mjs", "collect"], {
      cwd: root,
      stdio: "inherit"
    })
  const files = fileList(root, entries)
  const tar =
    process.platform === "win32" ? join(process.env.SystemRoot, "System32", "tar.exe") : "tar"
  execFileSync(tar, ["-czf", output, "--null", "-T", "-"], {
    cwd: root,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    input: files.toSorted().join("\0") + "\0",
    stdio: ["pipe", "inherit", "inherit"]
  })
  console.log("Packaged " + files.length + " Windows server files")
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await packageWindows(resolve(process.argv[2]), resolve(process.argv[3]))
