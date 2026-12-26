import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { test } from "node:test"

import { packageLaunch } from "../dev-package.mjs"

test("launch checks the staged client in a separate profile without inherited server or Cloud identity", () => {
  const args = ["--app", "Build/test directory", "--profile", "tmp/desktop/separate", "--connect"]
  const environment = {
    HOME: "example",
    CODEVISOR_DESKTOP_DATA: "shared",
    CODEVISOR_DESKTOP_TOKEN: "secret",
    CODEVISOR_DESKTOP_SERVER: "server",
    Codevisor_Desktop_Repo: "dev",
    HERDMAN_DATA_DIR: "private",
    CODEVISOR_DEV_INSTANCE_ID: "dev",
    CODEVISOR_DESKTOP_CLOUD: "production",
    CODEVISOR_DESKTOP_WELCOME: "1"
  }
  const { executable, env } = packageLaunch(args, environment, "darwin")
  assert.equal(executable, resolve("Build/test directory", "Contents/MacOS/Codevisor Rust Alpha"))
  assert.deepEqual(env, {
    HOME: "example",
    CODEVISOR_DESKTOP_CLOUD: "",
    CODEVISOR_DESKTOP_PICK_SERVER: "1",
    CODEVISOR_DESKTOP_DATA: resolve("tmp/desktop/separate")
  })
  for (const [os, name] of [
    ["win32", "codevisor-desktop.exe"],
    ["linux", "codevisor-desktop"]
  ]) {
    const run = packageLaunch(args.slice(0, -1), environment, os)
    assert.equal(run.executable, join(resolve(args[1]), name))
    assert.equal(run.env.CODEVISOR_DESKTOP_PICK_SERVER, undefined)
  }
  for (const invalid of [
    args.slice(0, 2),
    args.slice(2),
    [...args, "--server", "unknown"],
    [...args, "--profile", "second"]
  ]) {
    assert.throws(() => packageLaunch(invalid, environment))
  }
})
