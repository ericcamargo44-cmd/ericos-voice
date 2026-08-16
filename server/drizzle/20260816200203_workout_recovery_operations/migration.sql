CREATE TABLE `workout_recovery_operations` (
	`operation_id` text PRIMARY KEY,
	`workout_session_id` text NOT NULL,
	`request_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_workout_recovery_operations_workout_session_id_workout_sessions_id_fk` FOREIGN KEY (`workout_session_id`) REFERENCES `workout_sessions`(`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX `workout_recovery_operations_session_id_idx` ON `workout_recovery_operations` (`workout_session_id`);