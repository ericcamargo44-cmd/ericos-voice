CREATE TABLE IF NOT EXISTS `analysis_runs` (
	`id` text PRIMARY KEY,
	`operation_id` text NOT NULL UNIQUE,
	`request` text NOT NULL,
	`analysis_type` text NOT NULL,
	`domains_json` text NOT NULL,
	`web_mode` text NOT NULL,
	`status` text NOT NULL,
	`title` text,
	`model` text,
	`reasoning_effort` text,
	`spoken_summary` text,
	`answer_markdown` text,
	`key_findings_json` text,
	`recommendations_json` text,
	`assumptions_json` text,
	`confidence` text,
	`used_web` integer DEFAULT false NOT NULL,
	`context_manifest_json` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`total_tokens` integer,
	`reasoning_tokens` integer,
	`error_code` text,
	`error_message` text,
	`started_at` integer NOT NULL,
	`completed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `analysis_sources` (
	`id` text PRIMARY KEY,
	`analysis_run_id` text NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`domain` text,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_analysis_sources_analysis_run_id_analysis_runs_id_fk` FOREIGN KEY (`analysis_run_id`) REFERENCES `analysis_runs`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `projects` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`objective` text NOT NULL,
	`status` text DEFAULT 'captured' NOT NULL,
	`current_milestone` text,
	`next_action` text,
	`raw_transcript` text,
	`operation_id` text UNIQUE,
	`source` text DEFAULT 'voice' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `tool_runs` (
	`id` text PRIMARY KEY,
	`tool_name` text NOT NULL,
	`access` text NOT NULL,
	`approval_required` integer NOT NULL,
	`source` text DEFAULT 'voice' NOT NULL,
	`status` text NOT NULL,
	`input_json` text NOT NULL,
	`output_json` text,
	`error_message` text,
	`duration_ms` integer NOT NULL,
	`started_at` integer NOT NULL,
	`completed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `workouts` (
	`id` text PRIMARY KEY,
	`performed_at` integer,
	`workout_type` text DEFAULT 'other' NOT NULL,
	`duration_minutes` integer,
	`basketball_minutes` integer,
	`exercises` text,
	`energy_before` integer,
	`energy_after` integer,
	`soreness_notes` text,
	`pain_notes` text,
	`summary` text NOT NULL,
	`raw_transcript` text,
	`source` text DEFAULT 'voice' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `analysis_runs_created_at_idx` ON `analysis_runs` (`created_at`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `analysis_runs_status_idx` ON `analysis_runs` (`status`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `analysis_sources_run_id_idx` ON `analysis_sources` (`analysis_run_id`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `analysis_sources_run_url_unique` ON `analysis_sources` (`analysis_run_id`,`url`);
