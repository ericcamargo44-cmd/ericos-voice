CREATE TABLE `exercise_aliases` (
	`id` text PRIMARY KEY,
	`exercise_id` text NOT NULL,
	`alias` text NOT NULL,
	`normalized_alias` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_exercise_aliases_exercise_id_exercise_catalog_id_fk` FOREIGN KEY (`exercise_id`) REFERENCES `exercise_catalog`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `exercise_catalog` (
	`id` text PRIMARY KEY,
	`canonical_name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`category` text,
	`muscle_groups_json` text DEFAULT '[]' NOT NULL,
	`equipment` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `workout_session_exercises` (
	`id` text PRIMARY KEY,
	`operation_id` text NOT NULL UNIQUE,
	`workout_session_id` text NOT NULL,
	`exercise_id` text NOT NULL,
	`display_name` text NOT NULL,
	`exercise_order` integer NOT NULL,
	`planned_target_json` text,
	`notes` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_workout_session_exercises_workout_session_id_workout_sessions_id_fk` FOREIGN KEY (`workout_session_id`) REFERENCES `workout_sessions`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_workout_session_exercises_exercise_id_exercise_catalog_id_fk` FOREIGN KEY (`exercise_id`) REFERENCES `exercise_catalog`(`id`) ON DELETE RESTRICT,
	CONSTRAINT "workout_session_exercises_order_check" CHECK("exercise_order" between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE `workout_sessions` (
	`id` text PRIMARY KEY,
	`operation_id` text NOT NULL UNIQUE,
	`legacy_workout_id` text UNIQUE,
	`performed_at` integer NOT NULL,
	`workout_type` text DEFAULT 'other' NOT NULL,
	`session_name` text,
	`status` text DEFAULT 'in_progress' NOT NULL,
	`duration_minutes` integer,
	`basketball_minutes` integer,
	`readiness` integer,
	`energy_before` integer,
	`energy_after` integer,
	`soreness_level` integer,
	`pain_level` integer,
	`sleep_quality` integer,
	`soreness_notes` text,
	`pain_notes` text,
	`recovery_notes` text,
	`notes` text,
	`source` text DEFAULT 'voice' NOT NULL,
	`completed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_workout_sessions_legacy_workout_id_workouts_id_fk` FOREIGN KEY (`legacy_workout_id`) REFERENCES `workouts`(`id`) ON DELETE SET NULL,
	CONSTRAINT "workout_sessions_status_check" CHECK("status" in ('planned', 'in_progress', 'completed', 'cancelled')),
	CONSTRAINT "workout_sessions_duration_check" CHECK("duration_minutes" is null or ("duration_minutes" between 1 and 600)),
	CONSTRAINT "workout_sessions_basketball_duration_check" CHECK("basketball_minutes" is null or ("basketball_minutes" between 1 and 600)),
	CONSTRAINT "workout_sessions_readiness_check" CHECK("readiness" is null or ("readiness" between 1 and 10)),
	CONSTRAINT "workout_sessions_energy_before_check" CHECK("energy_before" is null or ("energy_before" between 1 and 10)),
	CONSTRAINT "workout_sessions_energy_after_check" CHECK("energy_after" is null or ("energy_after" between 1 and 10)),
	CONSTRAINT "workout_sessions_soreness_check" CHECK("soreness_level" is null or ("soreness_level" between 0 and 10)),
	CONSTRAINT "workout_sessions_pain_check" CHECK("pain_level" is null or ("pain_level" between 0 and 10)),
	CONSTRAINT "workout_sessions_sleep_check" CHECK("sleep_quality" is null or ("sleep_quality" between 1 and 10))
);
--> statement-breakpoint
CREATE TABLE `workout_sets` (
	`id` text PRIMARY KEY,
	`operation_id` text NOT NULL UNIQUE,
	`workout_exercise_id` text NOT NULL,
	`set_order` integer NOT NULL,
	`set_type` text DEFAULT 'working' NOT NULL,
	`status` text DEFAULT 'completed' NOT NULL,
	`reps` integer,
	`weight` real,
	`weight_unit` text,
	`rpe` real,
	`rir` real,
	`duration_seconds` integer,
	`distance` real,
	`distance_unit` text,
	`performed_at` integer,
	`notes` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_workout_sets_workout_exercise_id_workout_session_exercises_id_fk` FOREIGN KEY (`workout_exercise_id`) REFERENCES `workout_session_exercises`(`id`) ON DELETE CASCADE,
	CONSTRAINT "workout_sets_order_check" CHECK("set_order" between 1 and 1000),
	CONSTRAINT "workout_sets_type_check" CHECK("set_type" in ('warmup', 'working', 'backoff', 'drop', 'failure', 'timed', 'other')),
	CONSTRAINT "workout_sets_status_check" CHECK("status" in ('completed', 'skipped')),
	CONSTRAINT "workout_sets_reps_check" CHECK("reps" is null or ("reps" between 1 and 1000)),
	CONSTRAINT "workout_sets_weight_check" CHECK("weight" is null or ("weight" between 0 and 5000)),
	CONSTRAINT "workout_sets_weight_unit_check" CHECK((("weight" is null and "weight_unit" is null) or ("weight" is not null and "weight_unit" in ('lb', 'kg')))),
	CONSTRAINT "workout_sets_rpe_check" CHECK("rpe" is null or ("rpe" between 1 and 10)),
	CONSTRAINT "workout_sets_rir_check" CHECK("rir" is null or ("rir" between 0 and 10)),
	CONSTRAINT "workout_sets_duration_check" CHECK("duration_seconds" is null or ("duration_seconds" between 1 and 86400)),
	CONSTRAINT "workout_sets_distance_check" CHECK("distance" is null or ("distance" > 0 and "distance" <= 1000000)),
	CONSTRAINT "workout_sets_distance_unit_check" CHECK((("distance" is null and "distance_unit" is null) or ("distance" is not null and "distance_unit" in ('m', 'km', 'ft', 'mi')))),
	CONSTRAINT "workout_sets_completed_metric_check" CHECK("status" != 'completed' or "reps" is not null or "duration_seconds" is not null or "distance" is not null)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `exercise_aliases_normalized_alias_unique` ON `exercise_aliases` (`normalized_alias`);--> statement-breakpoint
CREATE INDEX `exercise_aliases_exercise_id_idx` ON `exercise_aliases` (`exercise_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `exercise_catalog_normalized_name_unique` ON `exercise_catalog` (`normalized_name`);--> statement-breakpoint
CREATE UNIQUE INDEX `workout_session_exercises_order_unique` ON `workout_session_exercises` (`workout_session_id`,`exercise_order`);--> statement-breakpoint
CREATE INDEX `workout_session_exercises_exercise_id_idx` ON `workout_session_exercises` (`exercise_id`);--> statement-breakpoint
CREATE INDEX `workout_sessions_performed_at_idx` ON `workout_sessions` (`performed_at`);--> statement-breakpoint
CREATE INDEX `workout_sessions_status_idx` ON `workout_sessions` (`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `workout_sets_order_unique` ON `workout_sets` (`workout_exercise_id`,`set_order`);--> statement-breakpoint
CREATE INDEX `workout_sets_exercise_id_idx` ON `workout_sets` (`workout_exercise_id`);