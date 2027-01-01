ALTER TABLE `import_batches` ADD `account_id` text REFERENCES accounts(`id`);
