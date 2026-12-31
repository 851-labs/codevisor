import { validId, timestamp } from "./records.mjs"

export function remoteFeedRoute(path, method) {
  if (typeof path !== "string" || path.length > 256) return false
  if (path.startsWith("feed/posts/")) {
    const tail = path.slice("feed/posts/".length)
    if (method === "PUT") return tail.endsWith("/like") && validId(tail.slice(0, -5))
    return (method === "GET" || method === "DELETE") && validId(tail)
  }
  if (method === "POST") return path === "feed/posts"
  if (method !== "GET") return false
  if (path === "feature-flags" || path === "feed/people" || path === "feed?limit=20") return true
  const prefix = "feed?limit=20&before="
  if (!path.startsWith(prefix)) return false
  try {
    const at = decodeURIComponent(path.slice(prefix.length))
    return (
      timestamp(at) &&
      at[10] === "T" &&
      at.endsWith("Z") &&
      path === prefix + encodeURIComponent(at)
    )
  } catch {
    return false
  }
}
