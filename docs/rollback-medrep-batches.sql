-- Undoes the 20261204000000_medrep_batches migration (each Med Ref's own batch). Run ONLY if going back to the version before it,
-- then run the seed of that version again: it puts back the batch.manage and batch.schedule permissions with their usual roles.
-- Receipts, batches and payments stay. Lost: whose batch each one was, the day it was opened, and the requests for older receipts.
-- Not undone: batches that were open before the update stay closed, and cutoff schedules stay switched off (switch them on again by hand).
ALTER TABLE `batch` DROP FOREIGN KEY `batch_ownerId_fkey`;
DROP INDEX `batch_openOwnerId_key` ON `batch`;
ALTER TABLE `batch` DROP COLUMN `openOwnerId`, DROP COLUMN `openedOn`, DROP COLUMN `ownerId`;
ALTER TABLE `receipt` DROP COLUMN `dateRuleExempt`;
DROP TABLE `batchrequest`;
DELETE FROM `rolepermission` WHERE `permissionId` IN (SELECT `id` FROM `permission` WHERE `code` = 'batch.override');
DELETE FROM `permission` WHERE `code` = 'batch.override';
DELETE FROM `_prisma_migrations` WHERE migration_name = '20261204000000_medrep_batches';
