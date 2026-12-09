CREATE TABLE "sandbox_archive" (
	"user_id" text NOT NULL,
	"sandbox_id" text NOT NULL,
	"sealed" text NOT NULL,
	"bytes" integer NOT NULL,
	"created_at" bigint NOT NULL,
	"claimed_by" text,
	"claimed_at" bigint,
	CONSTRAINT "sandbox_archive_user_id_sandbox_id_pk" PRIMARY KEY("user_id","sandbox_id")
);
--> statement-breakpoint
CREATE TABLE "sandbox_consent" (
	"user_id" text PRIMARY KEY NOT NULL,
	"statement_version" integer NOT NULL,
	"agreed_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sandbox_device" (
	"user_id" text NOT NULL,
	"device_id" text NOT NULL,
	"public_key" text NOT NULL,
	"name" text,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "sandbox_device_user_id_device_id_pk" PRIMARY KEY("user_id","device_id")
);
--> statement-breakpoint
CREATE TABLE "sandbox_profile" (
	"user_id" text NOT NULL,
	"id" text NOT NULL,
	"profile" text NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "sandbox_profile_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "sandbox_record" (
	"user_id" text NOT NULL,
	"id" text NOT NULL,
	"record" text NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "sandbox_record_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "sandbox_secret" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"key_version" integer NOT NULL,
	"sealed" text NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "sandbox_secret_user_id_kind_name_pk" PRIMARY KEY("user_id","kind","name")
);
--> statement-breakpoint
CREATE TABLE "sandbox_setup_log" (
	"user_id" text NOT NULL,
	"sandbox_id" text NOT NULL,
	"seq" integer NOT NULL,
	"at" bigint NOT NULL,
	"line" text NOT NULL,
	CONSTRAINT "sandbox_setup_log_user_id_sandbox_id_seq_pk" PRIMARY KEY("user_id","sandbox_id","seq")
);
--> statement-breakpoint
ALTER TABLE "machine_invite" ADD COLUMN "sandbox_id" text;--> statement-breakpoint
ALTER TABLE "sandbox_archive" ADD CONSTRAINT "sandbox_archive_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_consent" ADD CONSTRAINT "sandbox_consent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_device" ADD CONSTRAINT "sandbox_device_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_profile" ADD CONSTRAINT "sandbox_profile_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_record" ADD CONSTRAINT "sandbox_record_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_secret" ADD CONSTRAINT "sandbox_secret_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sandbox_setup_log" ADD CONSTRAINT "sandbox_setup_log_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sandbox_setup_log_at" ON "sandbox_setup_log" USING btree ("at");