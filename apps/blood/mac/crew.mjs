import { getAsset } from "node:sea"

export async function botCrew() {
  return Buffer.from(getAsset("crew"))
}
