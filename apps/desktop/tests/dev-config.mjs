import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import {
  buildEnvironment,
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

test("the default UI command retains the desktop and library suites and extra Cargo arguments", () => {
  const extra = ["-p", "desktop-media", "a_filter", "--", "--only"]
  assert.deepEqual(uiTestArgs(extra), [
    ...testOptions,
    "--bins",
    "--lib",
    ...[desktop, ...libraries].flatMap((name) => ["-p", name]),
    ...extra
  ])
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

test("conflicting, missing and unrecognized UI test suites fail before starting Cargo", () => {
  for (const args of [
    ["--only"],
    ["--only", "unknown"],
    ["--only="],
    ["--only", desktop, "--only=desktop-browser"],
    ["--only", "desktop-chat", "--bins"],
    ["--workspace", "--only", desktop],
    ["--only", desktop, "-p", "desktop-ui"]
  ])
    assert.throws(() => uiTestArgs(args), /--only/)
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
