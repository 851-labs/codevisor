CREATE TABLE "runner_file" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"project_id" text NOT NULL,
	"sealed" text NOT NULL,
	"parts" text[] DEFAULT '{}' NOT NULL,
	"expected" integer NOT NULL,
	"received" integer DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "runner_file" ADD CONSTRAINT "runner_file_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "runner_file_owner" ON "runner_file" USING btree ("user_id","project_id");