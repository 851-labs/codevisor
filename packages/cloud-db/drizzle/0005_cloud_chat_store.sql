CREATE TABLE "cloud_chat" (
	"chat_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"device_id" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"next_position" integer DEFAULT 0 NOT NULL,
	"current_item_id" text,
	"turn_live" boolean DEFAULT false NOT NULL,
	"harness_id" text,
	"attention" text,
	"attention_settle_at" text,
	"last_seen_revision" integer DEFAULT 0 NOT NULL,
	"live_prompt_id" text,
	"sealed_values" text,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_body_chunk" (
	"chat_id" text NOT NULL,
	"item_id" text NOT NULL,
	"entry_key" text NOT NULL,
	"field" text NOT NULL,
	"position" integer NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "cloud_chat_body_chunk_chat_id_item_id_entry_key_field_position_pk" PRIMARY KEY("chat_id","item_id","entry_key","field","position")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_body_field" (
	"chat_id" text NOT NULL,
	"item_id" text NOT NULL,
	"entry_key" text NOT NULL,
	"field" text NOT NULL,
	"revision" integer NOT NULL,
	"encoding" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"chunk_count" integer NOT NULL,
	CONSTRAINT "cloud_chat_body_field_chat_id_item_id_entry_key_field_pk" PRIMARY KEY("chat_id","item_id","entry_key","field")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_entry" (
	"chat_id" text NOT NULL,
	"item_id" text NOT NULL,
	"entry_key" text NOT NULL,
	"position" integer NOT NULL,
	"revision" integer NOT NULL,
	"parent_id" text NOT NULL,
	"category" text NOT NULL,
	"phase" text,
	"text_length" integer NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "cloud_chat_entry_chat_id_item_id_entry_key_pk" PRIMARY KEY("chat_id","item_id","entry_key")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_event" (
	"chat_id" text NOT NULL,
	"revision" integer NOT NULL,
	"kind" text NOT NULL,
	"created_at" text NOT NULL,
	"chat_item_id" text,
	"sealed" text NOT NULL,
	CONSTRAINT "cloud_chat_event_chat_id_revision_pk" PRIMARY KEY("chat_id","revision")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_head" (
	"chat_id" text NOT NULL,
	"item_id" text NOT NULL,
	"parent_id" text NOT NULL,
	"entry_key" text NOT NULL,
	CONSTRAINT "cloud_chat_head_chat_id_item_id_parent_id_pk" PRIMARY KEY("chat_id","item_id","parent_id")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_item" (
	"chat_id" text NOT NULL,
	"item_id" text NOT NULL,
	"position" integer NOT NULL,
	"role" text NOT NULL,
	"status" text NOT NULL,
	"message_id" text,
	"revision" integer NOT NULL,
	"updated_at" text NOT NULL,
	"sealed" text NOT NULL,
	"renderable" boolean DEFAULT false NOT NULL,
	"rendered" text,
	CONSTRAINT "cloud_chat_item_chat_id_item_id_pk" PRIMARY KEY("chat_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_part" (
	"chat_id" text NOT NULL,
	"item_id" text NOT NULL,
	"kind" text NOT NULL,
	"revision" integer NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "cloud_chat_part_chat_id_item_id_kind_pk" PRIMARY KEY("chat_id","item_id","kind")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_prompt" (
	"chat_id" text NOT NULL,
	"prompt_id" text NOT NULL,
	"position" bigint NOT NULL,
	"state" text NOT NULL,
	"created_at" text NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "cloud_chat_prompt_chat_id_prompt_id_pk" PRIMARY KEY("chat_id","prompt_id")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_receipt" (
	"chat_id" text NOT NULL,
	"journal_id" text NOT NULL,
	"sequence" bigint NOT NULL,
	CONSTRAINT "cloud_chat_receipt_chat_id_journal_id_pk" PRIMARY KEY("chat_id","journal_id")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_route" (
	"chat_id" text NOT NULL,
	"route_key" text NOT NULL,
	"item_id" text NOT NULL,
	CONSTRAINT "cloud_chat_route_chat_id_route_key_pk" PRIMARY KEY("chat_id","route_key")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_session_state" (
	"chat_id" text NOT NULL,
	"state_key" text NOT NULL,
	"revision" integer NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "cloud_chat_session_state_chat_id_state_key_pk" PRIMARY KEY("chat_id","state_key")
);
--> statement-breakpoint
CREATE TABLE "cloud_chat_text_chunk" (
	"chat_id" text NOT NULL,
	"item_id" text NOT NULL,
	"entry_key" text NOT NULL,
	"position" integer NOT NULL,
	"char_offset" integer NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "cloud_chat_text_chunk_chat_id_item_id_entry_key_position_pk" PRIMARY KEY("chat_id","item_id","entry_key","position")
);
--> statement-breakpoint
ALTER TABLE "cloud_chat" ADD CONSTRAINT "cloud_chat_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_body_chunk" ADD CONSTRAINT "cloud_chat_body_chunk_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_body_field" ADD CONSTRAINT "cloud_chat_body_field_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_entry" ADD CONSTRAINT "cloud_chat_entry_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_event" ADD CONSTRAINT "cloud_chat_event_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_head" ADD CONSTRAINT "cloud_chat_head_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_item" ADD CONSTRAINT "cloud_chat_item_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_part" ADD CONSTRAINT "cloud_chat_part_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_prompt" ADD CONSTRAINT "cloud_chat_prompt_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_receipt" ADD CONSTRAINT "cloud_chat_receipt_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_route" ADD CONSTRAINT "cloud_chat_route_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_session_state" ADD CONSTRAINT "cloud_chat_session_state_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloud_chat_text_chunk" ADD CONSTRAINT "cloud_chat_text_chunk_chat_id_cloud_chat_chat_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."cloud_chat"("chat_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cloud_chat_user" ON "cloud_chat" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "cloud_chat_attention_settle" ON "cloud_chat" USING btree ("attention_settle_at");--> statement-breakpoint
CREATE INDEX "cloud_chat_entry_text" ON "cloud_chat_entry" USING btree ("chat_id","item_id","parent_id","category","position");--> statement-breakpoint
CREATE INDEX "cloud_chat_item_rendered" ON "cloud_chat_item" USING btree ("chat_id","renderable","position");--> statement-breakpoint
CREATE INDEX "cloud_chat_item_position" ON "cloud_chat_item" USING btree ("chat_id","position");--> statement-breakpoint
CREATE INDEX "cloud_chat_item_streaming" ON "cloud_chat_item" USING btree ("chat_id","role","status","position");--> statement-breakpoint
CREATE INDEX "cloud_chat_item_message" ON "cloud_chat_item" USING btree ("chat_id","role","message_id");--> statement-breakpoint
CREATE INDEX "cloud_chat_prompt_next" ON "cloud_chat_prompt" USING btree ("chat_id","state","position");--> statement-breakpoint
CREATE INDEX "cloud_chat_route_item" ON "cloud_chat_route" USING btree ("chat_id","item_id");