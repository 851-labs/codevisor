import { execFileSync, spawnSync } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
  chromiumHelperName,
  chromiumHelperSuffixes
} from "../../../packages/devtools/src/chromium-artifact.ts"
import { buildIdOf } from "./build-id.mjs"
import { IDENTITY, SERVER_PROGRAM } from "./identity.mjs"
import { checkApp, ENTITLEMENTS, programsIn } from "./sign.mjs"
import { BROWSER_KEY_LIBRARY, startLibrariesOf } from "./start-library.mjs"

const repo = join(import.meta.dirname, "../../..")
const SERVER = "Contents/Resources/server/darwin-arm64"
const CHROMIUM = "Contents/Frameworks/Chromium Embedded Framework.framework"
const helpers = chromiumHelperSuffixes.map((suffix) => {
  const name = `${chromiumHelperName(IDENTITY.name)}${suffix}`
  const kind = suffix === "" ? "" : `.${suffix.slice(2, -1).toLowerCase()}`
  return {
    folder: `Contents/Frameworks/${name}.app`,
    program: `Contents/Frameworks/${name}.app/Contents/MacOS/${name}`,
    identifier: `${IDENTITY.bundleIdentifier}.chromium.helper${kind}`,
    writesCode: suffix === " (Renderer)"
  }
})

export const PARTS = [
  "Contents/Info.plist",
  `Contents/MacOS/${IDENTITY.name}`,
  "Contents/MacOS/libCodevisorMacHost.dylib",
  "Contents/MacOS/libscreen_channel.dylib",
  "Contents/Helpers/codevisor-update",
  "Contents/Frameworks/WebPage.dylib",
  "Contents/Frameworks/CodevisorBrowserStorage.dylib",
  `${CHROMIUM}/Chromium Embedded Framework`,
  ...[
    "libcef_sandbox.dylib",
    "libvk_swiftshader.dylib",
    "libvulkan.dylib",
    "vk_swiftshader_icd.json"
  ].map((name) => `${CHROMIUM}/Libraries/${name}`),
  ...[
    "Info.plist",
    "chrome_100_percent.pak",
    "chrome_200_percent.pak",
    "en.lproj/locale.pak",
    "gpu_shader_cache.bin",
    "icudtl.dat",
    "resources.pak",
    "v8_context_snapshot.arm64.bin"
  ].map((name) => `${CHROMIUM}/Resources/${name}`),
  ...helpers.flatMap(({ folder, program }) => [
    program,
    `${folder}/Contents/Info.plist`,
    `${folder}/Contents/Resources/AppIcon.icns`
  ]),
  "Contents/Library/LaunchAgents/com.851labs.Codevisor.ServerAgent.plist",
  ...[
    "AppIcon.icns",
    "Assets.car",
    "Chromium-CREDITS.html",
    "Chromium-DevTools-resources.json",
    "Chromium-DevTools.js",
    "Chromium-LICENSE.txt",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "codevisor-server-agent"
  ].map((name) => `Contents/Resources/${name}`),
  ...[
    "BUILD.json",
    "main.js",
    "bin/codevisor-server",
    "bin/ffmpeg",
    "bin/node",
    "libexec/codevisor-runner"
  ].map((name) => `${SERVER}/${name}`)
]

export function missingParts(folder) {
  return PARTS.filter((part) => {
    const found = statSync(join(folder, part), { throwIfNoEntry: false })
    return !found?.isFile() || found.size === 0
  })
}

export function checkRelease(folder, { version, build, isSigned = true }) {
  const missing = missingParts(folder)
  if (missing.length > 0) throw new Error(`The app misses:\n${missing.join("\n")}`)
  const problems = [
    ...wrongDetails(folder, { version, build }),
    ...updateProblems(folder, { version, build }),
    ...browserKeyProblems(folder),
    ...programsIn(folder).flatMap((program) => wrongSignature(folder, program, isSigned))
  ]
  if (problems.length > 0) throw new Error(`The app isn't right:\n${problems.join("\n")}`)
  if (isSigned) checkApp(folder)
}

function wrongDetails(folder, { version, build }) {
  const wanted = [
    ["Contents/Info.plist", "CFBundleIdentifier", IDENTITY.bundleIdentifier],
    ["Contents/Info.plist", "CFBundleShortVersionString", version],
    ["Contents/Info.plist", "CFBundleVersion", String(build)],
    ...helpers.map((helper) => [
      `${helper.folder}/Contents/Info.plist`,
      "CFBundleIdentifier",
      helper.identifier
    ])
  ]
  return wanted.flatMap(([file, key, value]) => {
    const found = valueIn(join(folder, file), key)
    return found === value ? [] : [`${file}: ${key} is ${found}, not ${value}`]
  })
}

export function updateProblems(folder, { version, build }) {
  const problems = []
  const server = JSON.parse(readFileSync(join(folder, SERVER, "BUILD.json"), "utf8"))
  if (server.version !== version || server.buildNumber !== Number(build))
    problems.push(
      `the server is ${server.version} (${server.buildNumber}), not ${version} (${build})`
    )
  const published = valueIn(join(repo, "apps/macos/Info.plist"), "SUPublicEDKey")
  const key = valueIn(join(folder, "Contents/Info.plist"), "SUPublicEDKey")
  if (!key || key !== published) problems.push("the key of the update feed isn't the published one")
  return [...problems, ...localNetworkProblems(folder)]
}

export function browserKeyProblems(folder) {
  const client = join(folder, "Contents/MacOS", IDENTITY.name)
  if (startLibrariesOf(client).includes(BROWSER_KEY_LIBRARY)) return []
  return [
    "the client doesn't load CodevisorBrowserStorage at its start, so sign-ins in the browser get lost"
  ]
}

function localNetworkProblems(folder) {
  const client = buildIdOf(join(folder, "Contents/MacOS", IDENTITY.name))
  if (client === undefined)
    return ["the client has no LC_UUID, which the permission for the local network goes by"]
  if (buildIdOf(join(folder, SERVER_PROGRAM)) === client) return []
  return [
    "the server has another LC_UUID than the client, so macOS asks for the local network twice"
  ]
}

function valueIn(file, key) {
  const words = ["-extract", key, "raw", "-o", "-", file]
  const { status, stdout } = spawnSync("plutil", words, { encoding: "utf8" })
  return status === 0 ? stdout.trim() : undefined
}

function wrongSignature(folder, program, isSigned) {
  const name = relative(folder, program)
  const signature = signatureOf(program)
  const problems = []
  const expected = entitlementsFor(name)
  if (signature.entitlements !== expected)
    problems.push(`entitlements are ${signature.entitlements}, not ${expected}`)
  const identifier = identifierFor(name)
  if (identifier !== undefined && signature.identifier !== identifier)
    problems.push(`signed as ${signature.identifier}, not ${identifier}`)
  if (!signature.architectures.includes("arm64")) problems.push("isn't for Apple silicon")
  if (isSigned) {
    if (signature.team !== IDENTITY.team) problems.push("isn't signed by our team")
    if (!signature.isHardened) problems.push("has no hardened runtime")
    if (!signature.hasTimestamp) problems.push("has no secure timestamp")
  }
  return problems.map((problem) => `${name}: ${problem}`)
}

export function signatureOf(program) {
  const { stderr } = spawnSync("codesign", ["-d", "--verbose=4", program], { encoding: "utf8" })
  const field = (key) => new RegExp(`^${key}=(.+)$`, "m").exec(stderr)?.[1]
  return {
    identifier: field("Identifier"),
    team: field("TeamIdentifier"),
    isHardened: /flags=.*\bruntime\b/.test(stderr),
    hasTimestamp: field("Timestamp") !== undefined,
    architectures: execFileSync("lipo", ["-archs", program], { encoding: "utf8" }),
    entitlements: entitlementsIn(
      execFileSync("codesign", ["-d", "--entitlements", "-", "--xml", program], {
        stdio: ["ignore", "pipe", "ignore"]
      })
    )
  }
}

function entitlementsIn(xml) {
  if (xml.length === 0) return "{}"
  const text = execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: xml })
  return JSON.stringify(JSON.parse(text))
}

const entitlementsOf = (file) =>
  entitlementsIn(execFileSync("plutil", ["-convert", "xml1", "-o", "-", file]))

function entitlementsFor(name) {
  if (name === `Contents/MacOS/${IDENTITY.name}`) return entitlementsOf(ENTITLEMENTS.app)
  if (name === `${SERVER}/bin/node`) return entitlementsOf(ENTITLEMENTS.node)
  const helper = helpers.find(({ program }) => program === name)
  return helper?.writesCode ? entitlementsOf(ENTITLEMENTS.renderer) : "{}"
}

function identifierFor(name) {
  const isTheApp = [`Contents/MacOS/${IDENTITY.name}`, SERVER_PROGRAM].includes(name)
  if (isTheApp) return IDENTITY.bundleIdentifier
  if (name === "Contents/Helpers/codevisor-update") return `${IDENTITY.bundleIdentifier}.update`
  return helpers.find(({ program }) => program === name)?.identifier
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, version, build, kind] = process.argv.slice(2)
  if (build === undefined)
    throw new Error("usage: check.mjs <Codevisor.app> <version> <build> [ad-hoc]")
  checkRelease(resolve(folder), { version, build, isSigned: kind !== "ad-hoc" })
  console.log(`${folder} is complete${kind === "ad-hoc" ? "" : " and signed"}`)
}
