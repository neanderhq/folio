CREATE TABLE "crm_account_email_limits" (
  "key" varchar(64) PRIMARY KEY NOT NULL,
  "window_started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "attempts" integer DEFAULT 1 NOT NULL
);
