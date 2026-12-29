CREATE TABLE "ios_release" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"machine_id" text NOT NULL,
	"digest" text NOT NULL,
	"title" text NOT NULL,
	"bundle_id" text NOT NULL,
	"version" text NOT NULL,
	"size" integer NOT NULL,
	"parts" text[] DEFAULT '{}' NOT NULL,
	"received" integer DEFAULT 0 NOT NULL,
	"expires_at" bigint NOT NULL,
	CONSTRAINT "ios_release_digest_unique" UNIQUE("digest")
);
--> statement-breakpoint
ALTER TABLE "ios_release" ADD CONSTRAINT "ios_release_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ios_release_owner" ON "ios_release" USING btree ("user_id","expires_at");--> statement-breakpoint
CREATE INDEX "ios_release_expiry" ON "ios_release" USING btree ("expires_at");