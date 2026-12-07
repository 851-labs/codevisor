import type { Context } from "hono"

import type { CloudEnv } from "../env.js"
import { consentScript } from "./oauth-consent-script.js"
import { page } from "./pages.js"

type Ctx = Context<{ Bindings: CloudEnv }>

export interface ConsentRequest {
  readonly clientName: string
  readonly returnsToThisComputer: boolean
  readonly accountEmail: string
}

export const consentPage = (c: Ctx, request: ConsentRequest) => {
  noStore(c)
  return page(
    c,
    "Allow access",
    <div id="consent">
      <div class="auth-heading">
        <h1 id="consent-title">Allow {request.clientName} to use your Codevisor?</h1>
        <p>It can use your machines like a Codevisor agent.</p>
        <p>
          Signed in as <span class="consent-strong">{request.accountEmail}</span>
        </p>
      </div>
      {request.returnsToThisComputer ? (
        <p class="auth-message consent-warning" role="note">
          Only allow this if you just started it.
        </p>
      ) : null}
      <p id="consent-error" class="auth-message auth-error" role="alert" hidden></p>
      <div class="consent-actions">
        <button id="consent-allow" type="button" class="auth-submit">
          <span class="auth-spinner" aria-hidden="true"></span>
          <span>Allow</span>
        </button>
        <button id="consent-deny" type="button" class="consent-deny">
          Deny
        </button>
      </div>
    </div>,
    consentScript
  )
}

export const consentUnavailablePage = (c: Ctx, clientName: string) => {
  noStore(c)
  return page(
    c,
    "Not available yet",
    <div id="consent">
      <div class="auth-heading">
        <h1>Not available for your account yet</h1>
        <p>
          {clientName} can’t connect to Codevisor with this account yet. Nothing was shared with it.
        </p>
      </div>
      <p id="consent-error" class="auth-message auth-error" role="alert" hidden></p>
      <div class="consent-actions">
        <button id="consent-deny" type="button" class="auth-submit">
          Go back to {clientName}
        </button>
      </div>
    </div>,
    consentScript
  )
}

const noStore = (c: Ctx): void => {
  c.header("Cache-Control", "no-store")
  c.header("Referrer-Policy", "no-referrer")
}
