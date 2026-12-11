DROP TABLE "sandbox_archive", "sandbox_consent", "sandbox_device", "sandbox_profile", "sandbox_record", "sandbox_secret", "sandbox_setup_log";
ALTER TABLE "machine_invite" DROP COLUMN "sandbox_id";
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796837407332;
