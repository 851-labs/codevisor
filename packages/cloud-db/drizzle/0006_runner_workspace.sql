CREATE TABLE "runner_workspace" (
	"user_id" text NOT NULL,
	"id" text NOT NULL,
	"sandbox_id" text NOT NULL,
	"key_version" integer NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "runner_workspace_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "cloud_chat" ADD COLUMN "workspace_id" text;--> statement-breakpoint
ALTER TABLE "runner_workspace" ADD CONSTRAINT "runner_workspace_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "runner_workspace_placement" ON "runner_workspace" USING btree ("user_id","sandbox_id");--> statement-breakpoint
CREATE INDEX "cloud_chat_workspace" ON "cloud_chat" USING btree ("user_id","workspace_id");