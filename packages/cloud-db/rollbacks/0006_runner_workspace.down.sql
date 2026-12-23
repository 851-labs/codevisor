DROP INDEX "cloud_chat_workspace";
ALTER TABLE "cloud_chat" DROP COLUMN "workspace_id";
DROP TABLE "runner_workspace";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1798043196155;
