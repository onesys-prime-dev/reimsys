-- The CSV / XLSX import of receipts is gone.
-- Its right ("Import CSV or XLSX") is removed from every role. Rights are data, so the seed only adds them and never takes one away.
DELETE FROM `rolepermission` WHERE `permissionId` IN (SELECT `id` FROM `permission` WHERE `code` = 'receipt.import');
DELETE FROM `permission` WHERE `code` = 'receipt.import';
-- Its preview table held only uploaded rows waiting to be confirmed.
DROP TABLE `importjob`;
