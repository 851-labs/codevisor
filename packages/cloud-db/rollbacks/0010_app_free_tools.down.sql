ALTER TABLE "cloud_chat_entry" DROP COLUMN "app_free_revision";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1798696650292;
