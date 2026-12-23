import { describe, expect, it } from "vitest"

import { checkPluginAccount } from "./plugin-account-check.js"
import { cloudRedirect, oauthFixture } from "./plugin-account-oauth-test-support.js"

const picker = "https://github.com/apps/codevisor-agent/installations/new"
const clientId = "agent"

const githubFixture = async (setupUrl = picker, catalogId = "dev.codevisor/github") => {
  const registered: string[] = []
  let login = "octocat"
  const installations = new Map<string, unknown[]>()
  const fixture = await oauthFixture(
    (provider) => ({
      label: "GitHub account",
      fields: [],
      oauth: provider.spec({
        provider: "github-plugin",
        client: "managed",
        redirectUrl: cloudRedirect,
        setupUrl
      })
    }),
    {},
    {
      catalogId,
      check: async (server, account) => {
        if (!account.identity) return { identity: login }
        const githubInstallations = installations.get(account.accessToken ?? "")
        if (!githubInstallations) throw new Error("GitHub unavailable")
        return checkPluginAccount(
          async () => ({ request: async () => ({ githubInstallations }) }),
          server,
          account
        )
      },
      relay: {
        signedInPage: () => undefined,
        register: async (state) => {
          registered.push(state)
          return cloudRedirect
        }
      },
      managedClients: {
        client: async () => ({ clientId, cloudCallback: true }),
        exchange: async (_, url, form) => (await fetch(url, { method: "POST", body: form })).json()
      }
    }
  )
  const { accounts, provider, server } = fixture
  const start = async (accountId?: string) =>
    new URL(
      (await accounts.startOAuth(server.id, { values: {}, ...(accountId ? { accountId } : {}) }))
        .authorizationUrl
    )

  const install = async (name: string) => {
    login = name
    const url = await start()
    expect(url.origin + url.pathname).toBe(picker)
    expect([...url.searchParams.keys()]).toEqual(["state"])
    const state = registered.at(-1)!
    const installationState = url.searchParams.get("state")!
    expect(installationState.startsWith(`${state}.`)).toBe(true)
    const challenge = installationState.slice(state.length + 1)
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: cloudRedirect,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256"
    })
    const grant = provider.authorize(`${provider.url}/authorize?${params}`)
    await accounts.completeOAuth(grant.state, grant.code)
    return accounts.list(server.id)
  }
  return { start, install, installations, ...fixture }
}

describe("GitHub account setup", () => {
  it("opens the picker, completes the original PKCE exchange, and skips installation on reauthorization", async () => {
    const { install, start, provider } = await githubFixture()
    const accounts = await install("octocat")
    expect(accounts).toMatchObject([{ identity: "octocat", status: "ok" }])
    const reauthorize = await start(accounts[0]!.id)
    expect(reauthorize.origin + reauthorize.pathname).toBe(`${provider.url}/authorize`)
    expect(reauthorize.searchParams.get("code_challenge_method")).toBe("S256")
  })

  it("keeps the account id for a second organization and separates different GitHub logins", async () => {
    const { install, accounts, server } = await githubFixture()
    const [first] = await install("octocat")
    const repeated = await install("octocat")
    const both = await install("another")
    expect(repeated.map((account) => account.id)).toEqual([first!.id])
    expect((await accounts.context(server.id, first!.id))?.accessToken).toBe("access-2")
    expect(both).toHaveLength(2)
    expect(both.map((account) => account.identity)).toEqual(
      expect.arrayContaining(["another", "octocat"])
    )
  })

  it("refreshes installations per saved login without losing either account when one lookup fails", async () => {
    const { install, installations, restarted, server, changes } = await githubFixture()
    const [first] = await install("octocat")
    await install("another")
    const organization = {
      id: "123",
      login: "acme",
      avatarUrl: "https://avatars.githubusercontent.com/u/123?v=4&s=96",
      kind: "organization",
      repositorySelection: "selected",
      suspended: false
    }
    installations.set("access-1", [organization])
    const accounts = restarted()
    const before = changes.length
    const listed = await accounts.list(server.id)
    expect(listed).toHaveLength(2)
    expect(listed.find((account) => account.id === first!.id)).toEqual({
      ...first,
      githubInstallations: [organization]
    })
    expect(listed.find((account) => account.identity === "another")).not.toHaveProperty(
      "githubInstallations"
    )
    installations.set("access-1", [])
    expect(await accounts.list(server.id)).toContainEqual({ ...first, githubInstallations: [] })
    expect(changes).toHaveLength(before)
  })

  it("never offers a third-party setup URL in place of the GitHub App", async () => {
    const { start } = await githubFixture("https://github.com.example.org/install")
    await expect(start()).rejects.toMatchObject({ status: 500 })
  })

  it("leaves unrelated plugins on the normal authorization URL", async () => {
    const { start, provider } = await githubFixture(picker, "example.mail")
    expect((await start()).origin).toBe(provider.url)
  })
})
