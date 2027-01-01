ALTER TABLE `provisioned_incomes` ADD `valor_variavel` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `incomes` ADD `valor_variavel` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `cards` ADD `emissor` text;--> statement-breakpoint
ALTER TABLE `cards` ADD `dados_fatura_mes` text;
