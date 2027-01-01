CREATE TABLE `provisioned_incomes` (
	`id` text PRIMARY KEY NOT NULL,
	`descricao` text NOT NULL,
	`valor_previsto` integer NOT NULL,
	`ativo` integer DEFAULT true NOT NULL,
	`mes_inicio` text,
	`mes_fim` text
);
--> statement-breakpoint
ALTER TABLE `incomes` ADD `provisioned_income_id` text;--> statement-breakpoint
CREATE INDEX `idx_incomes_provisioned` ON `incomes` (`provisioned_income_id`);
