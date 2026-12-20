ALTER TABLE settings ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE settings ADD COLUMN locked_until INTEGER NOT NULL DEFAULT 0;
