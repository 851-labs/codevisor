import { isDeepStrictEqual } from "node:util"

export function pluginGuideAction(entry, guide, index) {
  if (!Number.isInteger(index)) return undefined
  const provider = providers.get(entry?.id)
  if (!provider || !matchesEntry(entry, provider)) return undefined

  const step = provider.steps[index]
  if (!step?.link || !matchesGuide(entry.accounts.guide, guide, provider.steps)) return undefined

  const { title } = step.link
  const { pluginGuide } = step
  if (pluginGuide !== "slack") return { title, pluginGuide }

  const manifest = slackManifest(guide.steps[index].link.url)
  if (!manifest) return undefined
  return { title, pluginGuide, manifest }
}

function matchesEntry(entry, provider) {
  return (
    entry.name === provider.name &&
    entry.publisher === "dev.codevisor" &&
    entry.source === "first-party" &&
    typeof entry.version === "string" &&
    entry.version.length > 0 &&
    entry.transport === "stdio" &&
    entry.url === undefined &&
    isDeepStrictEqual(entry.install, { kind: "bundled" }) &&
    entry.accounts?.oauth === undefined &&
    Array.isArray(entry.accounts?.guide?.steps)
  )
}

const accountIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function matchesGuide(source, guide, steps) {
  if (typeof guide?.accountId !== "string" || !accountIdPattern.test(guide.accountId)) return false
  if (!Array.isArray(guide.steps) || guide.steps.length !== steps.length) return false
  if (source.steps.length !== steps.length) return false
  if (typeof source.title !== "string" || typeof source.summary !== "string") return false
  const { title, summary } = source
  if (!isDeepStrictEqual(source, { title, summary, steps: source.steps })) return false
  const expected = { accountId: guide.accountId, title, summary, steps: guide.steps }
  if (!isDeepStrictEqual(guide, expected)) return false

  return steps.every((step, index) => matchesStep(step, source.steps[index], guide.steps[index]))
}

function matchesStep(step, source, resolved) {
  if (typeof source?.title !== "string" || typeof source.detail !== "string") return false
  const expected = { title: source.title, detail: source.detail }
  if (typeof source.hint === "string") expected.hint = source.hint
  if (typeof source.symbol === "string") expected.symbol = source.symbol
  if (step.link) expected.link = step.link
  const fields = step.fields ?? []
  if (source.fields !== undefined || step.fields) expected.fields = fields
  if (!isDeepStrictEqual(source, expected)) return false

  expected.fields = fields
  if (step.pluginGuide === "slack") {
    expected.link = { title: step.link.title, url: resolved?.link?.url }
  }
  return isDeepStrictEqual(resolved, expected)
}

const inboxIdPattern = /^[\w-]{21}[AQgw]$/

function slackManifest(url) {
  if (typeof url !== "string") return undefined
  if (!url.startsWith(slackPrefix) || !url.endsWith(manifestEnd)) return undefined

  const inbox = url.slice(slackPrefix.length, -manifestEnd.length)
  if (!inboxIdPattern.test(inbox)) return undefined

  return manifestStart + inbox + manifestEnd
}

const slackLink = {
  title: "Create Slack App",
  url: "https://api.slack.com/apps?new_app=1",
  query: {
    manifest_json: {
      display_information: {
        name: "Codevisor",
        description: "Lets your Codevisor agents read Slack and post as you, with your approval.",
        background_color: "#1c1c1e"
      },
      oauth_config: {
        scopes: {
          user: [
            "channels:history",
            "channels:read",
            "chat:write",
            "files:read",
            "files:write",
            "groups:history",
            "groups:read",
            "im:history",
            "im:read",
            "im:write",
            "mpim:history",
            "mpim:read",
            "reactions:read",
            "reactions:write",
            "search:read",
            "users:read",
            "users:read.email"
          ]
        }
      },
      settings: {
        event_subscriptions: {
          request_url: "{{ingress.slack}}",
          user_events: [
            "message.channels",
            "message.groups",
            "message.im",
            "message.mpim",
            "reaction_added"
          ]
        },
        org_deploy_enabled: false,
        socket_mode_enabled: false,
        token_rotation_enabled: false
      }
    }
  }
}

const template = JSON.stringify(slackLink.query.manifest_json)
const [beforeHook, afterHook] = template.split("{{ingress.slack}}")
const manifestStart = encodeURIComponent(beforeHook + "https://cloud.codevisor.dev/hooks/i/")
const manifestEnd = encodeURIComponent(afterHook)
const slackPrefix = slackLink.url + "&manifest_json=" + manifestStart

const providers = new Map([
  [
    "dev.codevisor/1password",
    {
      name: "1Password",
      steps: [
        {
          pluginGuide: "password",
          link: {
            title: "Open 1Password",
            url: "https://start.1password.com/developer-tools/infrastructure-secrets/serviceaccount/"
          }
        },
        { fields: ["serviceAccountToken"] }
      ]
    }
  ],
  [
    "dev.codevisor/gmail-imap",
    {
      name: "Gmail",
      steps: [
        { fields: ["email"] },
        {
          pluginGuide: "google-verify",
          link: {
            title: "Open 2-Step Verification",
            url: "https://myaccount.google.com/signinoptions/twosv?authuser={{fields.email}}"
          }
        },
        {
          pluginGuide: "google-password",
          link: {
            title: "Create App Password",
            url: "https://myaccount.google.com/apppasswords?authuser={{fields.email}}"
          }
        },
        { fields: ["appPassword"] }
      ]
    }
  ],
  [
    "dev.codevisor/slack",
    {
      name: "Slack",
      steps: [
        { pluginGuide: "slack", link: slackLink },
        { fields: ["signingSecret"] },
        { fields: ["userToken"] }
      ]
    }
  ]
])
