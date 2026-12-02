import { generateDeviceKeyPair, toBase64Url } from "@codevisor/cloud-crypto"
import type { RealtimeSigner } from "@codevisor/cloud-realtime"
import { z } from "zod"

import { openSecrets, SealedSecretsBody } from "./sealed-secrets.js"
import { SECRET_CHECK_PATH, type SecretCheck, type SessionSample } from "./secret-check.js"
import type { CloudSecrets } from "./secret-names.js"
import type { SecretSink } from "./secret-sinks.js"
import { SECRET_TRANSFER_PATH } from "./secret-transfer.js"

export interface TransferReport {
  readonly transferred: ReadonlyArray<string>
  readonly missing: ReadonlyArray<string>
  readonly sinks: ReadonlyArray<string>
}

export const transferCloudSecrets = async (
  signer: RealtimeSigner,
  sourceUrl: string,
  sinks: ReadonlyArray<SecretSink>
): Promise<TransferReport> => {
  for (const sink of sinks) await checked(sink)
  await workerIsReady(signer, sourceUrl)

  const secrets = await receiveSecrets(signer, sourceUrl)
  const failures = await writeEverywhere(sinks, secrets)
  if (failures.length > 0) throw new Error(failures.join("\n"))
  return {
    transferred: Object.keys(secrets.values),
    missing: secrets.missing,
    sinks: sinks.map((sink) => sink.name)
  }
}

export interface VerifyReport {
  readonly matching: ReadonlyArray<string>
  readonly mismatched: ReadonlyArray<string>
  readonly onlyAtSource: ReadonlyArray<string>
  readonly onlyAtTarget: ReadonlyArray<string>
  readonly sourceSignatureVerifiesAtTarget: boolean
  readonly targetSignatureVerifiesAtSource: boolean
}

export const verifyCloudSecrets = async (
  signer: RealtimeSigner,
  sourceUrl: string,
  targetUrl: string
): Promise<VerifyReport> => {
  const challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
  const source = await checkSecrets(signer, sourceUrl, challenge)
  const target = await checkSecrets(signer, targetUrl, challenge, source.sample)
  const sourceAgain = await checkSecrets(signer, sourceUrl, challenge, target.sample)
  return {
    ...compareDigests(source.digests, target.digests),
    sourceSignatureVerifiesAtTarget: target.sampleVerified === true,
    targetSignatureVerifiesAtSource: sourceAgain.sampleVerified === true
  }
}

export const verified = (report: VerifyReport): boolean =>
  report.mismatched.length === 0 &&
  report.onlyAtSource.length === 0 &&
  report.sourceSignatureVerifiesAtTarget &&
  report.targetSignatureVerifiesAtSource

const checked = async (sink: SecretSink): Promise<void> => {
  try {
    await sink.check()
  } catch (cause) {
    throw new Error(`${sink.name} isn't ready, so the Worker wasn't called: ${messageOf(cause)}`, {
      cause
    })
  }
}

const workerIsReady = async (signer: RealtimeSigner, sourceUrl: string): Promise<void> => {
  const token = await signer.opsToken({
    purpose: "secret-transfer",
    id: crypto.randomUUID(),
    receiverKey: unusableReceiverKey
  })
  const response = await fetch(`${sourceUrl}${SECRET_TRANSFER_PATH}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` }
  })
  if (response.status === 400) return
  throw new Error(
    `The Worker isn't ready for the transfer: ${workerRefusals[response.status] ?? `it answered ${response.status}`}`
  )
}

const unusableReceiverKey = "preflight"

const workerRefusals: Readonly<Record<number, string>> = {
  401: "it doesn't accept this REALTIME_SIGNING_KEY",
  404: "the transfer route is closed or missing",
  409: "it lacks BETTER_AUTH_SECRET or REALTIME_SIGNING_KEY",
  410: "its one transfer has already been used"
}

const writeEverywhere = async (
  sinks: ReadonlyArray<SecretSink>,
  secrets: CloudSecrets
): Promise<string[]> => {
  const failures: string[] = []
  for (const sink of sinks) {
    await withRetries(() => sink.write(secrets)).catch((cause: unknown) => {
      failures.push(`${sink.name}: ${messageOf(cause)}`)
    })
  }
  return failures
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const receiveSecrets = async (signer: RealtimeSigner, sourceUrl: string): Promise<CloudSecrets> => {
  const receiver = generateDeviceKeyPair()
  const transferId = crypto.randomUUID()
  const token = await signer.opsToken({
    purpose: "secret-transfer",
    id: transferId,
    receiverKey: receiver.publicKey
  })
  const response = await fetch(`${sourceUrl}${SECRET_TRANSFER_PATH}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` }
  })
  if (!response.ok) throw new Error(`The Worker refused the transfer (${response.status})`)

  const envelope = SealedSecretsBody.parse(await response.json())
  if (envelope.transferId !== transferId) throw new Error("The Worker answered another transfer")
  return openSecrets(receiver.secretKey, envelope)
}

const checkSecrets = async (
  signer: RealtimeSigner,
  url: string,
  challenge: string,
  sample?: SessionSample | null
): Promise<SecretCheck> => {
  const token = await signer.opsToken({ purpose: "secret-check", id: crypto.randomUUID() })
  const response = await fetch(`${url}${SECRET_CHECK_PATH}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ challenge, ...(sample == null ? {} : { sample }) })
  })
  if (!response.ok) throw new Error(`${url} refused the secret check (${response.status})`)
  return CheckBody.parse(await response.json())
}

const compareDigests = (
  source: Readonly<Record<string, string>>,
  target: Readonly<Record<string, string>>
) => {
  const names = [...new Set([...Object.keys(source), ...Object.keys(target)])].toSorted()
  return {
    matching: names.filter((name) => source[name] !== undefined && source[name] === target[name]),
    mismatched: names.filter(
      (name) =>
        source[name] !== undefined && target[name] !== undefined && source[name] !== target[name]
    ),
    onlyAtSource: names.filter((name) => target[name] === undefined),
    onlyAtTarget: names.filter((name) => source[name] === undefined)
  }
}

const withRetries = async (write: () => Promise<void>, attempts = 3): Promise<void> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write()
    } catch (cause) {
      if (attempt >= attempts) throw cause
      await new Promise((resolve) => setTimeout(resolve, attempt * 2_000))
    }
  }
}

const Sample = z.object({ value: z.string(), signed: z.string() })

const CheckBody = z.object({
  digests: z.record(z.string(), z.string()),
  missing: z.array(z.string()),
  sample: Sample.nullable(),
  sampleVerified: z.boolean().nullable()
})
