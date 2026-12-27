DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM sandbox_archive_part) OR EXISTS (SELECT 1 FROM sandbox_archive WHERE part_count IS NOT NULL) THEN
    RAISE EXCEPTION 'Move or retire sandbox file backups before rollback';
  END IF;
END $$;
DROP TABLE "sandbox_archive_part";
ALTER TABLE "sandbox_archive" DROP COLUMN "part_count";
DROP TRIGGER cloud_chat_changed ON cloud_chat;
DROP FUNCTION mark_chat_for_backup();
ALTER TABLE sandbox_archive DROP COLUMN received_by;
DROP INDEX cloud_chat_backups;
ALTER TABLE cloud_chat DROP COLUMN backup_version, DROP COLUMN saved_version, DROP COLUMN backup_key, DROP COLUMN backup_retry_at;
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1798335596325;
