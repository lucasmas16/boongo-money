CREATE TABLE `account_transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`mes_ref` text NOT NULL,
	`data` text,
	`descricao` text NOT NULL,
	`valor` integer NOT NULL,
	`tipo` text,
	`fitid` text,
	`dedup_key` text NOT NULL,
	`saldo_apos` integer,
	`suspeito` integer DEFAULT false NOT NULL,
	`origem` text DEFAULT 'import' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_acct_tx_acct_mes` ON `account_transactions` (`account_id`,`mes_ref`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_acct_tx_dedup` ON `account_transactions` (`account_id`,`dedup_key`);--> statement-breakpoint
CREATE TABLE `account_statements` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`mes_ref` text NOT NULL,
	`dt_start` text,
	`dt_end` text,
	`completo` integer DEFAULT false NOT NULL,
	`saldo` integer,
	`saldo_data` text,
	`atualizado_em` text,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_acct_stmt` ON `account_statements` (`account_id`,`mes_ref`);--> statement-breakpoint
ALTER TABLE `accounts` ADD `saldo_data` text;
