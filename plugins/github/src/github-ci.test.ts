import { expect, it } from "vitest"

import type { GitHubApi } from "./github-api.js"
import { pullChecks } from "./github-ci.js"

const input = { repo: "demo/widgets", number: 3, checks: "required" } as const
const build = { name: "build", isRequired: true, conclusion: "SUCCESS" }
const optional = { name: "preview", isRequired: false, conclusion: "FAILURE" }
const rules = [
  { type: "required_status_checks", parameters: { required_status_checks: [{ context: "build" }] } }
]
it("uses the test merge revision and considers optional failures only for all checks", async () => {
  const api: GitHubApi = {
    request: async () => rules,
    graphql: async (_, variables) => {
      if (variables.after === "page2") return { node: { contexts: { nodes: [optional] } } }
      return {
        repository: {
          pullRequest: {
            headRefOid: "head",
            baseRefName: "main",
            statusCheckRollup: { contexts: { nodes: [{ ...build, conclusion: "FAILURE" }] } },
            potentialMergeCommit: {
              oid: "merged",
              statusCheckRollup: {
                id: "rollup",
                contexts: { nodes: [build], pageInfo: { hasNextPage: true, endCursor: "page2" } }
              }
            }
          }
        }
      }
    }
  }
  expect(await pullChecks(api, input)).toMatchObject({
    headSha: "head",
    sha: "merged",
    result: "passed",
    complete: true,
    failed: []
  })
  expect(await pullChecks(api, { ...input, checks: "all" })).toMatchObject({
    result: "failed",
    failed: [{ name: "preview" }]
  })
})
it("waits for missing required checks even after another required check succeeds", async () => {
  const api: GitHubApi = {
    request: async () => rules,
    graphql: async () => ({
      repository: {
        pullRequest: {
          headRefOid: "head",
          baseRefName: "main",
          statusCheckRollup: { contexts: { nodes: [{ ...build, name: "lint" }] } }
        }
      }
    })
  }
  expect(await pullChecks(api, input)).toMatchObject({
    result: "pending",
    complete: false,
    missing: [{ name: "build" }]
  })
})
