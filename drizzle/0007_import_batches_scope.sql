DROP INDEX IF EXISTS `import_batches_file_hash_unique`;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_import_batches_card_hash`
  ON `import_batches` (`file_hash`, `card_id`)
  WHERE `card_id` IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_import_batches_account_hash`
  ON `import_batches` (`file_hash`, `account_id`)
  WHERE `account_id` IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_import_batches_unscoped_hash`
  ON `import_batches` (`file_hash`)
  WHERE `card_id` IS NULL AND `account_id` IS NULL;
