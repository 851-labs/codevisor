import { createHash } from "node:crypto"
import { basename, join } from "node:path"

export const alpha = {
  name: "Codevisor Rust Alpha",
  identifier: "com.851labs.Codevisor.Rust.Alpha",
  scheme: "codevisor-dev-d45f39c0ae"
}

export function defaultProfile(repo) {
  return join(repo, "tmp/desktop", identity(repo))
}

export function developmentBundle(repo, profile, cloud) {
  const instance = basename(repo) || "Development"
  const custom = profile !== defaultProfile(repo)
  const key = custom ? "rust:" + repo + "\0" + profile : "rust:" + repo
  const digest = identity(key)
  const scheme = "codevisor-dev-" + digest.slice(0, 10)
  if (scheme === alpha.scheme) throw new Error("Reserved desktop callback scheme")

  const suffix = custom ? "." + digest : ""
  const identifier = "com.851labs.Codevisor.Rust.Development." + identity(repo) + suffix
  const name = "Codevisor Rust (" + instance.replace(/[^\w .-]/g, "_") + ")" + suffix
  const launch = { profile: custom ? profile : null, cloud: localOrigin(cloud) }
  return { name, identifier, scheme, launch }
}

function identity(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12)
}

function localOrigin(value) {
  if (typeof value !== "string") return ""
  if (!URL.canParse(value)) return ""
  const url = new URL(value)
  if (url.protocol !== "http:" || !url.port || url.port === "0") return ""
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return ""
  if (value !== url.origin && value !== url.origin + "/") return ""
  return url.origin
}
