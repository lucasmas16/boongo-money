CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`banco` text NOT NULL,
	`apelido` text,
	`saldo` integer DEFAULT 0 NOT NULL,
	`limite_cheque_especial` integer,
	`tipo` text
);
--> statement-breakpoint
CREATE TABLE `alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`tipo` text NOT NULL,
	`referencia` text,
	`mensagem` text NOT NULL,
	`due_at` text,
	`status` text DEFAULT 'pendente' NOT NULL,
	`payload` text
);
--> statement-breakpoint
CREATE TABLE `app_meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ts` text NOT NULL,
	`entidade` text NOT NULL,
	`entidade_id` text,
	`acao` text NOT NULL,
	`payload` text
);
--> statement-breakpoint
CREATE TABLE `card_expenses` (
	`id` text PRIMARY KEY NOT NULL,
	`card_id` text NOT NULL,
	`invoice_mes` text NOT NULL,
	`estabelecimento` text NOT NULL,
	`descricao` text,
	`data_compra` text,
	`valor_parcela` integer NOT NULL,
	`parcela_num` integer,
	`parcela_total` integer,
	`valor_total_compra` integer,
	`grupo_parcelamento_id` text,
	`recorrente` integer DEFAULT false NOT NULL,
	`categoria_id` text,
	`origem` text DEFAULT 'manual' NOT NULL,
	`status_conciliacao` text DEFAULT 'pendente' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`categoria_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_card_expenses_card_mes` ON `card_expenses` (`card_id`,`invoice_mes`);--> statement-breakpoint
CREATE INDEX `idx_card_expenses_grupo` ON `card_expenses` (`grupo_parcelamento_id`);--> statement-breakpoint
CREATE TABLE `cards` (
	`id` text PRIMARY KEY NOT NULL,
	`nome` text NOT NULL,
	`bandeira` text,
	`final` text,
	`limite_total` integer,
	`limite_disponivel` integer,
	`dia_vencimento` integer,
	`melhor_dia_compra` integer,
	`dia_fechamento` integer,
	`cor` text,
	`arquivado` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`nome` text NOT NULL,
	`icone` text,
	`orcamento_mensal` integer
);
--> statement-breakpoint
CREATE TABLE `expense_instances` (
	`id` text PRIMARY KEY NOT NULL,
	`provisioned_id` text,
	`mes_ref` text NOT NULL,
	`descricao` text NOT NULL,
	`valor_previsto` integer,
	`valor_confirmado` integer,
	`vencimento` text,
	`status` text DEFAULT 'previsto' NOT NULL,
	FOREIGN KEY (`provisioned_id`) REFERENCES `provisioned_expenses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_expense_instances_mes` ON `expense_instances` (`mes_ref`);--> statement-breakpoint
CREATE TABLE `goal_investments` (
	`goal_id` text NOT NULL,
	`investment_id` text NOT NULL,
	`percentual` integer DEFAULT 100 NOT NULL,
	PRIMARY KEY(`goal_id`, `investment_id`),
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`investment_id`) REFERENCES `investments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`descricao` text NOT NULL,
	`valor_alvo` integer NOT NULL,
	`data_alvo` text,
	`status` text DEFAULT 'ativa' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `import_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`file_hash` text NOT NULL,
	`banco` text,
	`card_id` text,
	`imported_at` text NOT NULL,
	`resultado` text,
	FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `import_batches_file_hash_unique` ON `import_batches` (`file_hash`);--> statement-breakpoint
CREATE TABLE `incomes` (
	`id` text PRIMARY KEY NOT NULL,
	`descricao` text NOT NULL,
	`mes_ref` text NOT NULL,
	`valor_previsto` integer,
	`valor_efetivo` integer,
	`confirmado_em` text,
	`recorrente` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_incomes_mes` ON `incomes` (`mes_ref`);--> statement-breakpoint
CREATE TABLE `investments` (
	`id` text PRIMARY KEY NOT NULL,
	`instituicao` text NOT NULL,
	`tipo` text NOT NULL,
	`indexador` text,
	`valor_aportado` integer DEFAULT 0 NOT NULL,
	`valor_atual` integer,
	`data_aporte` text,
	`data_prevista_resgate` text,
	`liquidez` text,
	`observacao` text
);
--> statement-breakpoint
CREATE TABLE `invoices` (
	`id` text PRIMARY KEY NOT NULL,
	`card_id` text NOT NULL,
	`mes_ref` text NOT NULL,
	`status` text DEFAULT 'aberta' NOT NULL,
	`total_fatura` integer,
	`vencimento` text,
	`pago_em` text,
	`valor_pago` integer,
	FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_invoices_card_mes` ON `invoices` (`card_id`,`mes_ref`);--> statement-breakpoint
CREATE TABLE `merchant_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`padrao` text NOT NULL,
	`categoria_id` text NOT NULL,
	FOREIGN KEY (`categoria_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `profile` (
	`id` text PRIMARY KEY NOT NULL,
	`nome` text NOT NULL,
	`moeda` text DEFAULT 'BRL' NOT NULL,
	`prefs` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `provisioned_expenses` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text,
	`descricao` text NOT NULL,
	`valor_previsto` integer NOT NULL,
	`dia_vencimento` integer,
	`recorrencia` text DEFAULT 'mensal' NOT NULL,
	`valor_variavel` integer DEFAULT false NOT NULL,
	`requer_confirmacao` integer DEFAULT false NOT NULL,
	`categoria_id` text,
	`ativo` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`categoria_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
