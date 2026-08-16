CREATE TABLE `workout_template_exercises` (
	`id` text PRIMARY KEY,
	`template_id` text NOT NULL,
	`exercise_id` text NOT NULL,
	`exercise_order` integer NOT NULL,
	`planned_target_json` text NOT NULL,
	`notes` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_workout_template_exercises_template_id_workout_templates_id_fk` FOREIGN KEY (`template_id`) REFERENCES `workout_templates`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_workout_template_exercises_exercise_id_exercise_catalog_id_fk` FOREIGN KEY (`exercise_id`) REFERENCES `exercise_catalog`(`id`) ON DELETE RESTRICT,
	CONSTRAINT "workout_template_exercises_order_check" CHECK("exercise_order" between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE `workout_template_operations` (
	`operation_id` text PRIMARY KEY,
	`operation_type` text NOT NULL,
	`request_hash` text NOT NULL,
	`template_id` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_workout_template_operations_template_id_workout_templates_id_fk` FOREIGN KEY (`template_id`) REFERENCES `workout_templates`(`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE `workout_templates` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`workout_type` text,
	`status` text DEFAULT 'active' NOT NULL,
	`notes` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "workout_templates_status_check" CHECK("status" in ('active', 'archived'))
);
--> statement-breakpoint
ALTER TABLE `workout_sessions` ADD `source_template_id` text REFERENCES workout_templates(id) ON DELETE RESTRICT;--> statement-breakpoint
CREATE INDEX `workout_sessions_source_template_id_idx` ON `workout_sessions` (`source_template_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `workout_template_exercises_order_unique` ON `workout_template_exercises` (`template_id`,`exercise_order`);--> statement-breakpoint
CREATE UNIQUE INDEX `workout_template_exercises_identity_unique` ON `workout_template_exercises` (`template_id`,`exercise_id`);--> statement-breakpoint
CREATE INDEX `workout_template_exercises_exercise_id_idx` ON `workout_template_exercises` (`exercise_id`);--> statement-breakpoint
CREATE INDEX `workout_template_operations_template_id_idx` ON `workout_template_operations` (`template_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `workout_templates_normalized_name_unique` ON `workout_templates` (`normalized_name`);--> statement-breakpoint
CREATE INDEX `workout_templates_status_idx` ON `workout_templates` (`status`);