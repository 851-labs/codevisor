CREATE TABLE "sandbox_archive_part" (
	"key" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"sandbox_id" text,
	"chat_id" text,
	"digest" text NOT NULL,
	"ready" boolean DEFAULT false NOT NULL,
	"created_at" bigint NOT NULL,
	"archive_at" bigint
);
--> statement-breakpoint
ALTER TABLE "cloud_chat" ADD COLUMN "backup_version" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "cloud_chat" ADD COLUMN "saved_version" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cloud_chat" ADD COLUMN "backup_key" text;--> statement-breakpoint
ALTER TABLE "cloud_chat" ADD COLUMN "backup_retry_at" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sandbox_archive" ADD COLUMN "part_count" integer;--> statement-breakpoint
ALTER TABLE "sandbox_archive" ADD COLUMN "received_by" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "sandbox_archive_part" ADD CONSTRAINT "sandbox_archive_part_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sandbox_archive_part_owner" ON "sandbox_archive_part" USING btree ("user_id","sandbox_id","digest");--> statement-breakpoint
CREATE UNIQUE INDEX "sandbox_archive_part_chat" ON "sandbox_archive_part" USING btree ("user_id","chat_id","digest");--> statement-breakpoint
CREATE INDEX "sandbox_archive_part_created" ON "sandbox_archive_part" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "cloud_chat_backups" ON "cloud_chat" USING btree ("backup_retry_at","updated_at") WHERE "cloud_chat"."backup_version" > "cloud_chat"."saved_version";
--> statement-breakpoint
CREATE FUNCTION mark_chat_for_backup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.backup_version := OLD.backup_version + 1;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER cloud_chat_changed BEFORE UPDATE OF revision, sealed_values, updated_at, device_id, workspace_id, turn_live, live_prompt_id ON cloud_chat
FOR EACH ROW EXECUTE FUNCTION mark_chat_for_backup();
