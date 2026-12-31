import crypto from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync
} from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"

const nodeVersion = "v26.15.1"
const nodeDigest = "1566d3e45ef9276ddbf693d9eb7e4fa60d25261c13f9feebb800158294d88cc8"
const clipperVersion = "6.4.2"
const clipperDigest = "a650c6946682edc1a64016f6553eeb5c32ce45eb7ca0ad5d8221961af011d97c"
const clipperFolders = new Set([
  `node_modules/.bun/clipper-lib@${clipperVersion}/node_modules/clipper-lib`,
  "packages/bot-mascot/node_modules/clipper-lib",
  "node_modules/clipper-lib"
])
const fileIcons = "packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/FileIcons"
const noticeDigest = "6865c9915784247ba2ccbbb45bd7d289c7b90c9733b4e4dd0abbfb6af1a51789"
const mitDigest = "c0878418702a1c58790ffbe6b0a4663e62dfd76b693face439a516c80b7514e8"
const maxBytes = 256 * 1024
const unsafeMode = 0o7133
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

export function standaloneNotices({ repo, license, modules, terminal = false, relay = false }) {
  const root = absolutePath(repo)
  const { clipper, ws, cloud } = linkedModules(root, modules, terminal, relay)
  const sections = [
    "Additional notices for Codevisor Blood on macOS",
    `Node.js ${nodeVersion} (darwin-arm64)`,
    nodeLicense(license),
    ...clipperNotices(clipper),
    ...ws,
    ...cloud,
    ...artworkNotices(realpathSync(root))
  ]
  return "\n\n" + sections.join("\n\n") + "\n"
}

function nodeLicense(license) {
  const path = absolutePath(license)
  const folder = dirname(path)
  const distribution = `node-${nodeVersion}-darwin-arm64`
  const expected = basename(path) === "LICENSE" && basename(folder) === distribution
  const valid = expected && lstatSync(folder).isDirectory()
  if (!valid) throw new Error(`Expected ${distribution}/LICENSE`)
  return pinnedText(path, nodeDigest)
}

const wsDir = "node_modules/.bun/ws@8.18.3/node_modules/ws"
const wsSources = "b1bc65f099902c6bf3191763c622b42038ef1ecdb4637affa222f1a36364e80b"
const wsLicense = "2b29dcfe0d6471f7e8c92c5fb38c9f93edee10330937055440192f1832b1ecef"

function socketNotices(root, files) {
  const base = join(realpathSync(root), wsDir)
  if (
    files.length !== 10 ||
    realpathSync(base) !== base ||
    realpathSync(join(base, "lib")) !== join(base, "lib")
  )
    throw new Error("Unexpected WebSocket dependencies")
  const signature = crypto.createHash("sha256")
  for (const name of files.toSorted()) {
    const file = basename(name)
    signature
      .update(file)
      .update("\0")
      .update(readText(join(base, "lib", file)))
      .update("\0")
  }
  if (signature.digest("hex") !== wsSources) throw new Error("Unexpected WebSocket source")
  return [
    "ws 8.18.3 (https://github.com/websockets/ws)",
    pinnedText(join(base, "LICENSE"), wsLicense)
  ]
}

const relayPackages = [
  {
    name: "effect",
    version: "4.0.0-beta.92",
    licenseHash: "774c3bc5924ad8ae6c5a75f1c53db13feb238ade15989625c513d07b60dedf30",
    sourceHash: "5cb7edc386e8f9bd213d5d6cd65aa96cb311a51c585554b2f458a0f820b3600b"
  },
  {
    name: "fast-check",
    version: "4.8.0",
    licenseHash: "b2bd24f5c975f659433271170b17e0a769b12ef8065bbca6dcd5511d57e94ce0",
    sourceHash: "c66a9f016adc91d9f9eb3149076b7532a15f56064cc20b5e62abf4515600181a"
  },
  {
    name: "pure-rand",
    version: "8.4.1",
    licenseHash: "e9d6a94ab01c6c9ab68c099d3ba8dd9f8aca60f2e2250c2302275405fca9e806",
    sourceHash: "720af207056a919fecdd365badc92739c0eb06d9f49313d1461ca339b329c5c4"
  },
  {
    name: "@noble/ciphers",
    version: "2.2.0",
    licenseHash: "f36671a5487c9c5050efacb58011c37c24c55a889803cb036cf9d9a6347c1e2d",
    sourceHash: "99345503594f6012a7a7a3e23597ee9453cb3f73060f7906b944f080d659a853"
  },
  {
    name: "@noble/curves",
    version: "2.3.0",
    licenseHash: "4f221aee6e072336700c408c68ab3b96a3fc09f6aebe6f48f1bd99e5ef13faec",
    sourceHash: "624e79a2d1729be2316eabfc25ec959a7bb94958418875d69cc5c9eb8b76b5b0"
  },
  {
    name: "@noble/hashes",
    version: "2.3.0",
    licenseHash: "4f221aee6e072336700c408c68ab3b96a3fc09f6aebe6f48f1bd99e5ef13faec",
    sourceHash: "373847043ae04f6a4fab329c4b83461fe72e1f4d7f9021c9364db3fe87a3dd38"
  }
]

function relaySources() {
  return relayPackages.map((pin) => ({
    ...pin,
    base:
      "node_modules/.bun/" +
      pin.name.replace("/", "+") +
      "@" +
      pin.version +
      "/node_modules/" +
      pin.name,
    files: []
  }))
}

function relayNotices(root, packages) {
  const sections = []
  for (const { base, files, name, version, licenseHash, sourceHash } of packages) {
    const folder = join(realpathSync(root), base)
    if (!files.length || realpathSync(folder) !== folder)
      throw new Error("Unexpected Cloud relay dependencies")
    const signature = crypto.createHash("sha256")
    for (const file of files.toSorted()) {
      const path = join(folder, file)
      if (realpathSync(path) !== path) throw new Error("Unexpected Cloud relay source")
      signature
        .update(file)
        .update("\0")
        .update(readText(path, 512 * 1024))
        .update("\0")
    }
    if (signature.digest("hex") !== sourceHash)
      throw new Error("Unexpected Cloud relay source for " + name)
    sections.push(name + " " + version + " (MIT)", pinnedText(join(folder, "LICENSE"), licenseHash))
  }
  return sections
}

function linkedModules(root, modules, terminal, relay) {
  const list = Array.isArray(modules) || modules instanceof Set
  if (!list) throw new Error("Expected linked esbuild input paths")

  const client = relative(root, dirname(import.meta.dirname))
  const packages = new Set()
  const sockets = []
  const libraries = relay ? relaySources() : []
  for (const input of modules) {
    const name = inputName(root, input)
    if (firstParty(name, client)) continue
    if (relay && /^packages\/(?:api|cloud-client|cloud-crypto)\/src\/[\w-]+\.ts$/.test(name))
      continue
    const library = libraries.find((entry) => name.startsWith(entry.base + "/"))
    if (library) {
      library.files.push(name.slice(library.base.length + 1))
      continue
    }
    const folder = dirname(name)
    if (terminal && folder === wsDir + "/lib") {
      sockets.push(name)
      continue
    }
    const known = clipperFolders.has(folder) && basename(name) === "clipper.js"
    if (!known) throw new Error(`Unreviewed linked module: ${name}`)
    packages.add(realpathSync(join(root, folder)))
  }

  if (packages.size !== 1) throw new Error("Expected one linked clipper-lib installation")
  const [folder] = packages
  if (!clipperFolders.has(relative(realpathSync(root), folder)))
    throw new Error("Unexpected clipper-lib destination")
  return {
    clipper: folder,
    ws: terminal ? socketNotices(root, sockets) : [],
    cloud: relayNotices(root, libraries)
  }
}

function firstParty(name, client) {
  if (name.toLowerCase().split("/").includes("node_modules")) return false
  if (name.startsWith(client + "/")) return true
  return /^(apps\/blood|packages\/(bot-mascot|sync|db))\//.test(name)
}

function inputName(root, input) {
  if (!safePath(input)) throw new Error("Invalid linked module path")
  let name = input
  if (isAbsolute(input)) name = relative(root, absolutePath(input))
  const invalid = name.split("/").some((part) => !part || part === "." || part === "..")
  if (invalid) throw new Error("Invalid linked module path")
  return name
}

function absolutePath(path) {
  const valid = safePath(path) && isAbsolute(path) && resolve(path) === path
  if (!valid) throw new Error("Expected an absolute notice input path")
  return path
}

function safePath(path) {
  return typeof path === "string" && !/[\0\r\n\\]/.test(path)
}

function clipperNotices(folder) {
  const pkg = JSON.parse(readText(join(folder, "package.json")))
  const expected =
    pkg?.name === "clipper-lib" && pkg.version === clipperVersion && pkg.license === "BSL"
  if (!expected) throw new Error(`Expected clipper-lib ${clipperVersion} (BSL)`)

  const source = pinnedText(join(folder, "clipper.js"), clipperDigest)
  const lines = source.split("\n")
  const credit = (first, last) => lines.slice(first - 1, last).join("\n")
  return [
    `clipper-lib ${clipperVersion} (https://github.com/junmer/clipper-lib)`,
    credit(1, 65),
    credit(134, 136),
    credit(851, 853),
    boostLicense,
    "JSBN (Tom Wu)",
    jsbnLicense
  ]
}

function artworkNotices(root) {
  const folder = join(root, fileIcons)
  if (realpathSync(folder) !== folder) throw new Error("Unexpected FileIcons destination")
  const notice = pinnedText(join(folder, "NOTICE.md"), noticeDigest)
  const mit = pinnedText(join(folder, "vscode-icons-MIT.txt"), mitDigest)
  return [
    "CodevisorUI file icons (NOTICE.md)",
    notice,
    "Codevisor Blood rasterizes the SVG variants as 32 × 32 pixel images or alpha masks. " +
      "The rasterized icon artwork is provided under CC BY-SA 4.0.",
    "vscode-icons-MIT.txt",
    mit,
    "Harness logos",
    "Codevisor Blood rasterizes the harness logos from CodevisorUI/Symbols/harness-<id>.svg " +
      "as alpha masks. Brand logos remain their owners' trademarks."
  ]
}

function pinnedText(path, digest) {
  const text = readText(path)
  if (crypto.hash("sha256", text) !== digest) throw new Error(`Notice SHA-256 mismatch: ${path}`)
  return text
}

function readText(path, limit = maxBytes) {
  const fd = openSync(path, readFlags)
  try {
    const info = fstatSync(fd)
    const regular = info.isFile() && info.nlink === 1 && !(info.mode & unsafeMode)
    const bounded = info.size > 0 && info.size <= limit
    if (!regular || !bounded) throw new Error(`Unsafe notice input: ${path}`)

    const bytes = Buffer.alloc(info.size + 1)
    if (readSync(fd, bytes) !== info.size) throw new Error(`Incomplete notice input: ${path}`)
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    return decoder.decode(bytes.subarray(0, info.size))
  } finally {
    closeSync(fd)
  }
}

const boostLicense = `Boost Software License - Version 1.0 - August 17th, 2003

Permission is hereby granted, free of charge, to any person or organization
obtaining a copy of the software and accompanying documentation covered by
this license (the "Software") to use, reproduce, display, distribute,
execute, and transmit the Software, and to prepare derivative works of the
Software, and to permit third-parties to whom the Software is furnished to
do so, all subject to the following:

The copyright notices in the Software and this entire statement, including
the above license grant, this restriction and the following disclaimer,
must be included in all copies of the Software, in whole or in part, and
all derivative works of the Software, unless such copies or derivative
works are solely in the form of machine-executable object code generated by
a source language processor.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE, TITLE AND NON-INFRINGEMENT. IN NO EVENT
SHALL THE COPYRIGHT HOLDERS OR ANYONE DISTRIBUTING THE SOFTWARE BE LIABLE
FOR ANY DAMAGES OR OTHER LIABILITY, WHETHER IN CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.`

const jsbnLicense = `Licensing
---------

This software is covered under the following copyright:

Copyright (c) 2003-2005  Tom Wu
All Rights Reserved.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS-IS" AND WITHOUT WARRANTY OF ANY KIND,
EXPRESS, IMPLIED OR OTHERWISE, INCLUDING WITHOUT LIMITATION, ANY
WARRANTY OF MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.

IN NO EVENT SHALL TOM WU BE LIABLE FOR ANY SPECIAL, INCIDENTAL,
INDIRECT OR CONSEQUENTIAL DAMAGES OF ANY KIND, OR ANY DAMAGES WHATSOEVER
RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER OR NOT ADVISED OF
THE POSSIBILITY OF DAMAGE, AND ON ANY THEORY OF LIABILITY, ARISING OUT
OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

In addition, the following condition applies:

All redistributions must retain an intact copy of this copyright notice
and disclaimer.

Address all questions regarding this license to:

  Tom Wu
  tjw@cs.Stanford.EDU`
