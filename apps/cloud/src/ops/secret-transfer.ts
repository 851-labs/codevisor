import { realtimeVerifier, type OpsToken } from "@codevisor/cloud-realtime"
import type { RealtimeDirectory } from "@codevisor/realtime"

import { sealSecrets } from "./sealed-secrets.js"
import { presentSecrets, REQUIRED_CLOUD_SECRETS, type CloudSecrets } from "./secret-names.js"
import { SECRET_TRANSFER_CLOSES_AT } from "./secret-window.js"

export const SECRET_TRANSFER_PATH = "/api/ops/secret-transfer"

export interface TransferBindings {
  readonly REALTIME_DIRECTORY: DurableObjectNamespace<RealtimeDirectory>
}

export const transferSecrets = async (
  request: Request,
  bindings: TransferBindings,
  publicKeys: string | undefined,
  now = Date.now()
): Promise<Response> => {
  if (request.method !== "POST" || now >= SECRET_TRANSFER_CLOSES_AT) return notFound()
  if (publicKeys === undefined) return notFound()

  const token = await transferToken(request, publicKeys)
  if (token?.receiverKey === undefined) return refuse(401, "unauthorized")

  const secrets = presentSecrets(bindings)
  const absent = REQUIRED_CLOUD_SECRETS.filter((name) => secrets.values[name] === undefined)
  if (absent.length > 0) return refuse(409, `this Worker has no ${absent.join(", ")}`)

  const slot = bindings.REALTIME_DIRECTORY.getByName(claimName)
  if ((await slot.record()) !== undefined) return refuse(410, "the secret transfer has already run")

  const envelope = sealedFor(token.receiverKey, token.id, secrets)
  if (envelope === undefined) return refuse(400, "invalid receiver key")

  const claimed = await slot.claim({
    transferId: token.id,
    claimedAt: new Date(now).toISOString()
  })
  if (!claimed) return refuse(410, "the secret transfer has already run")

  return Response.json(envelope, { headers: { "cache-control": "no-store" } })
}

const claimName = "ops:secret-transfer:2"

const sealedFor = (receiverKey: string, transferId: string, secrets: CloudSecrets) => {
  try {
    return sealSecrets(receiverKey, transferId, secrets)
  } catch {
    return undefined
  }
}

const transferToken = async (
  request: Request,
  publicKeys: string
): Promise<OpsToken | undefined> => {
  const bearer = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1]
  if (bearer === undefined) return undefined

  return realtimeVerifier(publicKeys).verifyOpsToken(bearer, "secret-transfer")
}

const refuse = (status: number, error: string): Response =>
  Response.json({ error }, { status, headers: { "cache-control": "no-store" } })

const notFound = (): Response => new Response("404 Not Found", { status: 404 })
