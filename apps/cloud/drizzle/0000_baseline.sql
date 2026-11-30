CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apikey" (
	"id" text PRIMARY KEY NOT NULL,
	"config_id" text DEFAULT 'default' NOT NULL,
	"name" text,
	"start" text,
	"reference_id" text NOT NULL,
	"prefix" text,
	"key" text NOT NULL,
	"refill_interval" integer,
	"refill_amount" integer,
	"last_refill_at" timestamp with time zone,
	"enabled" boolean DEFAULT true,
	"rate_limit_enabled" boolean DEFAULT true,
	"rate_limit_time_window" integer DEFAULT 86400000,
	"rate_limit_max" integer DEFAULT 10,
	"request_count" integer DEFAULT 0,
	"remaining" integer,
	"last_request" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"permissions" text,
	"metadata" text
);
--> statement-breakpoint
CREATE TABLE "device_code" (
	"id" text PRIMARY KEY NOT NULL,
	"device_code" text NOT NULL,
	"user_code" text NOT NULL,
	"user_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"last_polled_at" timestamp with time zone,
	"polling_interval" integer,
	"client_id" text,
	"scope" text
);
--> statement-breakpoint
CREATE TABLE "inbox" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"plugin" text NOT NULL,
	"account_id" text NOT NULL,
	"ingress" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inbox_route" (
	"inbox_id" text NOT NULL,
	"route" text NOT NULL,
	"route_key" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "inbox_route_inbox_id_route_route_key_pk" PRIMARY KEY("inbox_id","route","route_key")
);
--> statement-breakpoint
CREATE TABLE "machine_invite" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_by_device_id" text NOT NULL,
	"created_by_name" text NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"redeemed_at" bigint,
	"redeemed_device_id" text,
	"ephemeral_provider" text
);
--> statement-breakpoint
CREATE TABLE "oauth_flow" (
	"flow_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"device_id" text NOT NULL,
	"app" text,
	"opens_app" boolean DEFAULT false NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_age_ratings" (
	"plugin_id" text PRIMARY KEY NOT NULL,
	"minimum_age" integer NOT NULL,
	CONSTRAINT "plugin_age_values" CHECK ("plugin_age_ratings"."minimum_age" IN (4, 9, 13, 16, 18))
);
--> statement-breakpoint
CREATE TABLE "plugin_blocks" (
	"target_kind" text NOT NULL,
	"target" text NOT NULL,
	"reason" text DEFAULT 'This plugin is unavailable on iOS.' NOT NULL,
	"created_at" bigint DEFAULT ((extract(epoch from now()) * 1000)::bigint) NOT NULL,
	CONSTRAINT "plugin_blocks_target_kind_target_pk" PRIMARY KEY("target_kind","target"),
	CONSTRAINT "plugin_blocks_kind" CHECK ("plugin_blocks"."target_kind" IN ('plugin', 'publisher'))
);
--> statement-breakpoint
CREATE TABLE "plugin_consents" (
	"user_id" text NOT NULL,
	"plugin_id" text NOT NULL,
	"consent_key" text NOT NULL,
	"notice_version" integer NOT NULL,
	"metadata" text DEFAULT '{}' NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "plugin_consents_user_id_plugin_id_consent_key_pk" PRIMARY KEY("user_id","plugin_id","consent_key")
);
--> statement-breakpoint
CREATE TABLE "plugin_publisher_blocks" (
	"user_id" text NOT NULL,
	"publisher" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "plugin_publisher_blocks_user_id_publisher_pk" PRIMARY KEY("user_id","publisher")
);
--> statement-breakpoint
CREATE TABLE "plugin_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"plugin_id" text NOT NULL,
	"plugin_name" text NOT NULL,
	"reason" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"created_at" bigint NOT NULL,
	"notified_at" bigint
);
--> statement-breakpoint
CREATE TABLE "sentry_installation" (
	"uuid" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "tunnel_endpoint" (
	"endpoint_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"device_id" text NOT NULL,
	"kind" text NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox" ADD CONSTRAINT "inbox_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_route" ADD CONSTRAINT "inbox_route_inbox_id_inbox_id_fk" FOREIGN KEY ("inbox_id") REFERENCES "public"."inbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "machine_invite" ADD CONSTRAINT "machine_invite_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_flow" ADD CONSTRAINT "oauth_flow_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_consents" ADD CONSTRAINT "plugin_consents_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_publisher_blocks" ADD CONSTRAINT "plugin_publisher_blocks_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plugin_reports" ADD CONSTRAINT "plugin_reports_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tunnel_endpoint" ADD CONSTRAINT "tunnel_endpoint_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_provider_identity_idx" ON "account" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "apikey_configId_idx" ON "apikey" USING btree ("config_id");--> statement-breakpoint
CREATE INDEX "apikey_referenceId_idx" ON "apikey" USING btree ("reference_id");--> statement-breakpoint
CREATE INDEX "apikey_key_idx" ON "apikey" USING btree ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_user_target" ON "inbox" USING btree ("user_id","plugin","account_id","ingress");--> statement-breakpoint
CREATE INDEX "inbox_route_lookup" ON "inbox_route" USING btree ("route","route_key");--> statement-breakpoint
CREATE INDEX "machine_invite_user_expires" ON "machine_invite" USING btree ("user_id","expires_at");--> statement-breakpoint
CREATE INDEX "oauth_flow_user_expires" ON "oauth_flow" USING btree ("user_id","expires_at");--> statement-breakpoint
CREATE INDEX "plugin_reports_pending" ON "plugin_reports" USING btree ("notified_at","created_at");--> statement-breakpoint
CREATE INDEX "plugin_reports_user_time" ON "plugin_reports" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "tunnel_endpoint_user_device" ON "tunnel_endpoint" USING btree ("user_id","device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");