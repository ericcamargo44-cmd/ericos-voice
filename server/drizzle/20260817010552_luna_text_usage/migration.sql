CREATE TABLE `luna_text_runs` (
	`id` text PRIMARY KEY,
	`operation_id` text NOT NULL UNIQUE,
	`status` text NOT NULL,
	`model` text NOT NULL,
	`model_request_count` integer DEFAULT 0 NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`total_tokens` integer DEFAULT 0 NOT NULL,
	`error_code` text,
	`started_at` integer NOT NULL,
	`completed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "luna_text_runs_status_check" CHECK("status" in ('running', 'succeeded', 'failed')),
	CONSTRAINT "luna_text_runs_model_request_count_check" CHECK("model_request_count" >= 0),
	CONSTRAINT "luna_text_runs_input_tokens_check" CHECK("input_tokens" >= 0),
	CONSTRAINT "luna_text_runs_output_tokens_check" CHECK("output_tokens" >= 0),
	CONSTRAINT "luna_text_runs_total_tokens_check" CHECK("total_tokens" >= 0)
);
--> statement-breakpoint
CREATE INDEX `luna_text_runs_created_at_idx` ON `luna_text_runs` (`created_at`);--> statement-breakpoint
CREATE INDEX `luna_text_runs_status_idx` ON `luna_text_runs` (`status`);