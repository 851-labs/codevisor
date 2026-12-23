# GitHub for Codevisor

Choose **Add Account** in the GitHub plugin. Pick your personal account or organization, then choose the repositories to share with [Codevisor Agent](https://github.com/apps/codevisor-agent/installations/new). GitHub continues to authorization in the same tab. To add another organization, use **Add Account** again with the same GitHub login.

**Sign Out** removes the login from Codevisor and uninstalls Codevisor Agent from the personal GitHub account. Organization installations stay in place. If removal can’t be confirmed, check [Installed GitHub Apps](https://github.com/settings/installations) on the personal account.

Tools run with the access shared by the app and the selected user. GitHub can deny operations in the REST catalog if the app lacks permissions.

## Following a pull request

Use the number returned by `create_pull_request` and the same account for the subscription.

```js
await events.subscribe({
  plugin: "GitHub",
  event: "pull_request.ci_result",
  arguments: { repo: "owner/repo", number: 42 },
  once: true,
  note: "Report the result and inspect failed job logs."
})
```

The watch checks immediately and follows the latest revision. It wakes on the first failure, a final CI verdict or PR closure. Use `pull_request.ci_completed` to wait for all selected checks. Use `checks: "required"` only on branches with required checks. A watch with no reported checks stays pending.

Use `issue.opened` and `pull_request.opened` for repository triage. Use `workflow_run.completed` with a workflow filename and head SHA for a specific build. Signed webhooks trigger a fresh GitHub lookup. Once per minute the plugin also checks PR readiness, CI, new issues, new PRs and the latest 100 workflow runs. Other events depend on live webhooks. Realtime supports up to 50 watched repositories per account per device.

## Operator setup

The existing Codevisor login app is independent. Register the public plugin app once under 851-labs using a new file outside the repository.

```sh
bun run setup:github-oauth --plugin --prod --org 851-labs --out "$HOME/.codevisor-dev-secrets/github-plugin-851-labs.json"
```

In the app’s **Display information** settings, upload [the GitHub App logo](./codevisor-agent.png) at full crop and set the badge background to `#000000`. The 512 × 512 PNG uses the [standalone Codevisor mark](../../packages/swift/CodevisorUI/Symbols/codevisor-mark.svg) on solid black. GitHub adds the circular frame and padding.

Store the client ID and secret in the cloud service as `GITHUB_PLUGIN_CLIENT_ID` and `GITHUB_PLUGIN_CLIENT_SECRET`. Set `CODEVISOR_GITHUB_WEBHOOK_SECRET` in the `cloud-production` GitHub Actions environment. The deploy workflows pass it to Realtime as `GITHUB_PLUGIN_WEBHOOK_SECRET`. Store the app’s PEM signing key as `GITHUB_PLUGIN_PRIVATE_KEY` in Codevisor Cloud and keep its backup in the team vault. Only Cloud uses this key to look up and remove the verified personal installation during sign-out. Missing credentials or a failed lookup leave the installation untouched and Codevisor still signs out locally. The manifest sets the OAuth callback, setup URL and webhook URL. For an existing app, after deploying Cloud, set **Setup URL** to `https://cloud.codevisor.dev/oauth/plugins/github/setup`, enable **Redirect on update**, and leave **Request user authorization (OAuth) during installation** off. The setup redirect continues the original PKCE sign-in. Deploy both services before testing sign-in and delivery.

## Updating the tool catalog

From the repository root run the following commands after updating the GitHub REST snapshot or tool definitions.

```sh
bun run --cwd plugins/github tools:snapshot
bun run --cwd plugins/github build
node plugins/github/scripts/catalog.mjs
bunx oxfmt --write plugins/github/src/operations.json plugins/github/server.json
bun run --cwd plugins/github test
```
