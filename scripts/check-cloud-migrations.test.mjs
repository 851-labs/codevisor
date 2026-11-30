import assert from "node:assert/strict"
import test from "node:test"

import { migrationProblems } from "./check-cloud-migrations.mjs"

const baseline = {
  tag: "0000_baseline",
  sql: `CREATE TABLE "inbox" ("id" text PRIMARY KEY NOT NULL, "user_id" text NOT NULL);
--> statement-breakpoint
ALTER TABLE "inbox" ADD CONSTRAINT "inbox_user_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id");
--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_user" ON "inbox" USING btree ("user_id");`
}

const check = (migrations, contracts = []) =>
  migrationProblems({ migrations, journalTags: migrations.map(({ tag }) => tag), contracts })

test("tables, constraints and indexes created together are additive", () => {
  assert.deepEqual(check([baseline]), [])
  assert.deepEqual(
    check([
      baseline,
      {
        tag: "0001_expand",
        sql: `ALTER TABLE "inbox" ADD COLUMN "label" text;--> statement-breakpoint
ALTER TABLE "inbox" ADD COLUMN "kind" text DEFAULT 'webhook' NOT NULL;--> statement-breakpoint
UPDATE "inbox" SET "label" = "id";`
      }
    ]),
    []
  )
})

test("changes that break the running Worker fail unless listed as a contract step", () => {
  const breaking = {
    tag: "0001_contract",
    sql: `ALTER TABLE "inbox" DROP COLUMN "label";--> statement-breakpoint
ALTER TABLE "inbox" RENAME COLUMN "kind" TO "type";--> statement-breakpoint
ALTER TABLE "inbox" ALTER COLUMN "user_id" SET DATA TYPE integer;--> statement-breakpoint
ALTER TABLE "inbox" ALTER COLUMN "label" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox" ADD COLUMN "owner" text NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_label" ON "inbox" ("label");--> statement-breakpoint
DROP TABLE "inbox";`
  }

  assert.deepEqual(
    check([baseline, breaking]).map((problem) => problem.split(":")[1].trim()),
    [
      "drops a column",
      "renames a table or column",
      "changes a column type",
      "makes a column required",
      "adds a required column without a default",
      "adds a constraint or unique index to an existing table",
      "drops a table"
    ]
  )
  assert.deepEqual(
    check([baseline, breaking], [{ migration: "0001_contract", reason: "old code is gone" }]),
    []
  )
  assert.equal(check([baseline, breaking], [{ migration: "0001_contract", reason: " " }]).length, 8)
})

test("migrations missing from the journal, or journal entries without SQL, fail", () => {
  assert.deepEqual(
    migrationProblems({
      migrations: [baseline],
      journalTags: ["0000_baseline", "0001_lost"],
      contracts: []
    }),
    ["meta/_journal.json lists 0001_lost, which has no SQL file"]
  )
  assert.match(
    migrationProblems({ migrations: [baseline], journalTags: [], contracts: [] })[0],
    /not in meta\/_journal.json/
  )
})
