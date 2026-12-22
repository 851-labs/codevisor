import { createHash } from "node:crypto"

import { z } from "zod"

import type { FetchLike } from "./env.js"

const repo = z
  .string()
  .regex(/^[\w.-]+\/[\w.-]+$/)
  .refine((s) => s.split("/").every((part) => part !== "." && part !== ".."))
const registration = z.object({ token: z.string().min(1), repos: z.array(repo).min(1).max(50) })
const repository = z.object({ id: z.number().int().positive() })

export const githubInboxKeys = async (
  body: unknown,
  request: FetchLike = fetch
): Promise<string[]> => {
  const parsed = registration.safeParse(body)
  if (!parsed.success) return []
  const { token, repos } = parsed.data
  const keys: string[] = []
  for (const slug of new Set(repos)) {
    const response = await request("https://api.github.com/repos/" + slug, {
      headers: {
        authorization: "Bearer " + token,
        "user-agent": "Codevisor",
        accept: "application/vnd.github+json"
      },
      redirect: "error",
      signal: AbortSignal.timeout(5000)
    })
    if (!response.ok) continue
    const { id } = repository.parse(await response.json())
    keys.push(createHash("sha256").update(String(id)).digest("hex"))
  }
  return keys
}
