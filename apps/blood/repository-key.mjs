import { isIPv6 } from "node:net"

export function identityKey(value) {
  if (typeof value !== "string") return undefined
  const url = value.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    if (!URL.canParse(url)) return undefined
    const parsed = new URL(url)
    return normalizedKey(parsed.hostname, decodeURIComponent(parsed.pathname))
  }
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(url)
  return scp ? normalizedKey(scp[1], scp[2]) : undefined
}

function normalizedKey(hostname, pathname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  const path = pathname
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+/, "")
    .replace(/^~\/?/, "")
    .toLowerCase()
  return host && path ? host + "/" + path : undefined
}

export function repositoryPart(part) {
  if (part === "." || part === ".." || part !== part.trim()) return false
  return /^[\p{L}\p{M}\p{N}._+~ -]+$/u.test(part)
}

export function validRepository(key) {
  if (typeof key !== "string" || key !== key.toLowerCase()) return false
  const [host, ...parts] = key.split("/")
  if (!isIPv6(host) && (!repositoryPart(host) || /[ ~]/.test(host))) return false
  return parts.length > 0 && parts.every(repositoryPart)
}
