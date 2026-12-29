CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TEXT SEARCH DICTIONARY public.physalis_portuguese_stop (TEMPLATE = pg_catalog.simple, STOPWORDS = portuguese, ACCEPT = false);--> statement-breakpoint
CREATE TEXT SEARCH DICTIONARY public.physalis_english_stop (TEMPLATE = pg_catalog.simple, STOPWORDS = english, ACCEPT = false);--> statement-breakpoint
CREATE TEXT SEARCH CONFIGURATION public.physalis_pt (COPY = pg_catalog.portuguese);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION public.physalis_pt
  ALTER MAPPING FOR asciihword, asciiword, hword, hword_asciipart, hword_part, word
  WITH unaccent, public.physalis_portuguese_stop, public.physalis_english_stop, portuguese_stem;--> statement-breakpoint
CREATE TEXT SEARCH CONFIGURATION public.physalis_en (COPY = pg_catalog.english);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION public.physalis_en
  ALTER MAPPING FOR asciihword, asciiword, hword, hword_asciipart, hword_part, word
  WITH unaccent, public.physalis_portuguese_stop, public.physalis_english_stop, english_stem;--> statement-breakpoint
CREATE TYPE "public"."backup_destination_kind" AS ENUM('folder', 's3');--> statement-breakpoint
CREATE TYPE "public"."backup_operation" AS ENUM('backup', 'restore_drill', 'restore', 'destination_check');--> statement-breakpoint
CREATE TYPE "public"."backup_run_status" AS ENUM('running', 'ok', 'failed');--> statement-breakpoint
CREATE TYPE "public"."backup_trigger" AS ENUM('scheduled', 'pre_migration', 'manual');--> statement-breakpoint
CREATE TYPE "public"."backup_validation_status" AS ENUM('never', 'pending', 'ok', 'failed');--> statement-breakpoint
CREATE TYPE "public"."actor_kind" AS ENUM('user', 'agent');--> statement-breakpoint
CREATE TYPE "public"."ai_policy" AS ENUM('allowed', 'local_only');--> statement-breakpoint
CREATE TYPE "public"."ai_usage_state" AS ENUM('reserved', 'settled', 'released');--> statement-breakpoint
CREATE TYPE "public"."category_color" AS ENUM('gray', 'brown', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'red');--> statement-breakpoint
CREATE TYPE "public"."chat_feedback_reason" AS ENUM('not_found', 'wrong_source', 'missing_context', 'wrong_reasoning', 'outdated', 'other');--> statement-breakpoint
CREATE TYPE "public"."chat_message_status" AS ENUM('streaming', 'done', 'stopped', 'failed');--> statement-breakpoint
CREATE TYPE "public"."chat_rating_value" AS ENUM('up', 'down');--> statement-breakpoint
CREATE TYPE "public"."chat_role" AS ENUM('user', 'assistant');--> statement-breakpoint
CREATE TYPE "public"."doc_operation_kind" AS ENUM('append', 'edit', 'restore', 'undo');--> statement-breakpoint
CREATE TYPE "public"."embedding_metric" AS ENUM('cosine', 'l2', 'inner_product');--> statement-breakpoint
CREATE TYPE "public"."eval_run_kind" AS ENUM('retrieval', 'answers');--> statement-breakpoint
CREATE TYPE "public"."eval_run_status" AS ENUM('running', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."field_type" AS ENUM('text', 'number', 'date', 'dropdown');--> statement-breakpoint
CREATE TYPE "public"."file_state" AS ENUM('pending', 'available', 'deleted');--> statement-breakpoint
CREATE TYPE "public"."golden_cause" AS ENUM('search', 'ranking', 'context', 'reasoning', 'outdated', 'other');--> statement-breakpoint
CREATE TYPE "public"."golden_review_state" AS ENUM('pending', 'accepted', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."identity_provider" AS ENUM('google');--> statement-breakpoint
CREATE TYPE "public"."import_note_kind" AS ENUM('doc', 'task');--> statement-breakpoint
CREATE TYPE "public"."import_note_status" AS ENUM('imported', 'failed');--> statement-breakpoint
CREATE TYPE "public"."item_type" AS ENUM('task', 'doc', 'meeting', 'file', 'chat');--> statement-breakpoint
CREATE TYPE "public"."link_category" AS ENUM('manual', 'extracted', 'inferred');--> statement-breakpoint
CREATE TYPE "public"."link_kind" AS ENUM('blocks', 'related', 'mentions');--> statement-breakpoint
CREATE TYPE "public"."member_role" AS ENUM('owner');--> statement-breakpoint
CREATE TYPE "public"."plan_kind" AS ENUM('move', 'archive', 'bulk_update');--> statement-breakpoint
CREATE TYPE "public"."plan_state" AS ENUM('pending', 'applied', 'rejected', 'expired', 'conflict', 'failed');--> statement-breakpoint
CREATE TYPE "public"."projection_kind" AS ENUM('chunks', 'links');--> statement-breakpoint
CREATE TYPE "public"."reminder_state" AS ENUM('scheduled', 'sent', 'recovered', 'failed');--> statement-breakpoint
CREATE TYPE "public"."reminder_trigger_kind" AS ENUM('before_due', 'at');--> statement-breakpoint
CREATE TYPE "public"."status_group" AS ENUM('not_started', 'active', 'closed');--> statement-breakpoint
CREATE TYPE "public"."task_priority" AS ENUM('urgent', 'high', 'normal');--> statement-breakpoint
CREATE TYPE "public"."task_type" AS ENUM('task', 'bug', 'improvement', 'research', 'milestone');--> statement-breakpoint
CREATE TYPE "public"."throttle_scope" AS ENUM('login', 'password_change', 'bootstrap');--> statement-breakpoint
CREATE TYPE "public"."view_kind" AS ENUM('list', 'board');--> statement-breakpoint
CREATE TABLE "activity" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"item_id" uuid,
	"before" jsonb,
	"after" jsonb,
	"revision" integer,
	"compensated_activity_id" uuid,
	"trace_id" text,
	"session_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "activity_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "activity_operation_check" CHECK (char_length("activity"."operation") > 0),
	CONSTRAINT "activity_revision_check" CHECK ("activity"."revision" >= 1),
	CONSTRAINT "activity_trace_id_check" CHECK ("activity"."trace_id" ~ '^[0-9a-f]{32}$')
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY("workspace_id","actor_id","operation","key"),
	CONSTRAINT "idempotency_keys_operation_check" CHECK (char_length("idempotency_keys"."operation") > 0),
	CONSTRAINT "idempotency_keys_key_check" CHECK (char_length("idempotency_keys"."key") > 0),
	CONSTRAINT "idempotency_keys_request_hash_check" CHECK (char_length("idempotency_keys"."request_hash") > 0)
);
--> statement-breakpoint
CREATE TABLE "ref_counters" (
	"workspace_id" uuid NOT NULL,
	"prefix" text NOT NULL,
	"next_number" bigint DEFAULT 1 NOT NULL,
	CONSTRAINT "ref_counters_pkey" PRIMARY KEY("workspace_id","prefix"),
	CONSTRAINT "ref_counters_prefix_check" CHECK ("ref_counters"."prefix" ~ '^[A-Z][A-Z0-9]*$'),
	CONSTRAINT "ref_counters_next_number_check" CHECK ("ref_counters"."next_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "ai_credentials" (
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"nonce" "bytea" NOT NULL,
	"tag" "bytea" NOT NULL,
	"key_fingerprint" text NOT NULL,
	"scheme" smallint NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"set_by_actor_id" uuid NOT NULL,
	CONSTRAINT "ai_credentials_pk" PRIMARY KEY("workspace_id","provider"),
	CONSTRAINT "ai_credentials_provider_check" CHECK ("ai_credentials"."provider" in ('anthropic', 'openai', 'google', 'ollama')),
	CONSTRAINT "ai_credentials_ciphertext_check" CHECK (octet_length("ai_credentials"."ciphertext") between 1 and 4096),
	CONSTRAINT "ai_credentials_nonce_check" CHECK (octet_length("ai_credentials"."nonce") = 12),
	CONSTRAINT "ai_credentials_tag_check" CHECK (octet_length("ai_credentials"."tag") = 16),
	CONSTRAINT "ai_credentials_fingerprint_check" CHECK ("ai_credentials"."key_fingerprint" ~ '^[0-9a-f]{32}$'),
	CONSTRAINT "ai_credentials_scheme_check" CHECK ("ai_credentials"."scheme" = 1)
);
--> statement-breakpoint
CREATE TABLE "ai_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"app_cloud_provider" text,
	"app_cloud_model" text,
	"app_local_provider" text,
	"app_local_model" text,
	"brain_edit_tasks" boolean DEFAULT true NOT NULL,
	"brain_attach_files" boolean DEFAULT true NOT NULL,
	"brain_edit_docs" boolean DEFAULT true NOT NULL,
	"brain_archive_docs" boolean DEFAULT true NOT NULL,
	"brain_structure" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_actor_id" uuid NOT NULL,
	CONSTRAINT "ai_settings_revision_check" CHECK ("ai_settings"."revision" >= 0),
	CONSTRAINT "ai_settings_app_cloud_pair_check" CHECK (("ai_settings"."app_cloud_provider" is null) = ("ai_settings"."app_cloud_model" is null)),
	CONSTRAINT "ai_settings_app_local_pair_check" CHECK (("ai_settings"."app_local_provider" is null) = ("ai_settings"."app_local_model" is null)),
	CONSTRAINT "ai_settings_app_cloud_provider_check" CHECK ("ai_settings"."app_cloud_provider" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "ai_settings_app_local_provider_check" CHECK ("ai_settings"."app_local_provider" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "ai_settings_app_cloud_model_check" CHECK (char_length("ai_settings"."app_cloud_model") between 1 and 100 and "ai_settings"."app_cloud_model" !~ '^\s|\s$'),
	CONSTRAINT "ai_settings_app_local_model_check" CHECK (char_length("ai_settings"."app_local_model") between 1 and 100 and "ai_settings"."app_local_model" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "ai_budgets" (
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"day" date NOT NULL,
	"limit_micros" bigint NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"spent_micros" bigint DEFAULT 0 NOT NULL,
	"max_in_flight" integer NOT NULL,
	"in_flight" integer DEFAULT 0 NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_budgets_pk" PRIMARY KEY("workspace_id","provider","day"),
	CONSTRAINT "ai_budgets_provider_check" CHECK ("ai_budgets"."provider" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "ai_budgets_values_check" CHECK ("ai_budgets"."limit_micros" >= 0 and "ai_budgets"."reserved_micros" >= 0 and "ai_budgets"."spent_micros" >= 0 and "ai_budgets"."calls" >= 0),
	CONSTRAINT "ai_budgets_amounts_check" CHECK ("ai_budgets"."reserved_micros" + "ai_budgets"."spent_micros" <= "ai_budgets"."limit_micros"),
	CONSTRAINT "ai_budgets_max_in_flight_check" CHECK ("ai_budgets"."max_in_flight" >= 1),
	CONSTRAINT "ai_budgets_in_flight_check" CHECK ("ai_budgets"."in_flight" between 0 and "ai_budgets"."max_in_flight")
);
--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"day" date NOT NULL,
	"feature" text NOT NULL,
	"model" text NOT NULL,
	"actor_id" uuid,
	"state" "ai_usage_state" DEFAULT 'reserved' NOT NULL,
	"reserved_micros" bigint NOT NULL,
	"cost_micros" bigint,
	"input_tokens" integer,
	"output_tokens" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	"error_code" text,
	"trace_id" text,
	CONSTRAINT "ai_usage_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "ai_usage_provider_check" CHECK ("ai_usage"."provider" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "ai_usage_feature_check" CHECK ("ai_usage"."feature" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "ai_usage_model_check" CHECK (char_length("ai_usage"."model") between 1 and 200 and "ai_usage"."model" !~ '^\s|\s$'),
	CONSTRAINT "ai_usage_amounts_check" CHECK ("ai_usage"."reserved_micros" >= 0 and "ai_usage"."cost_micros" >= 0 and "ai_usage"."input_tokens" >= 0 and "ai_usage"."output_tokens" >= 0),
	CONSTRAINT "ai_usage_expiry_check" CHECK ("ai_usage"."expires_at" > "ai_usage"."created_at"),
	CONSTRAINT "ai_usage_error_code_check" CHECK ("ai_usage"."error_code" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "ai_usage_trace_check" CHECK ("ai_usage"."trace_id" ~ '^[0-9a-f]{32}$'),
	CONSTRAINT "ai_usage_state_check" CHECK (("ai_usage"."state" = 'reserved' and "ai_usage"."settled_at" is null and "ai_usage"."cost_micros" is null and "ai_usage"."input_tokens" is null and "ai_usage"."output_tokens" is null and "ai_usage"."error_code" is null)
        or ("ai_usage"."state" = 'settled' and "ai_usage"."settled_at" is not null and "ai_usage"."cost_micros" is not null)
        or ("ai_usage"."state" = 'released' and "ai_usage"."settled_at" is not null and "ai_usage"."cost_micros" is null))
);
--> statement-breakpoint
CREATE TABLE "agent_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_actor_id" uuid NOT NULL,
	"authorized_by_user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "agent_sessions_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "agent_sessions_name_check" CHECK (char_length("agent_sessions"."name") between 1 and 200 and "agent_sessions"."name" !~ '^\s|\s$'),
	CONSTRAINT "agent_sessions_expiry_check" CHECK ("agent_sessions"."expires_at" > "agent_sessions"."started_at"),
	CONSTRAINT "agent_sessions_ended_check" CHECK ("agent_sessions"."ended_at" between "agent_sessions"."started_at" and "agent_sessions"."expires_at")
);
--> statement-breakpoint
CREATE TABLE "connection_places" (
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"space_id" uuid,
	"folder_id" uuid,
	"list_id" uuid,
	CONSTRAINT "connection_places_pk" PRIMARY KEY("workspace_id","connection_id","position"),
	CONSTRAINT "connection_places_unique" UNIQUE NULLS NOT DISTINCT("workspace_id","connection_id","space_id","folder_id","list_id"),
	CONSTRAINT "connection_places_check" CHECK (num_nonnulls("connection_places"."space_id", "connection_places"."folder_id", "connection_places"."list_id") <= 1),
	CONSTRAINT "connection_places_position_check" CHECK ("connection_places"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_actor_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text,
	"oauth_client_id" uuid,
	"scopes" text[] NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "connections_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "connections_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "connections_name_check" CHECK (char_length("connections"."name") between 1 and 200 and "connections"."name" !~ '^\s|\s$'),
	CONSTRAINT "connections_kind_check" CHECK ("connections"."kind" in ('token', 'oauth')),
	CONSTRAINT "connections_scopes_check" CHECK ("connections"."scopes" <@ array['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write']::text[]),
	CONSTRAINT "connections_token_hash_check" CHECK ("connections"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connections_expiry_check" CHECK ("connections"."expires_at" > "connections"."created_at"),
	CONSTRAINT "connections_kind_shape_check" CHECK (("connections"."kind" = 'token' and "connections"."token_hash" is not null and "connections"."oauth_client_id" is null) or ("connections"."kind" = 'oauth' and "connections"."token_hash" is null and "connections"."oauth_client_id" is not null and "connections"."expires_at" is null))
);
--> statement-breakpoint
CREATE TABLE "mcp_download_tickets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"agent_actor_id" uuid NOT NULL,
	"file_item_id" uuid NOT NULL,
	"ticket_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_download_tickets_ticket_hash_unique" UNIQUE("ticket_hash"),
	CONSTRAINT "mcp_download_tickets_hash_check" CHECK ("mcp_download_tickets"."ticket_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "mcp_download_tickets_expiry_check" CHECK ("mcp_download_tickets"."expires_at" > "mcp_download_tickets"."created_at")
);
--> statement-breakpoint
CREATE TABLE "mcp_upload_tickets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"agent_actor_id" uuid NOT NULL,
	"owner_item_id" uuid NOT NULL,
	"ticket_hash" text NOT NULL,
	"file_name" text NOT NULL,
	"content_type" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_upload_tickets_ticket_hash_unique" UNIQUE("ticket_hash"),
	CONSTRAINT "mcp_upload_tickets_hash_check" CHECK ("mcp_upload_tickets"."ticket_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "mcp_upload_tickets_file_name_check" CHECK (char_length("mcp_upload_tickets"."file_name") between 1 and 255),
	CONSTRAINT "mcp_upload_tickets_content_type_check" CHECK ("mcp_upload_tickets"."content_type" is null or char_length("mcp_upload_tickets"."content_type") between 1 and 255),
	CONSTRAINT "mcp_upload_tickets_expiry_check" CHECK ("mcp_upload_tickets"."expires_at" > "mcp_upload_tickets"."created_at")
);
--> statement-breakpoint
CREATE TABLE "oauth_grants" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"code_challenge" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"resource" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"code_expires_at" timestamp with time zone NOT NULL,
	"code_used_at" timestamp with time zone,
	CONSTRAINT "oauth_grants_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "oauth_grants_connection_unique" UNIQUE("workspace_id","connection_id"),
	CONSTRAINT "oauth_grants_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "oauth_grants_code_hash_check" CHECK ("oauth_grants"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_grants_challenge_check" CHECK ("oauth_grants"."code_challenge" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "oauth_grants_code_expiry_check" CHECK ("oauth_grants"."code_expires_at" > "oauth_grants"."created_at")
);
--> statement-breakpoint
CREATE TABLE "oauth_tokens" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "oauth_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "oauth_tokens_kind_check" CHECK ("oauth_tokens"."kind" in ('access', 'refresh')),
	CONSTRAINT "oauth_tokens_token_hash_check" CHECK ("oauth_tokens"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_tokens_expiry_check" CHECK ("oauth_tokens"."expires_at" > "oauth_tokens"."created_at")
);
--> statement-breakpoint
CREATE TABLE "backup_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"operation" "backup_operation" NOT NULL,
	"trigger" "backup_trigger" NOT NULL,
	"status" "backup_run_status" NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"destination_kind" "backup_destination_kind" NOT NULL,
	"file_name" text,
	"size_bytes" bigint,
	"sha256" text,
	"error_code" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "backup_runs_finished_check" CHECK (("backup_runs"."status" = 'running') = ("backup_runs"."finished_at" is null)),
	CONSTRAINT "backup_runs_finished_order_check" CHECK ("backup_runs"."finished_at" is null or "backup_runs"."finished_at" >= "backup_runs"."started_at"),
	CONSTRAINT "backup_runs_error_code_check" CHECK (("backup_runs"."status" = 'failed') = ("backup_runs"."error_code" is not null)),
	CONSTRAINT "backup_runs_error_code_format_check" CHECK ("backup_runs"."error_code" is null or "backup_runs"."error_code" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "backup_runs_artifact_check" CHECK (case "backup_runs"."operation"
        when 'backup' then "backup_runs"."status" <> 'ok' or ("backup_runs"."file_name" is not null and "backup_runs"."size_bytes" is not null and "backup_runs"."sha256" is not null)
        when 'destination_check' then "backup_runs"."file_name" is null and "backup_runs"."size_bytes" is null and "backup_runs"."sha256" is null
        else true
      end),
	CONSTRAINT "backup_runs_file_name_check" CHECK ("backup_runs"."file_name" is null or char_length("backup_runs"."file_name") between 1 and 200),
	CONSTRAINT "backup_runs_size_check" CHECK ("backup_runs"."size_bytes" is null or "backup_runs"."size_bytes" >= 0),
	CONSTRAINT "backup_runs_sha256_check" CHECK ("backup_runs"."sha256" is null or "backup_runs"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "backup_runs_details_check" CHECK (jsonb_typeof("backup_runs"."details") = 'object')
);
--> statement-breakpoint
CREATE TABLE "backup_settings" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"destination_kind" "backup_destination_kind" DEFAULT 'folder' NOT NULL,
	"folder_path" text DEFAULT '' NOT NULL,
	"s3_endpoint" text,
	"s3_region" text,
	"s3_bucket" text,
	"s3_prefix" text,
	"s3_force_path_style" boolean,
	"s3_access_key_id" text,
	"s3_secret_sealed" text,
	"ops_public_key" text,
	"ops_key_id" text,
	"ops_heartbeat_at" timestamp with time zone,
	"validation_status" "backup_validation_status" DEFAULT 'never' NOT NULL,
	"validation_requested_at" timestamp with time zone,
	"validation_taken_at" timestamp with time zone,
	"validated_at" timestamp with time zone,
	"validation_error_code" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_settings_singleton_check" CHECK ("backup_settings"."singleton"),
	CONSTRAINT "backup_settings_s3_fields_check" CHECK (num_nonnulls("backup_settings"."s3_endpoint", "backup_settings"."s3_region", "backup_settings"."s3_bucket", "backup_settings"."s3_prefix", "backup_settings"."s3_force_path_style", "backup_settings"."s3_access_key_id", "backup_settings"."s3_secret_sealed") in (0, 7)),
	CONSTRAINT "backup_settings_folder_path_check" CHECK ("backup_settings"."folder_path" = '' or (char_length("backup_settings"."folder_path") <= 200 and "backup_settings"."folder_path" ~ '^[^/\\[:cntrl:]]+(/[^/\\[:cntrl:]]+)*$' and "backup_settings"."folder_path" !~ '(^|/)\.\.?(/|$)')),
	CONSTRAINT "backup_settings_s3_destination_check" CHECK ("backup_settings"."destination_kind" <> 's3' or "backup_settings"."s3_endpoint" is not null),
	CONSTRAINT "backup_settings_ops_key_check" CHECK (("backup_settings"."ops_public_key" is null) = ("backup_settings"."ops_key_id" is null)),
	CONSTRAINT "backup_settings_validation_requested_check" CHECK ("backup_settings"."validation_status" <> 'pending' or "backup_settings"."validation_requested_at" is not null),
	CONSTRAINT "backup_settings_validation_error_check" CHECK (("backup_settings"."validation_status" = 'failed') = ("backup_settings"."validation_error_code" is not null)),
	CONSTRAINT "backup_settings_validation_error_format_check" CHECK ("backup_settings"."validation_error_code" is null or "backup_settings"."validation_error_code" ~ '^[a-z][a-z0-9_]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "chunks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"embedding_space_id" uuid,
	"embedding_dimension" integer,
	"embedding" vector,
	"source_revision" integer NOT NULL,
	"generation" integer NOT NULL,
	"ordinal" integer NOT NULL,
	"text" text NOT NULL,
	"embedded_text_hash" text NOT NULL,
	"token_count" integer NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tsv" "tsvector" DEFAULT ''::tsvector NOT NULL,
	"trace_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chunks_item_generation_ordinal_unique" UNIQUE("workspace_id","item_id","generation","ordinal"),
	CONSTRAINT "chunks_embedding_check" CHECK (num_nonnulls("chunks"."embedding_space_id", "chunks"."embedding_dimension", "chunks"."embedding") in (0, 3)),
	CONSTRAINT "chunks_embedding_dims_check" CHECK (vector_dims("chunks"."embedding") = "chunks"."embedding_dimension"),
	CONSTRAINT "chunks_embedding_trace_check" CHECK ("chunks"."embedding" is null or "chunks"."trace_id" is not null),
	CONSTRAINT "chunks_source_revision_check" CHECK ("chunks"."source_revision" >= 1),
	CONSTRAINT "chunks_generation_check" CHECK ("chunks"."generation" >= 1),
	CONSTRAINT "chunks_ordinal_check" CHECK ("chunks"."ordinal" >= 0),
	CONSTRAINT "chunks_text_check" CHECK (char_length("chunks"."text") between 1 and 60000 and "chunks"."text" ~ '\S'),
	CONSTRAINT "chunks_embedded_text_hash_check" CHECK ("chunks"."embedded_text_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "chunks_token_count_check" CHECK ("chunks"."token_count" >= 0),
	CONSTRAINT "chunks_metadata_check" CHECK (jsonb_typeof("chunks"."metadata") = 'object'),
	CONSTRAINT "chunks_trace_check" CHECK ("chunks"."trace_id" ~ '^[0-9a-f]{32}$')
);
--> statement-breakpoint
CREATE TABLE "embedding_spaces" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"dimension" integer NOT NULL,
	"preparation_version" integer NOT NULL,
	"metric" "embedding_metric" NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embedding_spaces_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "embedding_spaces_workspace_id_dimension_unique" UNIQUE("workspace_id","id","dimension"),
	CONSTRAINT "embedding_spaces_identity_unique" UNIQUE("workspace_id","provider","model","dimension","preparation_version","metric"),
	CONSTRAINT "embedding_spaces_provider_check" CHECK ("embedding_spaces"."provider" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "embedding_spaces_model_check" CHECK (char_length("embedding_spaces"."model") between 1 and 200 and "embedding_spaces"."model" !~ '^\s|\s$'),
	CONSTRAINT "embedding_spaces_dimension_check" CHECK ("embedding_spaces"."dimension" between 1 and 16000),
	CONSTRAINT "embedding_spaces_preparation_check" CHECK ("embedding_spaces"."preparation_version" >= 1),
	CONSTRAINT "embedding_spaces_retired_check" CHECK ("embedding_spaces"."retired_at" >= "embedding_spaces"."created_at")
);
--> statement-breakpoint
CREATE TABLE "projection_state" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"projection" "projection_kind" NOT NULL,
	"published_revision" integer,
	"published_generation" integer,
	"inputs_hash" text,
	"published_at" timestamp with time zone,
	"desired_generation" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projection_state_pk" PRIMARY KEY("workspace_id","item_id","projection"),
	CONSTRAINT "projection_state_published_check" CHECK (num_nonnulls("projection_state"."published_revision", "projection_state"."published_generation", "projection_state"."inputs_hash", "projection_state"."published_at") in (0, 4)),
	CONSTRAINT "projection_state_revision_check" CHECK ("projection_state"."published_revision" >= 1),
	CONSTRAINT "projection_state_generation_check" CHECK ("projection_state"."desired_generation" >= 1 and "projection_state"."published_generation" between 1 and "projection_state"."desired_generation"),
	CONSTRAINT "projection_state_inputs_hash_check" CHECK ("projection_state"."inputs_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "chat_conversations" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_type" "item_type" DEFAULT 'chat' NOT NULL,
	"provider" text,
	"model" text,
	"searchable" boolean DEFAULT false NOT NULL,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_conversations_workspace_item_unique" UNIQUE("workspace_id","item_id"),
	CONSTRAINT "chat_conversations_item_type_check" CHECK ("chat_conversations"."item_type" = 'chat'),
	CONSTRAINT "chat_conversations_selection_check" CHECK (num_nonnulls("chat_conversations"."provider", "chat_conversations"."model") in (0, 2)),
	CONSTRAINT "chat_conversations_provider_check" CHECK ("chat_conversations"."provider" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "chat_conversations_model_check" CHECK (char_length("chat_conversations"."model") between 1 and 200 and "chat_conversations"."model" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "chat_doc_actions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"message_role" "chat_role" DEFAULT 'assistant' NOT NULL,
	"seq" integer NOT NULL,
	"doc_id" uuid NOT NULL,
	"doc_type" "item_type" DEFAULT 'doc' NOT NULL,
	"action" text NOT NULL,
	"state_before" text NOT NULL,
	"state_after" text NOT NULL,
	"title" text NOT NULL,
	"activity_id" uuid NOT NULL,
	"requested_by_actor_id" uuid NOT NULL,
	"state" text DEFAULT 'applied' NOT NULL,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_doc_actions_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "chat_doc_actions_message_seq_unique" UNIQUE("workspace_id","message_id","seq"),
	CONSTRAINT "chat_doc_actions_message_role_check" CHECK ("chat_doc_actions"."message_role" = 'assistant'),
	CONSTRAINT "chat_doc_actions_doc_type_check" CHECK ("chat_doc_actions"."doc_type" = 'doc'),
	CONSTRAINT "chat_doc_actions_seq_check" CHECK ("chat_doc_actions"."seq" between 1 and 10),
	CONSTRAINT "chat_doc_actions_action_check" CHECK ("chat_doc_actions"."action" in ('archive', 'delete', 'restore', 'restore_from_trash')),
	CONSTRAINT "chat_doc_actions_states_check" CHECK ("chat_doc_actions"."state_before" in ('active', 'archived', 'trash', 'archived_trash') and "chat_doc_actions"."state_after" in ('active', 'archived', 'trash', 'archived_trash') and "chat_doc_actions"."state_before" <> "chat_doc_actions"."state_after"),
	CONSTRAINT "chat_doc_actions_title_check" CHECK (length("chat_doc_actions"."title") between 1 and 500),
	CONSTRAINT "chat_doc_actions_state_check" CHECK ("chat_doc_actions"."state" in ('applied', 'undone')),
	CONSTRAINT "chat_doc_actions_undone_check" CHECK (("chat_doc_actions"."state" = 'undone') = ("chat_doc_actions"."undone_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "chat_doc_edits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"message_role" "chat_role" DEFAULT 'assistant' NOT NULL,
	"seq" integer NOT NULL,
	"doc_item_id" uuid NOT NULL,
	"title" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"undo_operation_id" uuid,
	"activity_id" uuid NOT NULL,
	"requested_by_actor_id" uuid NOT NULL,
	"state" text DEFAULT 'applied' NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by_actor_id" uuid,
	"restored_count" integer,
	"kept_count" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_doc_edits_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "chat_doc_edits_message_seq_unique" UNIQUE("workspace_id","message_id","seq"),
	CONSTRAINT "chat_doc_edits_operation_unique" UNIQUE("workspace_id","operation_id"),
	CONSTRAINT "chat_doc_edits_undo_operation_unique" UNIQUE("workspace_id","undo_operation_id"),
	CONSTRAINT "chat_doc_edits_message_role_check" CHECK ("chat_doc_edits"."message_role" = 'assistant'),
	CONSTRAINT "chat_doc_edits_seq_check" CHECK ("chat_doc_edits"."seq" between 1 and 10),
	CONSTRAINT "chat_doc_edits_title_check" CHECK (length("chat_doc_edits"."title") between 1 and 500),
	CONSTRAINT "chat_doc_edits_state_check" CHECK ("chat_doc_edits"."state" in ('applied', 'undone')),
	CONSTRAINT "chat_doc_edits_undone_check" CHECK (case when "chat_doc_edits"."state" = 'undone' then num_nonnulls("chat_doc_edits"."undone_at", "chat_doc_edits"."undo_operation_id", "chat_doc_edits"."undone_by_actor_id", "chat_doc_edits"."restored_count", "chat_doc_edits"."kept_count") = 5 else num_nulls("chat_doc_edits"."undone_at", "chat_doc_edits"."undo_operation_id", "chat_doc_edits"."undone_by_actor_id", "chat_doc_edits"."restored_count", "chat_doc_edits"."kept_count") = 5 end),
	CONSTRAINT "chat_doc_edits_counts_check" CHECK ("chat_doc_edits"."restored_count" >= 1 and "chat_doc_edits"."kept_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"conversation_item_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"role" "chat_role" NOT NULL,
	"author_actor_id" uuid,
	"parts" jsonb NOT NULL,
	"status" "chat_message_status",
	"provider" text,
	"model" text,
	"usage_id" uuid,
	"trace_id" text,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_messages_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "chat_messages_workspace_id_role_unique" UNIQUE("workspace_id","id","role"),
	CONSTRAINT "chat_messages_conversation_seq_unique" UNIQUE("workspace_id","conversation_item_id","seq"),
	CONSTRAINT "chat_messages_seq_check" CHECK ("chat_messages"."seq" >= 1),
	CONSTRAINT "chat_messages_parts_check" CHECK (jsonb_typeof("chat_messages"."parts") = 'array' and octet_length("chat_messages"."parts"::text) <= 262144),
	CONSTRAINT "chat_messages_author_check" CHECK (("chat_messages"."role" = 'user') = ("chat_messages"."author_actor_id" is not null)),
	CONSTRAINT "chat_messages_status_check" CHECK (("chat_messages"."role" = 'assistant') = ("chat_messages"."status" is not null)),
	CONSTRAINT "chat_messages_selection_check" CHECK (num_nonnulls("chat_messages"."provider", "chat_messages"."model") in (0, 2)),
	CONSTRAINT "chat_messages_assistant_only_check" CHECK ("chat_messages"."role" = 'assistant' or num_nonnulls("chat_messages"."provider", "chat_messages"."model", "chat_messages"."usage_id", "chat_messages"."error_code") = 0),
	CONSTRAINT "chat_messages_failed_check" CHECK (("chat_messages"."status" is not distinct from 'failed') = ("chat_messages"."error_code" is not null)),
	CONSTRAINT "chat_messages_provider_check" CHECK ("chat_messages"."provider" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "chat_messages_model_check" CHECK (char_length("chat_messages"."model") between 1 and 200 and "chat_messages"."model" !~ '^\s|\s$'),
	CONSTRAINT "chat_messages_trace_check" CHECK ("chat_messages"."trace_id" ~ '^[0-9a-f]{32}$'),
	CONSTRAINT "chat_messages_error_code_check" CHECK ("chat_messages"."error_code" ~ '^[a-z][a-z0-9_]*$')
);
--> statement-breakpoint
CREATE TABLE "chat_ratings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"message_role" "chat_role" DEFAULT 'assistant' NOT NULL,
	"actor_id" uuid NOT NULL,
	"rating" "chat_rating_value" NOT NULL,
	"reason" "chat_feedback_reason",
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_ratings_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "chat_ratings_message_actor_unique" UNIQUE("workspace_id","message_id","actor_id"),
	CONSTRAINT "chat_ratings_message_role_check" CHECK ("chat_ratings"."message_role" = 'assistant'),
	CONSTRAINT "chat_ratings_down_only_check" CHECK ("chat_ratings"."rating" = 'down' or ("chat_ratings"."reason" is null and "chat_ratings"."note" is null)),
	CONSTRAINT "chat_ratings_note_check" CHECK (char_length("chat_ratings"."note") between 1 and 1000 and "chat_ratings"."note" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "chat_structure_actions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"message_role" "chat_role" DEFAULT 'assistant' NOT NULL,
	"seq" integer NOT NULL,
	"action" text NOT NULL,
	"node_kind" text NOT NULL,
	"folder_id" uuid,
	"list_id" uuid,
	"doc_id" uuid,
	"space_id" uuid,
	"name" text NOT NULL,
	"before" jsonb,
	"after" jsonb NOT NULL,
	"activity_id" uuid NOT NULL,
	"requested_by_actor_id" uuid NOT NULL,
	"state" text DEFAULT 'applied' NOT NULL,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_structure_actions_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "chat_structure_actions_message_seq_unique" UNIQUE("workspace_id","message_id","seq"),
	CONSTRAINT "chat_structure_actions_message_role_check" CHECK ("chat_structure_actions"."message_role" = 'assistant'),
	CONSTRAINT "chat_structure_actions_seq_check" CHECK ("chat_structure_actions"."seq" between 1 and 10),
	CONSTRAINT "chat_structure_actions_action_check" CHECK ("chat_structure_actions"."action" in ('create_folder', 'create_list', 'move_folder', 'move_list', 'move_doc', 'reorder_space')),
	CONSTRAINT "chat_structure_actions_node_check" CHECK ("chat_structure_actions"."node_kind" = case "chat_structure_actions"."action" when 'create_folder' then 'folder' when 'create_list' then 'list' when 'move_folder' then 'folder' when 'move_list' then 'list' when 'move_doc' then 'doc' when 'reorder_space' then 'space' end),
	CONSTRAINT "chat_structure_actions_target_check" CHECK (num_nonnulls("chat_structure_actions"."folder_id", "chat_structure_actions"."list_id", "chat_structure_actions"."doc_id", "chat_structure_actions"."space_id") = 1 and case "chat_structure_actions"."node_kind" when 'folder' then "chat_structure_actions"."folder_id" is not null when 'list' then "chat_structure_actions"."list_id" is not null when 'doc' then "chat_structure_actions"."doc_id" is not null when 'space' then "chat_structure_actions"."space_id" is not null else false end),
	CONSTRAINT "chat_structure_actions_places_check" CHECK (jsonb_typeof("chat_structure_actions"."after") = 'object' and case when "chat_structure_actions"."action" in ('create_folder', 'create_list') then "chat_structure_actions"."before" is null else "chat_structure_actions"."before" is not null and jsonb_typeof("chat_structure_actions"."before") = 'object' end),
	CONSTRAINT "chat_structure_actions_name_check" CHECK (length("chat_structure_actions"."name") between 1 and 500),
	CONSTRAINT "chat_structure_actions_state_check" CHECK ("chat_structure_actions"."state" in ('applied', 'undone')),
	CONSTRAINT "chat_structure_actions_undone_check" CHECK (("chat_structure_actions"."state" = 'undone') = ("chat_structure_actions"."undone_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "chat_task_edits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"message_role" "chat_role" DEFAULT 'assistant' NOT NULL,
	"seq" integer NOT NULL,
	"task_id" uuid NOT NULL,
	"task_type" "item_type" DEFAULT 'task' NOT NULL,
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL,
	"revision_after" integer NOT NULL,
	"title" text NOT NULL,
	"changes" jsonb NOT NULL,
	"activity_id" uuid NOT NULL,
	"requested_by_actor_id" uuid NOT NULL,
	"state" text DEFAULT 'applied' NOT NULL,
	"undone_at" timestamp with time zone,
	"undo_occurrence" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_task_edits_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "chat_task_edits_message_seq_unique" UNIQUE("workspace_id","message_id","seq"),
	CONSTRAINT "chat_task_edits_message_role_check" CHECK ("chat_task_edits"."message_role" = 'assistant'),
	CONSTRAINT "chat_task_edits_task_type_check" CHECK ("chat_task_edits"."task_type" = 'task'),
	CONSTRAINT "chat_task_edits_seq_check" CHECK ("chat_task_edits"."seq" between 1 and 10),
	CONSTRAINT "chat_task_edits_changes_check" CHECK (jsonb_typeof("chat_task_edits"."before") = 'object' and jsonb_typeof("chat_task_edits"."after") = 'object' and "chat_task_edits"."after" <> '{}'::jsonb),
	CONSTRAINT "chat_task_edits_revision_check" CHECK ("chat_task_edits"."revision_after" >= 1),
	CONSTRAINT "chat_task_edits_state_check" CHECK ("chat_task_edits"."state" in ('applied', 'undone')),
	CONSTRAINT "chat_task_edits_undone_check" CHECK (("chat_task_edits"."state" = 'undone') = ("chat_task_edits"."undone_at" is not null)),
	CONSTRAINT "chat_task_edits_card_check" CHECK (length("chat_task_edits"."title") between 1 and 500 and case when jsonb_typeof("chat_task_edits"."changes") = 'array' then jsonb_array_length("chat_task_edits"."changes") between 1 and 9 else false end),
	CONSTRAINT "chat_task_edits_undo_occurrence_check" CHECK ("chat_task_edits"."undo_occurrence" is null or ("chat_task_edits"."state" = 'undone' and jsonb_typeof("chat_task_edits"."undo_occurrence") = 'object'))
);
--> statement-breakpoint
CREATE TABLE "chat_task_proposals" (
	"workspace_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"state" text NOT NULL,
	"list_id" uuid,
	"task_ids" uuid[] NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by_actor_id" uuid NOT NULL,
	CONSTRAINT "chat_task_proposals_pk" PRIMARY KEY("workspace_id","proposal_id"),
	CONSTRAINT "chat_task_proposals_state_check" CHECK ("chat_task_proposals"."state" in ('accepted', 'discarded', 'superseded')),
	CONSTRAINT "chat_task_proposals_outcome_check" CHECK (case when "chat_task_proposals"."state" = 'accepted' then "chat_task_proposals"."list_id" is not null and cardinality("chat_task_proposals"."task_ids") between 1 and 20 else "chat_task_proposals"."list_id" is null and cardinality("chat_task_proposals"."task_ids") = 0 end)
);
--> statement-breakpoint
CREATE TABLE "checklist_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"checklist_id" uuid NOT NULL,
	"text" text NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checklist_items_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "checklist_items_text_check" CHECK (char_length("checklist_items"."text") between 1 and 500 and "checklist_items"."text" !~ '^\s|\s$'),
	CONSTRAINT "checklist_items_position_check" CHECK (char_length("checklist_items"."position") > 0)
);
--> statement-breakpoint
CREATE TABLE "checklists" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"item_type" "item_type" DEFAULT 'task' NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checklists_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "checklists_item_type_check" CHECK ("checklists"."item_type" = 'task'),
	CONSTRAINT "checklists_title_check" CHECK (char_length("checklists"."title") between 1 and 200 and "checklists"."title" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"author_actor_id" uuid NOT NULL,
	"session_id" uuid,
	"body_md" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "comments_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "comments_body_check" CHECK (char_length("comments"."body_md") between 1 and 50000 and "comments"."body_md" ~ '\S'),
	CONSTRAINT "comments_edited_check" CHECK ("comments"."edited_at" >= "comments"."created_at"),
	CONSTRAINT "comments_deleted_check" CHECK ("comments"."deleted_at" >= "comments"."created_at")
);
--> statement-breakpoint
CREATE TABLE "favorites" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"list_id" uuid,
	"item_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "favorites_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "favorites_target_check" CHECK (num_nonnulls("favorites"."list_id", "favorites"."item_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "field_defs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" "field_type" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "field_defs_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "field_defs_workspace_id_type_unique" UNIQUE("workspace_id","id","type"),
	CONSTRAINT "field_defs_name_check" CHECK (char_length("field_defs"."name") between 1 and 60 and "field_defs"."name" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "field_lists" (
	"workspace_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "field_lists_pkey" PRIMARY KEY("workspace_id","field_id","list_id")
);
--> statement-breakpoint
CREATE TABLE "field_options" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"field_type" "field_type" DEFAULT 'dropdown' NOT NULL,
	"label" text NOT NULL,
	"color" "category_color" NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "field_options_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "field_options_workspace_field_id_unique" UNIQUE("workspace_id","field_id","id"),
	CONSTRAINT "field_options_field_type_check" CHECK ("field_options"."field_type" = 'dropdown'),
	CONSTRAINT "field_options_label_check" CHECK (char_length("field_options"."label") between 1 and 40 and "field_options"."label" !~ '^\s|\s$'),
	CONSTRAINT "field_options_position_check" CHECK (char_length("field_options"."position") > 0)
);
--> statement-breakpoint
CREATE TABLE "field_values" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"field_id" uuid NOT NULL,
	"field_type" "field_type" NOT NULL,
	"value_text" text,
	"value_number" numeric,
	"value_date" date,
	"option_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "field_values_pkey" PRIMARY KEY("workspace_id","item_id","field_id"),
	CONSTRAINT "field_values_value_check" CHECK (num_nonnulls("field_values"."value_text", "field_values"."value_number", "field_values"."value_date", "field_values"."option_id") = 1 and (
        ("field_values"."field_type" = 'text' and "field_values"."value_text" is not null)
        or ("field_values"."field_type" = 'number' and "field_values"."value_number" is not null)
        or ("field_values"."field_type" = 'date' and "field_values"."value_date" is not null)
        or ("field_values"."field_type" = 'dropdown' and "field_values"."option_id" is not null))),
	CONSTRAINT "field_values_text_check" CHECK (char_length("field_values"."value_text") between 1 and 1000 and "field_values"."value_text" !~ '^\s|\s$'),
	CONSTRAINT "field_values_number_check" CHECK ("field_values"."value_number" between -1e15 and 1e15)
);
--> statement-breakpoint
CREATE TABLE "links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"from_item_id" uuid NOT NULL,
	"to_item_id" uuid NOT NULL,
	"kind" "link_kind" NOT NULL,
	"category" "link_category" NOT NULL,
	"author_actor_id" uuid,
	"confidence" real,
	"model" text,
	"transform_version" text,
	"trace_id" text,
	"source_revision" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "links_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "links_pair_unique" UNIQUE("workspace_id","from_item_id","to_item_id","kind","category"),
	CONSTRAINT "links_distinct_check" CHECK ("links"."from_item_id" <> "links"."to_item_id"),
	CONSTRAINT "links_confidence_check" CHECK ("links"."confidence" between 0 and 1),
	CONSTRAINT "links_trace_check" CHECK ("links"."trace_id" ~ '^[0-9a-f]{32}$'),
	CONSTRAINT "links_source_revision_check" CHECK ("links"."source_revision" >= 1),
	CONSTRAINT "links_mentions_check" CHECK ("links"."kind" <> 'mentions' or "links"."category" <> 'manual'),
	CONSTRAINT "links_provenance_check" CHECK (("links"."category" = 'manual' and "links"."author_actor_id" is not null and "links"."confidence" is null and "links"."model" is null)
        or ("links"."category" = 'extracted' and "links"."transform_version" is not null and "links"."trace_id" is not null and "links"."source_revision" is not null)
        or ("links"."category" = 'inferred' and "links"."model" is not null and "links"."confidence" is not null and "links"."transform_version" is not null and "links"."trace_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"recipient_actor_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"reminder_id" uuid NOT NULL,
	"fire_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"recovered" boolean NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "notifications_reminder_fire_unique" UNIQUE("workspace_id","reminder_id","fire_at")
);
--> statement-breakpoint
CREATE TABLE "reminders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"item_type" "item_type" DEFAULT 'task' NOT NULL,
	"author_actor_id" uuid NOT NULL,
	"trigger_kind" "reminder_trigger_kind" NOT NULL,
	"days_before" integer,
	"time_of_day" time,
	"at" timestamp with time zone,
	"fire_at" timestamp with time zone,
	"fired_for" timestamp with time zone,
	"state" "reminder_state" DEFAULT 'scheduled' NOT NULL,
	"sent_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "reminders_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "reminders_item_type_check" CHECK ("reminders"."item_type" = 'task'),
	CONSTRAINT "reminders_trigger_check" CHECK (("reminders"."trigger_kind" = 'before_due' and "reminders"."days_before" is not null and "reminders"."time_of_day" is not null and "reminders"."at" is null)
        or ("reminders"."trigger_kind" = 'at' and "reminders"."at" is not null and "reminders"."days_before" is null and "reminders"."time_of_day" is null)),
	CONSTRAINT "reminders_days_before_check" CHECK ("reminders"."days_before" between 0 and 365),
	CONSTRAINT "reminders_attempts_check" CHECK ("reminders"."attempts" >= 0),
	CONSTRAINT "reminders_error_code_check" CHECK ("reminders"."error_code" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "reminders_state_check" CHECK (("reminders"."state" = 'scheduled' and "reminders"."sent_at" is null and "reminders"."error_code" is null)
        or ("reminders"."state" in ('sent', 'recovered') and "reminders"."sent_at" is not null and "reminders"."fired_for" is not null and "reminders"."error_code" is null)
        or ("reminders"."state" = 'failed' and "reminders"."error_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "item_tags" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_tags_pkey" PRIMARY KEY("workspace_id","item_id","tag_id"),
	CONSTRAINT "item_tags_position_check" CHECK ("item_tags"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" "category_color" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "tags_name_check" CHECK (char_length("tags"."name") between 1 and 40 and "tags"."name" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "views" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	"kind" "view_kind" NOT NULL,
	"name" text NOT NULL,
	"built_in" boolean DEFAULT false NOT NULL,
	"options" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "views_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "views_name_check" CHECK (char_length("views"."name") between 1 and 100 and "views"."name" !~ '^\s|\s$'),
	CONSTRAINT "views_options_check" CHECK (jsonb_typeof("views"."options") = 'object'),
	CONSTRAINT "views_revision_check" CHECK ("views"."revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE "doc_operations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"doc_item_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"session_id" uuid,
	"kind" "doc_operation_kind" NOT NULL,
	"key" text NOT NULL,
	"content_md" text DEFAULT '' NOT NULL,
	"payload" jsonb,
	"trace_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_at" timestamp with time zone,
	"error_code" text,
	CONSTRAINT "doc_operations_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "doc_operations_doc_actor_key_unique" UNIQUE("workspace_id","doc_item_id","actor_id","key"),
	CONSTRAINT "doc_operations_key_check" CHECK (char_length("doc_operations"."key") between 1 and 200 and "doc_operations"."key" !~ '^\s|\s$'),
	CONSTRAINT "doc_operations_content_check" CHECK (("doc_operations"."kind" = 'append' and octet_length("doc_operations"."content_md") between 1 and 1048576 and "doc_operations"."payload" is null) or ("doc_operations"."kind" <> 'append' and "doc_operations"."content_md" = '' and "doc_operations"."payload" is not null and jsonb_typeof("doc_operations"."payload") = 'object' and octet_length("doc_operations"."payload"::text) <= 2097152)),
	CONSTRAINT "doc_operations_trace_check" CHECK ("doc_operations"."trace_id" ~ '^[0-9a-f]{32}$'),
	CONSTRAINT "doc_operations_error_code_check" CHECK ("doc_operations"."error_code" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "doc_operations_result_check" CHECK (num_nonnulls("doc_operations"."applied_at", "doc_operations"."error_code") <= 1)
);
--> statement-breakpoint
CREATE TABLE "docs" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_type" "item_type" DEFAULT 'doc' NOT NULL,
	"space_id" uuid,
	"folder_id" uuid,
	"list_id" uuid,
	"ydoc" "bytea",
	"projection_md" text DEFAULT '' NOT NULL,
	"blocks_json" jsonb,
	"projection_revision" integer DEFAULT 1 NOT NULL,
	"serializer_version" integer DEFAULT 1 NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"tsv" "tsvector" DEFAULT ''::tsvector NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "docs_workspace_item_unique" UNIQUE("workspace_id","item_id"),
	CONSTRAINT "docs_item_type_check" CHECK ("docs"."item_type" = 'doc'),
	CONSTRAINT "docs_location_check" CHECK (num_nonnulls("docs"."space_id", "docs"."folder_id", "docs"."list_id") = 1),
	CONSTRAINT "docs_projection_size_check" CHECK (octet_length("docs"."projection_md") <= 1048576),
	CONSTRAINT "docs_projection_revision_check" CHECK ("docs"."projection_revision" >= 1),
	CONSTRAINT "docs_serializer_version_check" CHECK ("docs"."serializer_version" >= 1),
	CONSTRAINT "docs_schema_version_check" CHECK ("docs"."schema_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "doc_version_authors" (
	"workspace_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	CONSTRAINT "doc_version_authors_pk" PRIMARY KEY("version_id","actor_id")
);
--> statement-breakpoint
CREATE TABLE "doc_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"doc_item_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"via" text NOT NULL,
	"operation_id" uuid,
	"restored_from_version_id" uuid,
	"projection_md" text NOT NULL,
	"blocks_json" jsonb NOT NULL,
	"block_digest" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"summary" jsonb NOT NULL,
	"schema_version" integer NOT NULL,
	"serializer_version" integer NOT NULL,
	"item_revision" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doc_versions_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "doc_versions_doc_seq_unique" UNIQUE("workspace_id","doc_item_id","seq"),
	CONSTRAINT "doc_versions_via_check" CHECK ("doc_versions"."via" in ('baseline', 'editor', 'mcp', 'brain', 'restore', 'undo')),
	CONSTRAINT "doc_versions_seq_check" CHECK ("doc_versions"."seq" >= 1),
	CONSTRAINT "doc_versions_operation_check" CHECK (("doc_versions"."via" in ('mcp', 'brain', 'restore', 'undo')) = ("doc_versions"."operation_id" is not null)),
	CONSTRAINT "doc_versions_restored_from_check" CHECK (("doc_versions"."via" = 'restore') = ("doc_versions"."restored_from_version_id" is not null)),
	CONSTRAINT "doc_versions_projection_size_check" CHECK (octet_length("doc_versions"."projection_md") <= 1048576),
	CONSTRAINT "doc_versions_json_check" CHECK (jsonb_typeof("doc_versions"."blocks_json") = 'array' and jsonb_typeof("doc_versions"."block_digest") = 'array' and jsonb_typeof("doc_versions"."summary") = 'object'),
	CONSTRAINT "doc_versions_content_hash_check" CHECK ("doc_versions"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "doc_versions_schema_version_check" CHECK ("doc_versions"."schema_version" >= 1),
	CONSTRAINT "doc_versions_serializer_version_check" CHECK ("doc_versions"."serializer_version" >= 1),
	CONSTRAINT "doc_versions_item_revision_check" CHECK ("doc_versions"."item_revision" >= 1),
	CONSTRAINT "doc_versions_updated_at_check" CHECK ("doc_versions"."updated_at" >= "doc_versions"."created_at")
);
--> statement-breakpoint
CREATE TABLE "eval_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "eval_run_kind" NOT NULL,
	"status" "eval_run_status" DEFAULT 'running' NOT NULL,
	"brain_version" text NOT NULL,
	"dataset_hash" text NOT NULL,
	"embedding_space_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"questions" integer NOT NULL,
	"metrics" jsonb,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"latency_p95_ms" integer,
	"trace_id" text,
	"error_code" text,
	CONSTRAINT "eval_runs_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "eval_runs_brain_version_check" CHECK (char_length("eval_runs"."brain_version") between 1 and 200 and "eval_runs"."brain_version" !~ '^\s|\s$'),
	CONSTRAINT "eval_runs_dataset_hash_check" CHECK ("eval_runs"."dataset_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "eval_runs_finished_check" CHECK ("eval_runs"."finished_at" >= "eval_runs"."started_at"),
	CONSTRAINT "eval_runs_questions_check" CHECK ("eval_runs"."questions" >= 0),
	CONSTRAINT "eval_runs_metrics_check" CHECK (jsonb_typeof("eval_runs"."metrics") = 'object'),
	CONSTRAINT "eval_runs_cost_check" CHECK ("eval_runs"."cost_micros" >= 0),
	CONSTRAINT "eval_runs_latency_check" CHECK ("eval_runs"."latency_p95_ms" >= 0),
	CONSTRAINT "eval_runs_trace_check" CHECK ("eval_runs"."trace_id" ~ '^[0-9a-f]{32}$'),
	CONSTRAINT "eval_runs_error_code_check" CHECK ("eval_runs"."error_code" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "eval_runs_state_check" CHECK (("eval_runs"."status" = 'running') = ("eval_runs"."finished_at" is null)
        and ("eval_runs"."status" <> 'completed' or "eval_runs"."metrics" is not null)
        and ("eval_runs"."status" = 'failed') = ("eval_runs"."error_code" is not null))
);
--> statement-breakpoint
CREATE TABLE "golden_review_queue" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"rating_id" uuid NOT NULL,
	"cause" "golden_cause" NOT NULL,
	"state" "golden_review_state" DEFAULT 'pending' NOT NULL,
	"decided_by_actor_id" uuid,
	"decided_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "golden_review_queue_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "golden_review_queue_rating_unique" UNIQUE("workspace_id","rating_id"),
	CONSTRAINT "golden_review_queue_decided_at_check" CHECK ("golden_review_queue"."decided_at" >= "golden_review_queue"."created_at"),
	CONSTRAINT "golden_review_queue_note_check" CHECK (char_length("golden_review_queue"."note") between 1 and 1000 and "golden_review_queue"."note" !~ '^\s|\s$'),
	CONSTRAINT "golden_review_queue_state_check" CHECK (("golden_review_queue"."state" = 'pending') = ("golden_review_queue"."decided_at" is null) and ("golden_review_queue"."decided_at" is null) = ("golden_review_queue"."decided_by_actor_id" is null))
);
--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_item_id" uuid NOT NULL,
	"owner_item_type" "item_type" NOT NULL,
	"file_item_id" uuid NOT NULL,
	"author_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "attachments_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "attachments_owner_type_check" CHECK ("attachments"."owner_item_type" in ('task', 'doc', 'chat'))
);
--> statement-breakpoint
CREATE TABLE "files" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_type" "item_type" DEFAULT 'file' NOT NULL,
	"storage_key" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint,
	"sha256" text,
	"state" "file_state" DEFAULT 'pending' NOT NULL,
	"available_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "files_workspace_item_unique" UNIQUE("workspace_id","item_id"),
	CONSTRAINT "files_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "files_item_type_check" CHECK ("files"."item_type" = 'file'),
	CONSTRAINT "files_storage_key_check" CHECK (char_length("files"."storage_key") between 1 and 512),
	CONSTRAINT "files_mime_type_check" CHECK (char_length("files"."mime_type") <= 255 and "files"."mime_type" ~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$'),
	CONSTRAINT "files_size_check" CHECK ("files"."size_bytes" between 1 and 26214400),
	CONSTRAINT "files_sha256_check" CHECK ("files"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "files_available_check" CHECK ("files"."state" <> 'available' or ("files"."size_bytes" is not null and "files"."sha256" is not null and "files"."available_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "github_credentials" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"nonce" "bytea" NOT NULL,
	"tag" "bytea" NOT NULL,
	"key_fingerprint" text NOT NULL,
	"scheme" smallint NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"login" text,
	"checked_at" timestamp with time zone,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"set_by_actor_id" uuid NOT NULL,
	CONSTRAINT "github_credentials_ciphertext_check" CHECK (octet_length("github_credentials"."ciphertext") between 1 and 4096),
	CONSTRAINT "github_credentials_nonce_check" CHECK (octet_length("github_credentials"."nonce") = 12),
	CONSTRAINT "github_credentials_tag_check" CHECK (octet_length("github_credentials"."tag") = 16),
	CONSTRAINT "github_credentials_fingerprint_check" CHECK ("github_credentials"."key_fingerprint" ~ '^[0-9a-f]{32}$'),
	CONSTRAINT "github_credentials_scheme_check" CHECK ("github_credentials"."scheme" = 1),
	CONSTRAINT "github_credentials_state_check" CHECK ("github_credentials"."state" in ('pending', 'ok', 'rejected')),
	CONSTRAINT "github_credentials_login_check" CHECK ("github_credentials"."login" is null or "github_credentials"."login" ~ '^[A-Za-z0-9-]{1,39}$'),
	CONSTRAINT "github_credentials_ok_login_check" CHECK ("github_credentials"."state" <> 'ok' or "github_credentials"."login" is not null)
);
--> statement-breakpoint
CREATE TABLE "task_pull_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"item_type" "item_type" DEFAULT 'task' NOT NULL,
	"owner" text NOT NULL,
	"repo" text NOT NULL,
	"number" integer NOT NULL,
	"title" text,
	"state" text,
	"author_login" text,
	"merged_at" timestamp with time zone,
	"pr_updated_at" timestamp with time zone,
	"etag" text,
	"sync_state" text DEFAULT 'pending' NOT NULL,
	"checked_at" timestamp with time zone,
	"linked_by_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_pull_requests_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "task_pull_requests_item_type_check" CHECK ("task_pull_requests"."item_type" = 'task'),
	CONSTRAINT "task_pull_requests_owner_check" CHECK ("task_pull_requests"."owner" ~ '^[A-Za-z0-9-]{1,39}$'),
	CONSTRAINT "task_pull_requests_repo_check" CHECK ("task_pull_requests"."repo" ~ '^[A-Za-z0-9._-]{1,100}$'),
	CONSTRAINT "task_pull_requests_number_check" CHECK ("task_pull_requests"."number" >= 1),
	CONSTRAINT "task_pull_requests_title_check" CHECK ("task_pull_requests"."title" is null or char_length("task_pull_requests"."title") between 1 and 1000),
	CONSTRAINT "task_pull_requests_state_check" CHECK ("task_pull_requests"."state" is null or "task_pull_requests"."state" in ('draft', 'open', 'merged', 'closed')),
	CONSTRAINT "task_pull_requests_author_check" CHECK ("task_pull_requests"."author_login" is null or "task_pull_requests"."author_login" ~ '^[A-Za-z0-9-]{1,39}(\[bot\])?$'),
	CONSTRAINT "task_pull_requests_etag_check" CHECK ("task_pull_requests"."etag" is null or char_length("task_pull_requests"."etag") between 1 and 200),
	CONSTRAINT "task_pull_requests_sync_state_check" CHECK ("task_pull_requests"."sync_state" in ('pending', 'ok', 'no_token', 'token_rejected', 'no_access', 'error')),
	CONSTRAINT "task_pull_requests_pending_check" CHECK (("task_pull_requests"."sync_state" = 'pending') = ("task_pull_requests"."checked_at" is null)),
	CONSTRAINT "task_pull_requests_snapshot_check" CHECK (("task_pull_requests"."state" is null) = ("task_pull_requests"."title" is null))
);
--> statement-breakpoint
CREATE TABLE "folders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"space_id" uuid NOT NULL,
	"parent_folder_id" uuid,
	"path_ids" uuid[] NOT NULL,
	"parent_path_ids" uuid[] GENERATED ALWAYS AS (case when cardinality(path_ids) > 1 then trim_array(path_ids, 1) end) STORED,
	"name" text NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "folders_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "folders_workspace_space_id_unique" UNIQUE("workspace_id","space_id","id"),
	CONSTRAINT "folders_path_unique" UNIQUE("workspace_id","space_id","path_ids"),
	CONSTRAINT "folders_name_check" CHECK (char_length("folders"."name") between 1 and 200 and "folders"."name" !~ '^\s|\s$'),
	CONSTRAINT "folders_archived_check" CHECK ("folders"."archived_at" >= "folders"."created_at"),
	CONSTRAINT "folders_path_shape_check" CHECK (array_ndims("folders"."path_ids") = 1 and array_lower("folders"."path_ids", 1) = 1 and array_position("folders"."path_ids", null) is null),
	CONSTRAINT "folders_depth_check" CHECK (cardinality("folders"."path_ids") between 1 and 4),
	CONSTRAINT "folders_path_last_check" CHECK ("folders"."path_ids"[cardinality("folders"."path_ids")] = "folders"."id"),
	CONSTRAINT "folders_parent_null_check" CHECK (("folders"."parent_folder_id" is null) = (cardinality("folders"."path_ids") = 1)),
	CONSTRAINT "folders_parent_penultimate_check" CHECK ("folders"."parent_folder_id" is null or "folders"."path_ids"[cardinality("folders"."path_ids") - 1] = "folders"."parent_folder_id")
);
--> statement-breakpoint
CREATE TABLE "lists" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"space_id" uuid NOT NULL,
	"folder_id" uuid,
	"name" text NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "lists_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "lists_name_check" CHECK (char_length("lists"."name") between 1 and 200 and "lists"."name" !~ '^\s|\s$'),
	CONSTRAINT "lists_archived_check" CHECK ("lists"."archived_at" >= "lists"."created_at")
);
--> statement-breakpoint
CREATE TABLE "spaces" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"ai_policy" "ai_policy" DEFAULT 'allowed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "spaces_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "spaces_name_check" CHECK (char_length("spaces"."name") between 1 and 200 and "spaces"."name" !~ '^\s|\s$'),
	CONSTRAINT "spaces_archived_check" CHECK ("spaces"."archived_at" >= "spaces"."created_at")
);
--> statement-breakpoint
CREATE TABLE "statuses" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"group" "status_group" NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statuses_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "statuses_workspace_list_id_unique" UNIQUE("workspace_id","list_id","id"),
	CONSTRAINT "statuses_name_check" CHECK (char_length("statuses"."name") between 1 and 100 and "statuses"."name" !~ '^\s|\s$'),
	CONSTRAINT "statuses_color_check" CHECK ("statuses"."color" in ('gray', 'brown', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'red'))
);
--> statement-breakpoint
CREATE TABLE "actors" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "actor_kind" NOT NULL,
	"user_id" uuid,
	"name" text NOT NULL,
	"system_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "actors_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "actors_workspace_user_unique" UNIQUE("workspace_id","user_id"),
	CONSTRAINT "actors_kind_user_check" CHECK (("actors"."kind" = 'user') = ("actors"."user_id" is not null)),
	CONSTRAINT "actors_system_key_check" CHECK ("actors"."system_key" is null or ("actors"."kind" = 'agent' and "actors"."system_key" in ('brain'))),
	CONSTRAINT "actors_name_check" CHECK (char_length("actors"."name") between 1 and 200 and "actors"."name" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "auth_sessions_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "auth_sessions_expiry_check" CHECK ("auth_sessions"."expires_at" > "auth_sessions"."created_at")
);
--> statement-breakpoint
CREATE TABLE "auth_throttle" (
	"scope" "throttle_scope" NOT NULL,
	"key_hash" text NOT NULL,
	"failures" integer NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"blocked_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_throttle_pkey" PRIMARY KEY("scope","key_hash"),
	CONSTRAINT "auth_throttle_key_hash_check" CHECK ("auth_throttle"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "auth_throttle_failures_check" CHECK ("auth_throttle"."failures" >= 1),
	CONSTRAINT "auth_throttle_blocked_check" CHECK ("auth_throttle"."blocked_until" > "auth_throttle"."window_start")
);
--> statement-breakpoint
CREATE TABLE "user_identities" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" "identity_provider" NOT NULL,
	"subject" text NOT NULL,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "user_identities_provider_subject_unique" UNIQUE("provider","subject"),
	CONSTRAINT "user_identities_user_provider_unique" UNIQUE("user_id","provider"),
	CONSTRAINT "user_identities_subject_check" CHECK (char_length("user_identities"."subject") between 1 and 255),
	CONSTRAINT "user_identities_email_check" CHECK ("user_identities"."email" = lower("user_identities"."email") and "user_identities"."email" ~ '^[^\s@]+@[^\s@]+$')
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text,
	"timezone" text DEFAULT 'America/Sao_Paulo' NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_email_check" CHECK ("users"."email" = lower("users"."email") and "users"."email" ~ '^[^\s@]+@[^\s@]+$'),
	CONSTRAINT "users_timezone_check" CHECK (char_length("users"."timezone") > 0),
	CONSTRAINT "users_locale_check" CHECK ("users"."locale" in ('en', 'pt-BR'))
);
--> statement-breakpoint
CREATE TABLE "workspace_members" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "member_role" DEFAULT 'owner' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_members_pkey" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_name_check" CHECK (char_length("workspaces"."name") between 1 and 200 and "workspaces"."name" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "import_jobs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"agent_actor_id" uuid NOT NULL,
	"vault" text NOT NULL,
	"total" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_jobs_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "import_jobs_vault_check" CHECK (char_length("import_jobs"."vault") between 1 and 200 and "import_jobs"."vault" !~ '^\s|\s$'),
	CONSTRAINT "import_jobs_total_check" CHECK ("import_jobs"."total" >= 0),
	CONSTRAINT "import_jobs_finished_check" CHECK ("import_jobs"."finished_at" >= "import_jobs"."started_at")
);
--> statement-breakpoint
CREATE TABLE "import_notes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"import_job_id" uuid NOT NULL,
	"vault_path" text NOT NULL,
	"title" text NOT NULL,
	"kind" "import_note_kind" NOT NULL,
	"status" "import_note_status" NOT NULL,
	"target_item_id" uuid,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"error_code" text,
	"raw_content" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"space_id" uuid,
	"folder_id" uuid,
	"list_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_notes_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "import_notes_job_path_unique" UNIQUE("workspace_id","import_job_id","vault_path"),
	CONSTRAINT "import_notes_job_id_unique" UNIQUE("workspace_id","import_job_id","id"),
	CONSTRAINT "import_notes_vault_path_check" CHECK (char_length("import_notes"."vault_path") between 1 and 1024),
	CONSTRAINT "import_notes_title_check" CHECK (char_length("import_notes"."title") between 1 and 500 and "import_notes"."title" !~ '^\s|\s$'),
	CONSTRAINT "import_notes_error_code_check" CHECK ("import_notes"."error_code" ~ '^[a-z][a-z0-9_]*$'),
	CONSTRAINT "import_notes_raw_content_check" CHECK (octet_length("import_notes"."raw_content") <= 1048576),
	CONSTRAINT "import_notes_attempts_check" CHECK ("import_notes"."attempts" >= 0),
	CONSTRAINT "import_notes_location_check" CHECK (num_nonnulls("import_notes"."space_id", "import_notes"."folder_id", "import_notes"."list_id") <= 1),
	CONSTRAINT "import_notes_task_location_check" CHECK ("import_notes"."kind" <> 'task' or ("import_notes"."space_id" is null and "import_notes"."folder_id" is null)),
	CONSTRAINT "import_notes_status_check" CHECK (("import_notes"."status" = 'imported' and "import_notes"."target_item_id" is not null and "import_notes"."error_code" is null and "import_notes"."raw_content" is null)
        or ("import_notes"."status" = 'failed' and "import_notes"."error_code" is not null and "import_notes"."target_item_id" is null))
);
--> statement-breakpoint
CREATE TABLE "import_unresolved_links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"import_job_id" uuid NOT NULL,
	"from_note_id" uuid NOT NULL,
	"target" text NOT NULL,
	"suggestion_item_id" uuid,
	"resolved_item_id" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_unresolved_links_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "import_unresolved_links_note_target_unique" UNIQUE("workspace_id","from_note_id","target"),
	CONSTRAINT "import_unresolved_links_target_check" CHECK (char_length("import_unresolved_links"."target") between 1 and 500 and "import_unresolved_links"."target" !~ '^\s|\s$'),
	CONSTRAINT "import_unresolved_links_resolved_check" CHECK (("import_unresolved_links"."resolved_item_id" is null) = ("import_unresolved_links"."resolved_at" is null))
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"type" "item_type" NOT NULL,
	"title" text NOT NULL,
	"ref" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"author_actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"deleted_by_actor_id" uuid,
	"source" text,
	"source_account" text,
	"source_external_id" text,
	CONSTRAINT "items_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "items_workspace_id_type_unique" UNIQUE("workspace_id","id","type"),
	CONSTRAINT "items_workspace_ref_unique" UNIQUE("workspace_id","ref"),
	CONSTRAINT "items_deleted_by_check" CHECK ("items"."deleted_by_actor_id" is null or "items"."deleted_at" is not null),
	CONSTRAINT "items_title_check" CHECK (char_length("items"."title") between 1 and 500 and "items"."title" !~ '^\s|\s$'),
	CONSTRAINT "items_ref_check" CHECK ("items"."ref" ~ '^[A-Z][A-Z0-9]*-[1-9][0-9]*$'),
	CONSTRAINT "items_revision_check" CHECK ("items"."revision" >= 1),
	CONSTRAINT "items_source_check" CHECK (("items"."source" is null) = ("items"."source_external_id" is null) and ("items"."source_account" is null or "items"."source" is not null))
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_type" "item_type" DEFAULT 'task' NOT NULL,
	"list_id" uuid NOT NULL,
	"parent_task_id" uuid,
	"description_md" text DEFAULT '' NOT NULL,
	"status_id" uuid NOT NULL,
	"task_type" "task_type" DEFAULT 'task' NOT NULL,
	"priority" "task_priority",
	"start_date" date,
	"due_date" date,
	"due_at" timestamp with time zone,
	"assignee_actor_id" uuid,
	"estimate_minutes" integer,
	"recurrence" jsonb,
	"recurrence_spawned_task_id" uuid,
	"position" text COLLATE "C" NOT NULL,
	"tsv" "tsvector" DEFAULT ''::tsvector NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tasks_workspace_list_item_unique" UNIQUE("workspace_id","list_id","item_id"),
	CONSTRAINT "tasks_item_type_check" CHECK ("tasks"."item_type" = 'task'),
	CONSTRAINT "tasks_parent_not_self_check" CHECK ("tasks"."parent_task_id" <> "tasks"."item_id"),
	CONSTRAINT "tasks_description_check" CHECK (char_length("tasks"."description_md") <= 50000),
	CONSTRAINT "tasks_recurrence_check" CHECK (jsonb_typeof("tasks"."recurrence") = 'object'),
	CONSTRAINT "tasks_recurrence_spawned_check" CHECK ("tasks"."recurrence_spawned_task_id" <> "tasks"."item_id"),
	CONSTRAINT "tasks_estimate_check" CHECK ("tasks"."estimate_minutes" >= 0),
	CONSTRAINT "tasks_position_check" CHECK (char_length("tasks"."position") > 0)
);
--> statement-breakpoint
CREATE TABLE "oauth_authorization_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"client_ref" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"state" text NOT NULL,
	"resource" text NOT NULL,
	"issuer" text NOT NULL,
	"requested_scopes" text[] NOT NULL,
	"binding_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "oauth_authorization_requests_challenge_check" CHECK ("oauth_authorization_requests"."code_challenge" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "oauth_authorization_requests_state_check" CHECK (char_length("oauth_authorization_requests"."state") between 1 and 1000),
	CONSTRAINT "oauth_authorization_requests_scopes_check" CHECK ("oauth_authorization_requests"."requested_scopes" <@ array['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write']::text[]),
	CONSTRAINT "oauth_authorization_requests_binding_check" CHECK ("oauth_authorization_requests"."binding_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "oauth_authorization_requests_expiry_check" CHECK ("oauth_authorization_requests"."expires_at" > "oauth_authorization_requests"."created_at")
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"client_id" text NOT NULL,
	"kind" text NOT NULL,
	"client_name" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"authorized_at" timestamp with time zone,
	"metadata_expires_at" timestamp with time zone,
	CONSTRAINT "oauth_clients_client_id_unique" UNIQUE("client_id"),
	CONSTRAINT "oauth_clients_client_id_check" CHECK (char_length("oauth_clients"."client_id") between 1 and 2000),
	CONSTRAINT "oauth_clients_kind_check" CHECK ("oauth_clients"."kind" in ('registered', 'metadata_document')),
	CONSTRAINT "oauth_clients_name_check" CHECK (char_length("oauth_clients"."client_name") between 1 and 200 and "oauth_clients"."client_name" !~ '^\s|\s$'),
	CONSTRAINT "oauth_clients_redirect_uris_check" CHECK (cardinality("oauth_clients"."redirect_uris") between 1 and 10),
	CONSTRAINT "oauth_clients_metadata_check" CHECK (("oauth_clients"."kind" = 'metadata_document') = ("oauth_clients"."metadata_expires_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "mutation_plans" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"agent_actor_id" uuid NOT NULL,
	"kind" "plan_kind" NOT NULL,
	"title" text NOT NULL,
	"operations" jsonb NOT NULL,
	"labels" jsonb NOT NULL,
	"hash" text NOT NULL,
	"state" "plan_state" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_by_actor_id" uuid,
	"decided_at" timestamp with time zone,
	"outcome" jsonb,
	CONSTRAINT "mutation_plans_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "mutation_plans_title_check" CHECK (char_length("mutation_plans"."title") between 1 and 200 and "mutation_plans"."title" !~ '^\s|\s$'),
	CONSTRAINT "mutation_plans_operations_check" CHECK (jsonb_typeof("mutation_plans"."operations") = 'array' and jsonb_array_length("mutation_plans"."operations") between 1 and 100),
	CONSTRAINT "mutation_plans_labels_check" CHECK (jsonb_typeof("mutation_plans"."labels") = 'object'),
	CONSTRAINT "mutation_plans_outcome_check" CHECK (jsonb_typeof("mutation_plans"."outcome") = 'object'),
	CONSTRAINT "mutation_plans_hash_check" CHECK ("mutation_plans"."hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "mutation_plans_expiry_check" CHECK ("mutation_plans"."expires_at" > "mutation_plans"."created_at" and "mutation_plans"."expires_at" <= "mutation_plans"."created_at" + interval '15 minutes'),
	CONSTRAINT "mutation_plans_state_check" CHECK (("mutation_plans"."state" = 'pending') = ("mutation_plans"."decided_at" is null)
        and ("mutation_plans"."state" = 'pending') = ("mutation_plans"."decided_by_actor_id" is null)
        and ("mutation_plans"."state" in ('applied', 'conflict', 'failed')) = ("mutation_plans"."outcome" is not null))
);
--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."agent_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_compensated_fk" FOREIGN KEY ("workspace_id","compensated_activity_id") REFERENCES "public"."activity"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ref_counters" ADD CONSTRAINT "ref_counters_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_credentials" ADD CONSTRAINT "ai_credentials_settings_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."ai_settings"("workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_credentials" ADD CONSTRAINT "ai_credentials_set_by_fk" FOREIGN KEY ("workspace_id","set_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_updated_by_fk" FOREIGN KEY ("workspace_id","updated_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_budgets" ADD CONSTRAINT "ai_budgets_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_budget_fk" FOREIGN KEY ("workspace_id","provider","day") REFERENCES "public"."ai_budgets"("workspace_id","provider","day") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_agent_fk" FOREIGN KEY ("workspace_id","agent_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_authorized_by_fk" FOREIGN KEY ("authorized_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_places" ADD CONSTRAINT "connection_places_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connections"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_places" ADD CONSTRAINT "connection_places_space_fk" FOREIGN KEY ("workspace_id","space_id") REFERENCES "public"."spaces"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_places" ADD CONSTRAINT "connection_places_folder_fk" FOREIGN KEY ("workspace_id","folder_id") REFERENCES "public"."folders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_places" ADD CONSTRAINT "connection_places_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_agent_fk" FOREIGN KEY ("workspace_id","agent_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_created_by_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_oauth_client_fk" FOREIGN KEY ("oauth_client_id") REFERENCES "public"."oauth_clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_download_tickets" ADD CONSTRAINT "mcp_download_tickets_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_download_tickets" ADD CONSTRAINT "mcp_download_tickets_token_fk" FOREIGN KEY ("workspace_id","token_id") REFERENCES "public"."connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_download_tickets" ADD CONSTRAINT "mcp_download_tickets_agent_fk" FOREIGN KEY ("workspace_id","agent_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_download_tickets" ADD CONSTRAINT "mcp_download_tickets_file_fk" FOREIGN KEY ("workspace_id","file_item_id") REFERENCES "public"."files"("workspace_id","item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_upload_tickets" ADD CONSTRAINT "mcp_upload_tickets_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_upload_tickets" ADD CONSTRAINT "mcp_upload_tickets_token_fk" FOREIGN KEY ("workspace_id","token_id") REFERENCES "public"."connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_upload_tickets" ADD CONSTRAINT "mcp_upload_tickets_agent_fk" FOREIGN KEY ("workspace_id","agent_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_upload_tickets" ADD CONSTRAINT "mcp_upload_tickets_owner_fk" FOREIGN KEY ("workspace_id","owner_item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_grant_fk" FOREIGN KEY ("workspace_id","grant_id") REFERENCES "public"."oauth_grants"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_space_fk" FOREIGN KEY ("workspace_id","embedding_space_id","embedding_dimension") REFERENCES "public"."embedding_spaces"("workspace_id","id","dimension") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_spaces" ADD CONSTRAINT "embedding_spaces_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projection_state" ADD CONSTRAINT "projection_state_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_conversations" ADD CONSTRAINT "chat_conversations_item_fk" FOREIGN KEY ("workspace_id","item_id","item_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_actions" ADD CONSTRAINT "chat_doc_actions_message_fk" FOREIGN KEY ("workspace_id","message_id","message_role") REFERENCES "public"."chat_messages"("workspace_id","id","role") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_actions" ADD CONSTRAINT "chat_doc_actions_doc_fk" FOREIGN KEY ("workspace_id","doc_id","doc_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_actions" ADD CONSTRAINT "chat_doc_actions_activity_fk" FOREIGN KEY ("workspace_id","activity_id") REFERENCES "public"."activity"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_actions" ADD CONSTRAINT "chat_doc_actions_requested_by_fk" FOREIGN KEY ("workspace_id","requested_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_edits" ADD CONSTRAINT "chat_doc_edits_message_fk" FOREIGN KEY ("workspace_id","message_id","message_role") REFERENCES "public"."chat_messages"("workspace_id","id","role") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_edits" ADD CONSTRAINT "chat_doc_edits_doc_fk" FOREIGN KEY ("workspace_id","doc_item_id") REFERENCES "public"."docs"("workspace_id","item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_edits" ADD CONSTRAINT "chat_doc_edits_operation_fk" FOREIGN KEY ("workspace_id","operation_id") REFERENCES "public"."doc_operations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_edits" ADD CONSTRAINT "chat_doc_edits_undo_operation_fk" FOREIGN KEY ("workspace_id","undo_operation_id") REFERENCES "public"."doc_operations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_edits" ADD CONSTRAINT "chat_doc_edits_activity_fk" FOREIGN KEY ("workspace_id","activity_id") REFERENCES "public"."activity"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_edits" ADD CONSTRAINT "chat_doc_edits_requested_by_fk" FOREIGN KEY ("workspace_id","requested_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_doc_edits" ADD CONSTRAINT "chat_doc_edits_undone_by_fk" FOREIGN KEY ("workspace_id","undone_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_conversation_fk" FOREIGN KEY ("workspace_id","conversation_item_id") REFERENCES "public"."chat_conversations"("workspace_id","item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_author_fk" FOREIGN KEY ("workspace_id","author_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_usage_fk" FOREIGN KEY ("workspace_id","usage_id") REFERENCES "public"."ai_usage"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_ratings" ADD CONSTRAINT "chat_ratings_message_fk" FOREIGN KEY ("workspace_id","message_id","message_role") REFERENCES "public"."chat_messages"("workspace_id","id","role") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_ratings" ADD CONSTRAINT "chat_ratings_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_structure_actions" ADD CONSTRAINT "chat_structure_actions_message_fk" FOREIGN KEY ("workspace_id","message_id","message_role") REFERENCES "public"."chat_messages"("workspace_id","id","role") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_structure_actions" ADD CONSTRAINT "chat_structure_actions_folder_fk" FOREIGN KEY ("workspace_id","folder_id") REFERENCES "public"."folders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_structure_actions" ADD CONSTRAINT "chat_structure_actions_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_structure_actions" ADD CONSTRAINT "chat_structure_actions_space_fk" FOREIGN KEY ("workspace_id","space_id") REFERENCES "public"."spaces"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_structure_actions" ADD CONSTRAINT "chat_structure_actions_doc_fk" FOREIGN KEY ("workspace_id","doc_id") REFERENCES "public"."docs"("workspace_id","item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_structure_actions" ADD CONSTRAINT "chat_structure_actions_activity_fk" FOREIGN KEY ("workspace_id","activity_id") REFERENCES "public"."activity"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_structure_actions" ADD CONSTRAINT "chat_structure_actions_requested_by_fk" FOREIGN KEY ("workspace_id","requested_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_task_edits" ADD CONSTRAINT "chat_task_edits_message_fk" FOREIGN KEY ("workspace_id","message_id","message_role") REFERENCES "public"."chat_messages"("workspace_id","id","role") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_task_edits" ADD CONSTRAINT "chat_task_edits_task_fk" FOREIGN KEY ("workspace_id","task_id","task_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_task_edits" ADD CONSTRAINT "chat_task_edits_activity_fk" FOREIGN KEY ("workspace_id","activity_id") REFERENCES "public"."activity"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_task_edits" ADD CONSTRAINT "chat_task_edits_requested_by_fk" FOREIGN KEY ("workspace_id","requested_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_task_proposals" ADD CONSTRAINT "chat_task_proposals_message_fk" FOREIGN KEY ("workspace_id","message_id") REFERENCES "public"."chat_messages"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_task_proposals" ADD CONSTRAINT "chat_task_proposals_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_task_proposals" ADD CONSTRAINT "chat_task_proposals_decided_by_fk" FOREIGN KEY ("workspace_id","decided_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_items" ADD CONSTRAINT "checklist_items_checklist_fk" FOREIGN KEY ("workspace_id","checklist_id") REFERENCES "public"."checklists"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklists" ADD CONSTRAINT "checklists_item_fk" FOREIGN KEY ("workspace_id","item_id","item_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_author_fk" FOREIGN KEY ("workspace_id","author_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."agent_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_defs" ADD CONSTRAINT "field_defs_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_lists" ADD CONSTRAINT "field_lists_field_fk" FOREIGN KEY ("workspace_id","field_id") REFERENCES "public"."field_defs"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_lists" ADD CONSTRAINT "field_lists_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_options" ADD CONSTRAINT "field_options_field_fk" FOREIGN KEY ("workspace_id","field_id","field_type") REFERENCES "public"."field_defs"("workspace_id","id","type") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_values" ADD CONSTRAINT "field_values_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_values" ADD CONSTRAINT "field_values_field_fk" FOREIGN KEY ("workspace_id","field_id","field_type") REFERENCES "public"."field_defs"("workspace_id","id","type") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "field_values" ADD CONSTRAINT "field_values_option_fk" FOREIGN KEY ("workspace_id","field_id","option_id") REFERENCES "public"."field_options"("workspace_id","field_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_from_fk" FOREIGN KEY ("workspace_id","from_item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_to_fk" FOREIGN KEY ("workspace_id","to_item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_author_fk" FOREIGN KEY ("workspace_id","author_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_fk" FOREIGN KEY ("workspace_id","recipient_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_reminder_fk" FOREIGN KEY ("workspace_id","reminder_id") REFERENCES "public"."reminders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_item_fk" FOREIGN KEY ("workspace_id","item_id","item_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_author_fk" FOREIGN KEY ("workspace_id","author_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_tags" ADD CONSTRAINT "item_tags_item_fk" FOREIGN KEY ("workspace_id","item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_tags" ADD CONSTRAINT "item_tags_tag_fk" FOREIGN KEY ("workspace_id","tag_id") REFERENCES "public"."tags"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "views" ADD CONSTRAINT "views_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_operations" ADD CONSTRAINT "doc_operations_doc_fk" FOREIGN KEY ("workspace_id","doc_item_id") REFERENCES "public"."docs"("workspace_id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_operations" ADD CONSTRAINT "doc_operations_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_operations" ADD CONSTRAINT "doc_operations_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."agent_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_item_fk" FOREIGN KEY ("workspace_id","item_id","item_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_space_fk" FOREIGN KEY ("workspace_id","space_id") REFERENCES "public"."spaces"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_folder_fk" FOREIGN KEY ("workspace_id","folder_id") REFERENCES "public"."folders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "docs" ADD CONSTRAINT "docs_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_version_authors" ADD CONSTRAINT "doc_version_authors_version_fk" FOREIGN KEY ("workspace_id","version_id") REFERENCES "public"."doc_versions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_version_authors" ADD CONSTRAINT "doc_version_authors_actor_fk" FOREIGN KEY ("workspace_id","actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_versions" ADD CONSTRAINT "doc_versions_doc_fk" FOREIGN KEY ("workspace_id","doc_item_id") REFERENCES "public"."docs"("workspace_id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_versions" ADD CONSTRAINT "doc_versions_operation_fk" FOREIGN KEY ("workspace_id","operation_id") REFERENCES "public"."doc_operations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doc_versions" ADD CONSTRAINT "doc_versions_restored_from_fk" FOREIGN KEY ("workspace_id","restored_from_version_id") REFERENCES "public"."doc_versions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_space_fk" FOREIGN KEY ("workspace_id","embedding_space_id") REFERENCES "public"."embedding_spaces"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "golden_review_queue" ADD CONSTRAINT "golden_review_queue_rating_fk" FOREIGN KEY ("workspace_id","rating_id") REFERENCES "public"."chat_ratings"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "golden_review_queue" ADD CONSTRAINT "golden_review_queue_decided_by_fk" FOREIGN KEY ("workspace_id","decided_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_owner_fk" FOREIGN KEY ("workspace_id","owner_item_id","owner_item_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_file_fk" FOREIGN KEY ("workspace_id","file_item_id") REFERENCES "public"."files"("workspace_id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_author_fk" FOREIGN KEY ("workspace_id","author_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_item_fk" FOREIGN KEY ("workspace_id","item_id","item_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_credentials" ADD CONSTRAINT "github_credentials_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_credentials" ADD CONSTRAINT "github_credentials_set_by_fk" FOREIGN KEY ("workspace_id","set_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_pull_requests" ADD CONSTRAINT "task_pull_requests_item_fk" FOREIGN KEY ("workspace_id","item_id","item_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_pull_requests" ADD CONSTRAINT "task_pull_requests_linked_by_fk" FOREIGN KEY ("workspace_id","linked_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_space_fk" FOREIGN KEY ("workspace_id","space_id") REFERENCES "public"."spaces"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_parent_fk" FOREIGN KEY ("workspace_id","space_id","parent_path_ids") REFERENCES "public"."folders"("workspace_id","space_id","path_ids") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lists" ADD CONSTRAINT "lists_space_fk" FOREIGN KEY ("workspace_id","space_id") REFERENCES "public"."spaces"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lists" ADD CONSTRAINT "lists_folder_fk" FOREIGN KEY ("workspace_id","space_id","folder_id") REFERENCES "public"."folders"("workspace_id","space_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statuses" ADD CONSTRAINT "statuses_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actors" ADD CONSTRAINT "actors_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actors" ADD CONSTRAINT "actors_member_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_user_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."agent_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_agent_fk" FOREIGN KEY ("workspace_id","agent_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_notes" ADD CONSTRAINT "import_notes_job_fk" FOREIGN KEY ("workspace_id","import_job_id") REFERENCES "public"."import_jobs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_notes" ADD CONSTRAINT "import_notes_target_fk" FOREIGN KEY ("workspace_id","target_item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_notes" ADD CONSTRAINT "import_notes_space_fk" FOREIGN KEY ("workspace_id","space_id") REFERENCES "public"."spaces"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_notes" ADD CONSTRAINT "import_notes_folder_fk" FOREIGN KEY ("workspace_id","folder_id") REFERENCES "public"."folders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_notes" ADD CONSTRAINT "import_notes_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_unresolved_links" ADD CONSTRAINT "import_unresolved_links_note_fk" FOREIGN KEY ("workspace_id","import_job_id","from_note_id") REFERENCES "public"."import_notes"("workspace_id","import_job_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_unresolved_links" ADD CONSTRAINT "import_unresolved_links_suggestion_fk" FOREIGN KEY ("workspace_id","suggestion_item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_unresolved_links" ADD CONSTRAINT "import_unresolved_links_resolved_fk" FOREIGN KEY ("workspace_id","resolved_item_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_workspace_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_author_fk" FOREIGN KEY ("workspace_id","author_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_deleted_by_fk" FOREIGN KEY ("workspace_id","deleted_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_item_fk" FOREIGN KEY ("workspace_id","item_id","item_type") REFERENCES "public"."items"("workspace_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_list_fk" FOREIGN KEY ("workspace_id","list_id") REFERENCES "public"."lists"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_status_fk" FOREIGN KEY ("workspace_id","list_id","status_id") REFERENCES "public"."statuses"("workspace_id","list_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_fk" FOREIGN KEY ("workspace_id","assignee_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_parent_fk" FOREIGN KEY ("workspace_id","list_id","parent_task_id") REFERENCES "public"."tasks"("workspace_id","list_id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_recurrence_spawned_task_fk" FOREIGN KEY ("workspace_id","recurrence_spawned_task_id") REFERENCES "public"."items"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_requests" ADD CONSTRAINT "oauth_authorization_requests_client_fk" FOREIGN KEY ("client_ref") REFERENCES "public"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mutation_plans" ADD CONSTRAINT "mutation_plans_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "public"."agent_sessions"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mutation_plans" ADD CONSTRAINT "mutation_plans_agent_fk" FOREIGN KEY ("workspace_id","agent_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mutation_plans" ADD CONSTRAINT "mutation_plans_decided_by_fk" FOREIGN KEY ("workspace_id","decided_by_actor_id") REFERENCES "public"."actors"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "activity_compensated_unique_idx" ON "activity" USING btree ("workspace_id","compensated_activity_id") WHERE "activity"."compensated_activity_id" is not null;--> statement-breakpoint
CREATE INDEX "activity_item_idx" ON "activity" USING btree ("workspace_id","item_id","created_at");--> statement-breakpoint
CREATE INDEX "activity_session_idx" ON "activity" USING btree ("workspace_id","session_id");--> statement-breakpoint
CREATE INDEX "ai_usage_budget_idx" ON "ai_usage" USING btree ("workspace_id","provider","day");--> statement-breakpoint
CREATE INDEX "ai_usage_reserved_expiry_idx" ON "ai_usage" USING btree ("expires_at") WHERE "ai_usage"."state" = 'reserved';--> statement-breakpoint
CREATE INDEX "ai_usage_feature_idx" ON "ai_usage" USING btree ("workspace_id","feature","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_sessions_one_open_per_agent_idx" ON "agent_sessions" USING btree ("workspace_id","agent_actor_id") WHERE "agent_sessions"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "connections_agent_idx" ON "connections" USING btree ("workspace_id","agent_actor_id");--> statement-breakpoint
CREATE INDEX "mcp_download_tickets_token_idx" ON "mcp_download_tickets" USING btree ("workspace_id","token_id","expires_at");--> statement-breakpoint
CREATE INDEX "mcp_upload_tickets_token_idx" ON "mcp_upload_tickets" USING btree ("workspace_id","token_id","expires_at");--> statement-breakpoint
CREATE INDEX "oauth_tokens_grant_idx" ON "oauth_tokens" USING btree ("workspace_id","grant_id");--> statement-breakpoint
CREATE INDEX "backup_runs_operation_started_idx" ON "backup_runs" USING btree ("operation","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "chunks_item_idx" ON "chunks" USING btree ("workspace_id","item_id");--> statement-breakpoint
CREATE INDEX "chunks_space_idx" ON "chunks" USING btree ("workspace_id","embedding_space_id") WHERE "chunks"."embedding" is not null;--> statement-breakpoint
CREATE INDEX "chunks_embedded_hash_idx" ON "chunks" USING btree ("workspace_id","embedding_space_id","embedded_text_hash") WHERE "chunks"."embedding" is not null;--> statement-breakpoint
CREATE INDEX "chunks_tsv_gin_idx" ON "chunks" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "projection_state_stale_idx" ON "projection_state" USING btree ("workspace_id","projection") WHERE "projection_state"."published_generation" is null or "projection_state"."published_generation" < "projection_state"."desired_generation";--> statement-breakpoint
CREATE INDEX "chat_conversations_recent_idx" ON "chat_conversations" USING btree ("workspace_id","last_message_at" DESC NULLS LAST,"item_id");--> statement-breakpoint
CREATE INDEX "chat_doc_actions_doc_idx" ON "chat_doc_actions" USING btree ("workspace_id","doc_id");--> statement-breakpoint
CREATE INDEX "chat_doc_edits_doc_idx" ON "chat_doc_edits" USING btree ("workspace_id","doc_item_id");--> statement-breakpoint
CREATE INDEX "chat_structure_actions_folder_idx" ON "chat_structure_actions" USING btree ("workspace_id","folder_id");--> statement-breakpoint
CREATE INDEX "chat_structure_actions_list_idx" ON "chat_structure_actions" USING btree ("workspace_id","list_id");--> statement-breakpoint
CREATE INDEX "chat_structure_actions_doc_idx" ON "chat_structure_actions" USING btree ("workspace_id","doc_id");--> statement-breakpoint
CREATE INDEX "chat_structure_actions_space_idx" ON "chat_structure_actions" USING btree ("workspace_id","space_id");--> statement-breakpoint
CREATE INDEX "chat_task_edits_task_idx" ON "chat_task_edits" USING btree ("workspace_id","task_id");--> statement-breakpoint
CREATE INDEX "checklist_items_position_idx" ON "checklist_items" USING btree ("workspace_id","checklist_id","position");--> statement-breakpoint
CREATE INDEX "checklists_item_idx" ON "checklists" USING btree ("workspace_id","item_id");--> statement-breakpoint
CREATE INDEX "comments_item_idx" ON "comments" USING btree ("workspace_id","item_id","created_at","id");--> statement-breakpoint
CREATE INDEX "comments_session_idx" ON "comments" USING btree ("workspace_id","session_id") WHERE "comments"."session_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_list_unique_idx" ON "favorites" USING btree ("workspace_id","actor_id","list_id") WHERE "favorites"."list_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "favorites_item_unique_idx" ON "favorites" USING btree ("workspace_id","actor_id","item_id") WHERE "favorites"."item_id" is not null;--> statement-breakpoint
CREATE INDEX "favorites_actor_idx" ON "favorites" USING btree ("workspace_id","actor_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "field_defs_name_unique_idx" ON "field_defs" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE INDEX "field_lists_list_idx" ON "field_lists" USING btree ("workspace_id","list_id");--> statement-breakpoint
CREATE INDEX "field_values_number_idx" ON "field_values" USING btree ("workspace_id","field_id","value_number") WHERE "field_values"."value_number" is not null;--> statement-breakpoint
CREATE INDEX "field_values_date_idx" ON "field_values" USING btree ("workspace_id","field_id","value_date") WHERE "field_values"."value_date" is not null;--> statement-breakpoint
CREATE INDEX "field_values_option_idx" ON "field_values" USING btree ("workspace_id","field_id","option_id") WHERE "field_values"."option_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "links_manual_pair_unique_idx" ON "links" USING btree ("workspace_id","kind",least("from_item_id", "to_item_id"),greatest("from_item_id", "to_item_id")) WHERE "links"."category" = 'manual';--> statement-breakpoint
CREATE INDEX "links_from_idx" ON "links" USING btree ("workspace_id","from_item_id");--> statement-breakpoint
CREATE INDEX "links_to_idx" ON "links" USING btree ("workspace_id","to_item_id");--> statement-breakpoint
CREATE INDEX "notifications_recipient_idx" ON "notifications" USING btree ("workspace_id","recipient_actor_id","sent_at","id");--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("workspace_id","recipient_actor_id","item_id") WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "notifications_created_idx" ON "notifications" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "reminders_due_idx" ON "reminders" USING btree ("fire_at") WHERE "reminders"."state" = 'scheduled' and "reminders"."deleted_at" is null and "reminders"."fire_at" is not null;--> statement-breakpoint
CREATE INDEX "reminders_item_idx" ON "reminders" USING btree ("workspace_id","item_id");--> statement-breakpoint
CREATE INDEX "item_tags_tag_idx" ON "item_tags" USING btree ("workspace_id","tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tags_name_unique_idx" ON "tags" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "views_built_in_unique_idx" ON "views" USING btree ("workspace_id","list_id","kind") WHERE "views"."built_in";--> statement-breakpoint
CREATE INDEX "views_list_idx" ON "views" USING btree ("workspace_id","list_id");--> statement-breakpoint
CREATE INDEX "doc_operations_doc_idx" ON "doc_operations" USING btree ("workspace_id","doc_item_id","created_at");--> statement-breakpoint
CREATE INDEX "doc_operations_queue_idx" ON "doc_operations" USING btree ("workspace_id","doc_item_id","created_at") WHERE "doc_operations"."applied_at" is null and "doc_operations"."error_code" is null;--> statement-breakpoint
CREATE INDEX "docs_space_idx" ON "docs" USING btree ("workspace_id","space_id") WHERE "docs"."space_id" is not null;--> statement-breakpoint
CREATE INDEX "docs_folder_idx" ON "docs" USING btree ("workspace_id","folder_id") WHERE "docs"."folder_id" is not null;--> statement-breakpoint
CREATE INDEX "docs_list_idx" ON "docs" USING btree ("workspace_id","list_id") WHERE "docs"."list_id" is not null;--> statement-breakpoint
CREATE INDEX "docs_tsv_gin_idx" ON "docs" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "doc_versions_doc_seq_idx" ON "doc_versions" USING btree ("workspace_id","doc_item_id","seq" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "doc_versions_operation_unique" ON "doc_versions" USING btree ("workspace_id","operation_id") WHERE "doc_versions"."operation_id" is not null;--> statement-breakpoint
CREATE INDEX "doc_versions_editor_created_idx" ON "doc_versions" USING btree ("workspace_id","created_at") WHERE "doc_versions"."via" = 'editor';--> statement-breakpoint
CREATE INDEX "eval_runs_kind_idx" ON "eval_runs" USING btree ("workspace_id","kind","started_at");--> statement-breakpoint
CREATE INDEX "golden_review_queue_state_idx" ON "golden_review_queue" USING btree ("workspace_id","state","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "attachments_owner_file_unique_idx" ON "attachments" USING btree ("workspace_id","owner_item_id","file_item_id") WHERE "attachments"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "attachments_owner_idx" ON "attachments" USING btree ("workspace_id","owner_item_id","created_at");--> statement-breakpoint
CREATE INDEX "files_pending_idx" ON "files" USING btree ("created_at") WHERE "files"."state" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "task_pull_requests_pair_unique_idx" ON "task_pull_requests" USING btree ("workspace_id","item_id",lower("owner"),lower("repo"),"number");--> statement-breakpoint
CREATE INDEX "task_pull_requests_item_idx" ON "task_pull_requests" USING btree ("workspace_id","item_id");--> statement-breakpoint
CREATE INDEX "task_pull_requests_due_idx" ON "task_pull_requests" USING btree ("workspace_id","checked_at") WHERE "task_pull_requests"."state" is distinct from 'merged';--> statement-breakpoint
CREATE INDEX "folders_path_gin_idx" ON "folders" USING gin ("path_ids");--> statement-breakpoint
CREATE UNIQUE INDEX "statuses_one_default_per_group_idx" ON "statuses" USING btree ("list_id","group") WHERE "statuses"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "statuses_name_unique_idx" ON "statuses" USING btree ("list_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "actors_system_key_unique_idx" ON "actors" USING btree ("workspace_id","system_key") WHERE "actors"."system_key" is not null;--> statement-breakpoint
CREATE INDEX "auth_throttle_updated_idx" ON "auth_throttle" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "import_jobs_started_idx" ON "import_jobs" USING btree ("workspace_id","started_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "items_source_unique_idx" ON "items" USING btree ("workspace_id","source",coalesce("source_account", ''),"source_external_id") WHERE "items"."source_external_id" is not null;--> statement-breakpoint
CREATE INDEX "items_trash_idx" ON "items" USING btree ("workspace_id","deleted_at") WHERE "items"."deleted_at" is not null;--> statement-breakpoint
CREATE INDEX "tasks_list_status_idx" ON "tasks" USING btree ("workspace_id","list_id","status_id");--> statement-breakpoint
CREATE INDEX "tasks_parent_idx" ON "tasks" USING btree ("workspace_id","parent_task_id");--> statement-breakpoint
CREATE INDEX "tasks_due_date_idx" ON "tasks" USING btree ("workspace_id","due_date") WHERE "tasks"."due_date" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_recurrence_spawned_unique_idx" ON "tasks" USING btree ("workspace_id","recurrence_spawned_task_id") WHERE "tasks"."recurrence_spawned_task_id" is not null;--> statement-breakpoint
CREATE INDEX "tasks_tsv_gin_idx" ON "tasks" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "oauth_authorization_requests_expiry_idx" ON "oauth_authorization_requests" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "mutation_plans_state_idx" ON "mutation_plans" USING btree ("workspace_id","state","created_at");--> statement-breakpoint
CREATE INDEX "mutation_plans_session_idx" ON "mutation_plans" USING btree ("workspace_id","session_id");--> statement-breakpoint
CREATE FUNCTION "public"."activity_refuse_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND coalesce(current_setting('physalis.activity_scrub', true), '') = 'on'
     AND OLD.item_id IS NOT NULL
     AND NEW.item_id IS NULL
     AND (to_jsonb(NEW) - 'item_id' - 'before' - 'after') = (to_jsonb(OLD) - 'item_id' - 'before' - 'after')
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'activity is append-only: % refused', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "activity_append_only"
BEFORE UPDATE OR DELETE ON "public"."activity"
FOR EACH ROW EXECUTE FUNCTION "public"."activity_refuse_change"();--> statement-breakpoint
CREATE TRIGGER "activity_no_truncate"
BEFORE TRUNCATE ON "public"."activity"
FOR EACH STATEMENT EXECUTE FUNCTION "public"."activity_refuse_change"();--> statement-breakpoint
CREATE FUNCTION "public"."field_defs_refuse_type_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the type of a custom field does not change'
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "field_defs_type_immutable"
BEFORE UPDATE OF "type" ON "public"."field_defs"
FOR EACH ROW WHEN (OLD."type" IS DISTINCT FROM NEW."type")
EXECUTE FUNCTION "public"."field_defs_refuse_type_change"();--> statement-breakpoint
CREATE FUNCTION "public"."files_refuse_storage_key_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the storage_key of a file does not change'
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "files_storage_key_immutable"
BEFORE UPDATE OF "storage_key" ON "public"."files"
FOR EACH ROW WHEN (OLD."storage_key" IS DISTINCT FROM NEW."storage_key")
EXECUTE FUNCTION "public"."files_refuse_storage_key_change"();--> statement-breakpoint
CREATE FUNCTION "public"."embedding_spaces_refuse_identity_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the identity of an embedding space does not change'
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "embedding_spaces_identity_immutable"
BEFORE UPDATE OF "provider", "model", "dimension", "preparation_version", "metric" ON "public"."embedding_spaces"
FOR EACH ROW WHEN (
  (OLD."provider", OLD."model", OLD."dimension", OLD."preparation_version", OLD."metric")
  IS DISTINCT FROM
  (NEW."provider", NEW."model", NEW."dimension", NEW."preparation_version", NEW."metric")
)
EXECUTE FUNCTION "public"."embedding_spaces_refuse_identity_change"();--> statement-breakpoint
CREATE FUNCTION "public"."notify_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'notifications' THEN
    PERFORM pg_notify('physalis_changes', jsonb_build_object(
      'v', 1, 'ws', NEW.workspace_id, 'kind', 'notification', 'id', NEW.id, 'to', NEW.recipient_actor_id
    )::text);
  ELSE
    PERFORM pg_notify('physalis_changes', jsonb_build_object(
      'v', 1, 'ws', NEW.workspace_id, 'kind', TG_ARGV[0], 'id', NEW.id
    )::text);
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "activity_notify_insert"
AFTER INSERT ON "public"."activity"
FOR EACH ROW EXECUTE FUNCTION "public"."notify_change"('activity');--> statement-breakpoint
CREATE TRIGGER "notifications_notify_insert"
AFTER INSERT ON "public"."notifications"
FOR EACH ROW EXECUTE FUNCTION "public"."notify_change"('notification');--> statement-breakpoint
CREATE TRIGGER "mutation_plans_notify_insert"
AFTER INSERT ON "public"."mutation_plans"
FOR EACH ROW EXECUTE FUNCTION "public"."notify_change"('plan');--> statement-breakpoint
CREATE TRIGGER "mutation_plans_notify_state"
AFTER UPDATE ON "public"."mutation_plans"
FOR EACH ROW WHEN (OLD."state" IS DISTINCT FROM NEW."state")
EXECUTE FUNCTION "public"."notify_change"('plan');
