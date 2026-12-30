const names = new Map([
  ["apple", "Apple"],
  ["github", "GitHub"]
])
const unsupported = "Couldn’t check available sign-in methods. Try again."
const expired = "Couldn’t verify this sign-in. Check your account before trying again."

function handoff(value) {
  return typeof value === "string" && /^[!-~]{1,4096}$/.test(value)
}

function issue(title, note, back) {
  return { title, note, actions: [{ title: "Check Account", run: back }], back }
}

export async function browserOptions(flow, user = null, linked = []) {
  const linking = user !== null
  const back = flow.reload
  const title = linking ? "Connect Account" : "Sign in with a Provider"
  const retry = () => browserOptions(flow, user, linked)
  const response = await flow.send("loginMethods")
  const valid = Array.isArray(response?.methods) && response.methods.every((id) => names.has(id))
  if (!valid)
    return { title, back, note: unsupported, actions: [{ title: "Try Again", run: retry }] }
  const providers = Array.from(new Set(response.methods)).filter((id) => !linked.includes(id))
  if (!providers.length)
    return {
      title,
      back,
      note: linking
        ? "All available providers are already connected."
        : "No browser sign-in methods are available."
    }
  const rows = providers.map((provider) => {
    const name = names.get(provider)
    const label = linking ? "Connect " + name : "Continue with " + name
    return {
      title: name,
      actions: [
        {
          title: label,
          provider,
          confirm: linking
            ? "Connect " +
              name +
              " to your current Codevisor account? This opens Codevisor Cloud in your browser."
            : "",
          change: () => begin(provider, label)
        }
      ]
    }
  })
  return {
    title,
    groups: [{ title: linking ? "Available Accounts" : "Available Providers", rows }],
    back,
    note: linking
      ? "Add another way to sign in to your Codevisor account."
      : "Your browser will open Codevisor Cloud. Signing in syncs plugin permissions you approved on this Mac."
  }
  async function begin(provider, label) {
    const request = { provider, userId: user?.id ?? null }
    const start = await flow.send("beginBrowser", request)
    if (linking ? !handoff(start?.link) : start?.link !== "") return issue(title, expired, back)
    return {
      title: label,
      note: "Finish in your browser. Going back or closing Settings cancels this request.",
      back,
      browser: { provider, link: start.link },
      complete: async (code) => {
        if (!handoff(code))
          return issue(title, "Browser sign-in was cancelled or couldn’t start.", back)
        const result = await flow.send("completeBrowser", { ...request, code })
        if (
          !result?.user?.id ||
          (linking && (result.user.id !== user.id || !result.providers?.includes(provider)))
        )
          return issue(title, expired, back)
        return flow.show(result)
      }
    }
  }
}
