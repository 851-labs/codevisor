import assert from "node:assert/strict"
import { test } from "node:test"

import { cloneInput, cloneUrl } from "./clone-input.mjs"

const url = "https://git.example/team/engine.git"

test("preserves enterprise hosts, nested paths, ports and repository spelling", () => {
  for (const remote of [
    "https://git.example:8443/Org/Build%20Tools/_git/App.v2__client-3",
    "git@build_host:Research/alpha+beta/Service..v2.git",
    "ssh://git@code.example:2222/~user/subgroup/Hello-world.GIT/",
    "https://[2001:db8::1]/mirror.git",
    "git@host:project"
  ]) {
    assert.deepEqual(cloneInput({ url: " " + remote + " ", name: "  " }), { url: remote })
  }
})

test("keeps internal spaces when a folder name is entered explicitly", () => {
  assert.deepEqual(cloneInput({ url, name: " Release Tools " }), { url, name: "Release Tools" })
})

test("rejects a remote before cloning when its normalized key has no valid repository", () => {
  for (const leaf of [".git", "..git", "...git", "x%20.git"]) {
    assert.throws(() => cloneInput({ url: "https://git.example/team/" + leaf, name: "Site" }))
  }
})

test("requires a directory when the server cannot derive one", () => {
  for (const leaf of [".github", "_tools", "C++", "应用", "New%20Project"]) {
    const remote = "https://git.example/org/" + leaf + ".git"
    assert.equal(cloneUrl(" " + remote + " "), remote)
    assert.throws(() => cloneInput({ url: remote }))
    assert.deepEqual(cloneInput({ url: remote, name: " App.v2_x-y " }), {
      url: remote,
      name: "App.v2_x-y"
    })
  }
})

test("URL-only verification accepts SSH repository names and rejects unsafe receipts", () => {
  assert.equal(cloneUrl(" git@host:group/_tools.git "), "git@host:group/_tools.git")
  assert.equal(cloneUrl("ssh://git@host:22/team/C++"), "ssh://git@host:22/team/C++")
  for (const value of [null, { url }, "https://token@host/repo", url + "/%2e%2e/x", url + "?"]) {
    assert.throws(() => cloneUrl(value), { message: "Invalid clone input" })
  }
})

test("rejects local, ambiguous or credential-bearing remotes without echoing input", () => {
  for (const remote of [
    "",
    "/private/example",
    "../repo.git",
    "C:\\repo",
    "file:///private/example",
    "http://host/repo",
    "git://host/repo",
    "https:///host/repo",
    "https://host",
    "https://host/",
    "https://user:secret@host/repo",
    "https://token@host/repo",
    "https://@host/repo",
    "https://user%40host/repo",
    "https://host\\@other/repo",
    "https://host:0/repo",
    "ssh://git@host:65536/repo",
    "ssh://git:secret@host/repo",
    "ssh://user@host/repo",
    "ssh://host/repo",
    "user@host:repo",
    "git@host:/private/repo",
    "git@-option:repo",
    "git@host:repo?token=secret",
    "git@host:team/../repo",
    "ssh://git@host/team/./repo",
    url + "#branch",
    url + "?",
    url + "\n",
    "\t" + url
  ]) {
    assert.throws(() => cloneInput({ url: remote, name: "safe" }), {
      message: "Invalid clone input"
    })
  }
})

test("checks raw path segments before normalization even with an explicit name", () => {
  for (const part of [
    "",
    ".",
    "..",
    "%2e.",
    "%252e%252e",
    "a%2fb",
    "a%5Cb",
    "%00",
    "%0a",
    "%23",
    "%3f",
    "%ff",
    "%zz",
    "a b",
    "a\u202eb",
    "x\ud800"
  ]) {
    assert.throws(() => cloneInput({ url: "https://host/" + part + "/repo", name: "safe" }))
  }
})

test("rejects unexpected fields, non-string inputs and unsafe directory components", () => {
  for (const raw of [
    null,
    [],
    Object.create({ url }),
    { url: [url] },
    { url, id: "other" },
    { url, homeRelativePath: "elsewhere" },
    { url, [Symbol()]: true },
    { url, name: null }
  ]) {
    assert.throws(() => cloneInput(raw))
  }
  for (const name of [".", "..", "-flag", "a/b", "a\\b", "~", "a:b", "a\0", "a\n", "%2e%2e"]) {
    assert.throws(() => cloneInput({ url, name }))
  }
})

test("bounds the URL and both explicit and derived directory names in bytes", () => {
  const name = "é".repeat(127) + "x"
  assert.deepEqual(cloneInput({ url, name }), { url, name })
  assert.throws(() => cloneInput({ url, name: name + "y" }))
  const leaf = "x".repeat(255)
  const remote = "https://host/" + leaf + ".git"
  assert.deepEqual(cloneInput({ url: remote }), { url: remote })
  assert.throws(() => cloneInput({ url: "https://host/" + leaf + "x.git" }))

  const long = "https://host/" + "é".repeat(2039) + "/repo"
  assert.deepEqual(cloneInput({ url: long }), { url: long })
  assert.throws(() => cloneInput({ url: long + "x" }))
})
