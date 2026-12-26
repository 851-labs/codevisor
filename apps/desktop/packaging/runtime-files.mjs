import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync
} from "node:fs"
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path"

function inside(root, path) {
  const name = relative(root, path)
  return !isAbsolute(name) && name !== ".." && !name.startsWith(".." + sep)
}

function sourceRoot(source, output) {
  const path = resolve(source)
  if (!lstatSync(path).isDirectory()) throw new Error("Expected a regular server runtime directory")
  const root = realpathSync(path)
  let parent = output
  while (!existsSync(parent)) parent = dirname(parent)
  if (inside(root, realpathSync(parent)) || inside(root, output)) {
    throw new Error("Choose package output outside the server runtime to avoid overlap")
  }
  return root
}

function keep(path, name, win) {
  if (
    /^(\.env(?:\..*)?|\.git|\.npmrc|\.netrc|\.ssh|\.aws|\.DS_Store|credentials\.json|.*\.(key|pem|pfx))$/i.test(
      name
    )
  )
    return false
  if (/^(config|apps\/server\/dist\/config)(\/|$)/.test(path)) return false
  const [base, project, folder] = path.split("/")
  switch (base) {
    case "node_modules":
      return true
    case "apps":
      return (
        !project || (project === "server" && (!folder || ["package.json", "dist"].includes(folder)))
      )
    case "packages":
      return (
        !folder ||
        ["package.json", "dist", "resources", "native", "node_modules"].includes(folder) ||
        (win && folder === "windows")
      )
    case "plugins":
      return (
        !folder ||
        ["dist", "package.json", "server.json", "node_modules"].includes(folder) ||
        (!win && /^plugins\/[\w-]+\/[\w-]+\.js$/.test(path))
      )
    case "bin":
      return (
        !project ||
        (win
          ? /^codevisor(-terminal-proxy|-server)?\.cmd$/
          : /^(node|codevisor(-terminal-proxy|-server)?)$/
        ).test(project)
      )
    case "runtime":
      return win && (!project || ["modules", "node", "git", "bun"].includes(project))
    case "scripts":
      return win && (!project || path === "scripts/windows-links.json")
    case "cli":
    case "desktop":
    case "infra":
    case "routes":
    case "voice":
      return !win
    default:
      if (project) return false
      if (/^(package\.json|THIRD-PARTY-NOTICES\.txt|LICENSE(\.txt)?)$/.test(path)) return true
      return !win && /^(BUILD\.json|TARGET|VERSION|[a-z][\w-]*\.js)$/.test(path)
  }
}

function valid(name) {
  return name !== "." && name !== ".." && !/[\\/:*?"<>|\p{Cc}\uFFFD]|[. ]$/u.test(name)
}

function workspace(name, destination) {
  return (
    /^node_modules\/@codevisor\/[\w.-]+$/.test(name) &&
    /^(?:packages\/[\w.-]+|plugins\/[\w.-]+|apps\/server)$/.test(destination) &&
    name.split("/").every(valid) &&
    destination.split("/").every(valid)
  )
}

function linkTarget(path, source) {
  const link = readlinkSync(source)
  const binary = /(^|\/)node_modules\/\.bin\/[\w.-]+$/.test(path)
  const prefix = binary ? "../" : "../../"
  const parts = link.slice(prefix.length).split("/")
  if (link.startsWith(prefix) && parts.every((part) => part && valid(part))) {
    if (binary || workspace(path, parts.join("/"))) return link
  }
  throw new Error("Invalid server runtime link at " + path)
}

function windowsLinks(files) {
  const manifest = files.get("scripts/windows-links.json")
  if (!manifest || manifest.size > 1024 * 1024)
    throw new Error("Missing or invalid Windows runtime links")
  const links = JSON.parse(readFileSync(manifest.source, "utf8"))
  files.delete("scripts/windows-links.json")
  const originals = [...files]
  const names = new Set(
    originals.map(([path]) => path.split("/").slice(0, 3).join("/").toLowerCase())
  )
  if (!Array.isArray(links) || links.length > 512) throw new Error("Invalid Windows link count")
  for (const pair of links) {
    if (!Array.isArray(pair) || pair.length !== 2 || pair.some((s) => typeof s !== "string"))
      throw new Error("Invalid Windows runtime link")
    const [name, target] = pair.map((s) => s.replaceAll("\\", "/"))
    if (!workspace(name, target) || !files.has(target + "/package.json"))
      throw new Error("Invalid Windows workspace link")
    if (names.has(name.toLowerCase())) throw new Error("Conflicting Windows runtime link")
    names.add(name.toLowerCase())
    for (const [path, file] of originals) {
      if (!path.startsWith(target + "/")) continue
      const key = name + path.slice(target.length)
      if (files.size >= 65534) throw new Error("Windows runtime exceeds ZIP32 entry limit")
      files.set(key, file)
    }
  }
}

function checkLinks(links, files) {
  for (const [name, link] of links) {
    let path = posix.join(posix.dirname(name), link)
    const prefix = path.split("/").slice(0, 3).join("/")
    if (workspace(name, path)) path += "/package.json"
    else if (links.has(prefix))
      path = posix.join(posix.dirname(prefix), links.get(prefix), path.slice(prefix.length))
    if (!files.has(path)) throw new Error("Missing server runtime link target at " + name)
  }
}

export function serverFiles(input, output, win) {
  const root = sourceRoot(input, output)
  const files = new Map()
  const links = new Map()
  const visit = (directory) => {
    const names = new Set()
    for (const name of readdirSync(join(root, directory)).toSorted()) {
      const folded = name.normalize("NFC").toLowerCase()
      if (!valid(name) || names.has(folded))
        throw new Error("Invalid or ambiguous server runtime filename")
      names.add(folded)
      const path = directory ? directory + "/" + name : name
      const source = join(root, path)
      const stat = lstatSync(source)
      if (stat.isSymbolicLink()) {
        if (win || !keep(path, name, win))
          throw new Error("Unexpected server runtime link at " + path)
        links.set(path, linkTarget(path, source))
      } else if (path === "apps/server/src" || path === ".git") {
        throw new Error("Use a prepared server runtime outside the source tree")
      } else if (keep(path, name, win)) {
        if (stat.isDirectory()) visit(path)
        else if (stat.isFile() && stat.size < 0xffffffff)
          files.set(path, { source, size: stat.size, mode: stat.mode })
        else throw new Error("Invalid server runtime file at " + path)
      }
      if (files.size + links.size >= 65535)
        throw new Error("Server runtime exceeds ZIP32 entry limit")
    }
  }
  visit("")
  if (win) windowsLinks(files)
  else checkLinks(links, files)
  return { files, links }
}

export function copyServer({ files, links }, prefix, add) {
  for (const [name, { source, size, mode }] of files) {
    const executable = mode & 0o111 || /^bin\/|\/spawn-helper$|\.exe$/i.test(name)
    const path = add(prefix + name, executable ? 0o755 : 0o644, { size })
    copyFileSync(source, path, constants.COPYFILE_EXCL)
  }
  for (const [name, link] of links) {
    const path = add(prefix + name, 0o120777, { link })
    symlinkSync(link, path)
  }
}
