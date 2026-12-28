import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import {
  buildEnvironment,
  cargoArgs,
  developmentCloud,
  macInfoPlist,
  softwareRendering,
  uiTestArgs
} from "../dev-config.mjs"

const testOptions = ["test", "--locked", "--all-features"]
const desktop = "codevisor-desktop"
const libraries = [
  "desktop-ui",
  "desktop-icons",
  "desktop-chat",
  "desktop-bots",
  "desktop-browser",
  "desktop-transcript",
  "desktop-inspector",
  "desktop-syntax",
  "desktop-projects",
  "desktop-settings"
]

test("UI commands share the default targets and preserve extra Cargo arguments", () => {
  const extra = ["-p", "desktop-media", "a_filter", "--", "--only"]
  for (const command of ["test", "check", "clippy"]) {
    assert.deepEqual(cargoArgs(command + "-ui", extra), [
      command,
      "--locked",
      "--all-features",
      "--bins",
      "--lib",
      ...[desktop, ...libraries].flatMap((name) => ["-p", name]),
      ...extra
    ])
  }
})

test("raw Cargo commands bypass UI selection", () => {
  const args = ["-p", "desktop-chat", "--", "--only=unknown"]
  assert.deepEqual(cargoArgs("test", args), ["test", ...args])
})

test("focused suites keep the desktop feature graph and only run the requested test target", () => {
  assert.deepEqual(uiTestArgs(["--only", desktop]), [...testOptions, "-p", desktop, "--bins"])
  for (const name of [...libraries, "desktop-core", "desktop-media"]) {
    const args = ["--offline", "--only", name, "copy", "--", "--exact", "--nocapture"]
    const expected = [
      ...testOptions,
      "-p",
      desktop,
      "--lib",
      "-p",
      name,
      "--offline",
      "copy",
      "--",
      "--exact",
      "--nocapture"
    ]
    assert.deepEqual(uiTestArgs(args), expected)
    assert.deepEqual(uiTestArgs(["--only=" + name, "--offline", ...args.slice(3)]), expected)
  }
})

test("repeated selectors keep library order and leave test filters and harness flags intact", () => {
  const forwarded = ["--", "--only=unknown", "--bins", "--exact"]
  const args = ["--only=desktop-transcript", "--offline", "--only", "desktop-chat", "copy"]
  assert.deepEqual(cargoArgs("test-ui", [...args, ...forwarded]), [
    ...testOptions,
    "-p",
    desktop,
    "--lib",
    "-p",
    "desktop-transcript",
    "-p",
    "desktop-chat",
    "--offline",
    "copy",
    ...forwarded
  ])
})

test("check and clippy can select desktop binaries alongside extra libraries", () => {
  const args = ["--only", "desktop-media", "--only=" + desktop, "--only=desktop-core"]
  const targets = ["-p", desktop, "--bins", "--lib", "-p", "desktop-media", "-p", "desktop-core"]
  const options = ["--locked", "--all-features", ...targets]
  const lint = ["--no-deps", "--", "-D", "warnings"]
  assert.deepEqual(cargoArgs("check-ui", args), ["check", ...options])
  assert.deepEqual(cargoArgs("clippy-ui", [...args, ...lint]), ["clippy", ...options, ...lint])
})

test("missing, duplicate and unrecognized UI packages fail before starting Cargo", () => {
  for (const args of [
    ["--only"],
    ["--only", "unknown"],
    ["--only="],
    ["--only", desktop, "--only", "--", "desktop-chat"],
    ["--only", desktop, "--only=unknown"],
    ["--only", desktop, "--only", desktop],
    ["--only=desktop-chat", "--only", desktop, "--only", "desktop-chat"]
  ])
    assert.throws(() => uiTestArgs(args), /--only/)
})

test("focused UI packages reject competing Cargo package and target selectors", () => {
  for (const args of [
    ["--only", "desktop-chat", "--bins"],
    ["--workspace", "--only", desktop],
    ["--only", desktop, "-p", "desktop-ui"],
    ["--only=desktop-chat", "-pdesktop-ui"],
    ["--package=desktop-ui", "--only", desktop],
    ["--only", desktop, "--lib", "--only=desktop-browser"],
    ["--only", desktop, "--all-targets"],
    ["--only", desktop, "--test=development"],
    ["--only", desktop, "--example=preview"],
    ["--only", desktop, "--benches"],
    ["--only", desktop, "--doc"]
  ])
    assert.throws(() => uiTestArgs(args), /package or target selectors/)
})

test("the worktree launcher discovers only the local development Cloud origin", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "rust-dev-cloud-"))
  t.after(() => rmSync(repo, { force: true, recursive: true }))
  const data = join(repo, "tmp/.codevisor/data")
  mkdirSync(data, { recursive: true })
  const path = join(data, "cloud-endpoints.json")
  assert.equal(developmentCloud(repo), undefined)
  const localApi = "http://127.0.0.1:18701"
  writeFileSync(path, JSON.stringify({ serverUrl: "http://localhost:47701/", api: localApi }))
  assert.equal(developmentCloud(repo), "http://localhost:47701")
  writeFileSync(path, JSON.stringify({ serverUrl: "https://cloud.example.test", api: localApi }))
  assert.equal(developmentCloud(repo), undefined)
  writeFileSync(path, "{")
  assert.equal(developmentCloud(repo), undefined)
  for (const api of [
    "https://cloud.example.test",
    "http://user@127.0.0.1:3000",
    "http://localhost:3000/untrusted",
    "http://localhost.example.test:3000",
    "http://127.0.0.1:3000/?token=invalid"
  ]) {
    writeFileSync(path, JSON.stringify({ api }))
    assert.equal(developmentCloud(repo), undefined)
  }
  for (const api of ["http://localhost:3000", "http://127.0.0.1:18701", "http://[::1]:4000"]) {
    writeFileSync(path, JSON.stringify({ api, realtime: "http://127.0.0.1:5023" }))
    assert.equal(developmentCloud(repo), api)
  }
})

test("builds do not receive a token intended for the launched app", () => {
  const launch = { CODEVISOR_DESKTOP_TOKEN: "test", CARGO_TARGET_DIR: "/target" }
  assert.deepEqual(buildEnvironment(launch), { CARGO_TARGET_DIR: "/target" })
  assert.equal(launch.CODEVISOR_DESKTOP_TOKEN, "test")
})

test("the Rust app can browse HTTP development pages without a global transport exception", () => {
  const xml = macInfoPlist(
    "Codevisor Rust Alpha",
    "com.851labs.Codevisor.Rust.Alpha",
    "codevisor-dev-1234567890"
  )
  assert.match(
    xml,
    /<key>NSAppTransportSecurity<\/key><dict><key>NSAllowsArbitraryLoadsInWebContent<\/key><true\/><\/dict>/
  )
  assert.doesNotMatch(xml, /<key>NSAllowsArbitraryLoads<\/key>/)
  assert.match(xml, /<string>codevisor-dev-1234567890<\/string>/)
  assert.doesNotMatch(xml, /<string>codevisor<\/string>/)
})

test("software rendering on X11 and XWayland uses Mesa OpenGL", () => {
  for (const GDK_BACKEND of [undefined, "*", "x11,wayland"]) {
    const env = { DISPLAY: ":99", WAYLAND_DISPLAY: "w", GDK_BACKEND }
    assert.deepEqual(
      softwareRendering(env, "x64", () => false),
      {
        LIBGL_ALWAYS_SOFTWARE: "1",
        VK_DRIVER_FILES: "/dev/null",
        VK_ICD_FILENAMES: "/dev/null"
      }
    )
  }
})

test("native Wayland selects Lavapipe for the host architecture", () => {
  const path = "/usr/share/vulkan/icd.d/lvp_icd.aarch64.json"
  for (const env of [
    { WAYLAND_DISPLAY: "w" },
    { WAYLAND_SOCKET: "7" },
    { DISPLAY: ":99", WAYLAND_DISPLAY: "w", GDK_BACKEND: "wayland,x11" }
  ]) {
    const available = (name) => name === path
    const flags = softwareRendering(env, "arm64", available)
    assert.equal(flags.VK_DRIVER_FILES, path)
    assert.equal(flags.VK_ICD_FILENAMES, path)
    assert.throws(() => softwareRendering(env, "x64", available), /Lavapipe/)
    assert.equal(
      softwareRendering(env, "x64", (name) => name.endsWith("/lvp_icd.json")).VK_DRIVER_FILES,
      "/usr/share/vulkan/icd.d/lvp_icd.json"
    )
  }
})
