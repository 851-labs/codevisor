import { fromBase64Url, toBase64Url } from "@codevisor/cloud-crypto"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import type { CloudEnv } from "../env.js"
import { opsVerifier } from "../realtime.js"
import { presentSecrets } from "./secret-names.js"
import { SECRET_TRANSFER_CLOSES_AT } from "./secret-window.js"
import { signSessionToken, verifiesSessionToken } from "./session-signature.js"

export const SECRET_CHECK_PATH = "/api/ops/secret-check"

export const secretCheckRoutes = new Hono<{ Bindings: CloudEnv }>()

secretCheckRoutes.post(SECRET_CHECK_PATH, bodyLimit({ maxSize: 4_096 }), async (c) => {
  if (Date.now() >= SECRET_TRANSFER_CLOSES_AT) return c.notFound()
  c.header("Cache-Control", "no-store")

  if (!(await authorized(c.env, c.req.header("authorization")))) {
    return c.json({ error: "unauthorized" }, 401)
  }

  const body = CheckBody.safeParse(await c.req.json<unknown>().catch(() => undefined))
  if (!body.success) return c.json({ error: "invalid check" }, 400)

  return c.json(await secretCheck(c.env, body.data))
})

export interface SessionSample {
  readonly value: string
  readonly signed: string
}

export interface SecretCheck {
  readonly digests: Readonly<Record<string, string>>
  readonly missing: ReadonlyArray<string>
  readonly sample: SessionSample | null
  readonly sampleVerified: boolean | null
}

const secretCheck = async (env: CloudEnv, body: CheckRequest): Promise<SecretCheck> => {
  const secrets = presentSecrets(env)
  const challenge = fromBase64Url(body.challenge)
  return {
    digests: Object.fromEntries(
      await Promise.all(
        Object.entries(secrets.values).map(async ([name, value]) => [
          name,
          await digestOf(challenge, name, value)
        ])
      )
    ),
    missing: secrets.missing,
    ...(await sessionCheck(secrets.values.BETTER_AUTH_SECRET, body.sample))
  }
}

const authorized = async (env: CloudEnv, header: string | undefined): Promise<boolean> => {
  const bearer = /^Bearer (\S+)$/.exec(header ?? "")?.[1]
  if (bearer === undefined) return false

  return (await opsVerifier(env).verifyOpsToken(bearer, "secret-check")) !== undefined
}

const sessionCheck = async (
  authSecret: string | undefined,
  sample: SessionSample | undefined
): Promise<Pick<SecretCheck, "sample" | "sampleVerified">> => {
  if (authSecret === undefined) return { sample: null, sampleVerified: null }

  const fresh = await freshSample(authSecret)
  if (sample === undefined) return { sample: fresh, sampleVerified: null }

  return { sample: fresh, sampleVerified: await sampleVerifies(authSecret, sample) }
}

const digestOf = async (challenge: Uint8Array, name: string, value: string): Promise<string> => {
  const key = await crypto.subtle.importKey(
    "raw",
    challenge,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )
  const message = new TextEncoder().encode(`codevisor-secret-check\u0000${name}\u0000${value}`)
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, message)))
}

const freshSample = async (secret: string): Promise<SessionSample> => {
  const value = toBase64Url(crypto.getRandomValues(new Uint8Array(sampleBytes)))
  return { value, signed: await signSessionToken(secret, value) }
}

const sampleVerifies = async (secret: string, sample: SessionSample): Promise<boolean> =>
  sample.signed.startsWith(`${sample.value}.`) &&
  (await verifiesSessionToken(secret, sample.signed))

const sampleBytes = 24
const challengeBytes = 32

const CheckBody = z.object({
  challenge: z.string().refine((value) => decodedLength(value) === challengeBytes),
  sample: z.object({ value: z.string().max(200), signed: z.string().max(400) }).optional()
})

type CheckRequest = z.infer<typeof CheckBody>

const decodedLength = (value: string): number => {
  try {
    return fromBase64Url(value).length
  } catch {
    return -1
  }
}
