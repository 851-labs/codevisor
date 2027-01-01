import { describe, expect, it } from "vitest"

import { isTransientGitHubError } from "./github-errors.ts"
import { parseShipArguments } from "./ship-arguments.ts"

describe("parseShipArguments", () => {
  it("collects flags and pull request details", () => {
    expect(parseShipArguments(["--review", "--title", "Fix it", "--body-file", "body.md"])).toEqual(
      {
        review: true,
        takesBack: [],
        pullRequestDetails: ["--title", "Fix it", "--body-file", "body.md"]
      }
    )
  })

  it("requires a single list of distinct PR numbers", () => {
    for (const value of ["", "0", "1,", "1,1", "1,abc", "#2"]) {
      expect(() => parseShipArguments(["--takes-back", value])).toThrow(/--takes-back/)
    }
    expect(() => parseShipArguments(["--takes-back", "1", "--takes-back", "2"])).toThrow(
      /--takes-back/
    )
  })

  it("rejects unknown arguments and details without a value", () => {
    expect(() => parseShipArguments(["--bogus"])).toThrow(/unknown argument --bogus/)
    expect(() => parseShipArguments(["--title"])).toThrow(/unknown argument --title/)
  })
})

describe("isTransientGitHubError", () => {
  it("retries GitHub outages but not request errors", () => {
    expect(isTransientGitHubError("GraphQL: Something went wrong while executing your query")).toBe(
      true
    )
    expect(isTransientGitHubError("error connecting to api.github.com")).toBe(true)
    expect(isTransientGitHubError("HTTP 422: Validation Failed")).toBe(false)
  })
})
