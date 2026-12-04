-- AlterTable
ALTER TABLE `receipt` ADD COLUMN `dateRuleExempt` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `batch` ADD COLUMN `openOwnerId` INTEGER NULL,
    ADD COLUMN `openedOn` DATE NULL,
    ADD COLUMN `ownerId` INTEGER NULL;

-- CreateTable
CREATE TABLE `batchrequest` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `receiptId` INTEGER NOT NULL,
    `batchId` INTEGER NOT NULL,
    `requesterId` INTEGER NOT NULL,
    `reason` VARCHAR(300) NOT NULL,
    `receiptDate` DATE NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `status` VARCHAR(12) NOT NULL DEFAULT 'pending',
    `pendingReceiptId` INTEGER NULL,
    `decidedById` INTEGER NULL,
    `decidedAt` DATETIME(3) NULL,
    `decisionNote` VARCHAR(300) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `batchrequest_pendingReceiptId_key`(`pendingReceiptId`),
    INDEX `batchrequest_receiptId_idx`(`receiptId`),
    INDEX `batchrequest_status_idx`(`status`),
    INDEX `batchrequest_batchId_idx`(`batchId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `batch_openOwnerId_key` ON `batch`(`openOwnerId`);

-- AddForeignKey
ALTER TABLE `batch` ADD CONSTRAINT `batch_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `user`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `batchrequest` ADD CONSTRAINT `batchrequest_receiptId_fkey` FOREIGN KEY (`receiptId`) REFERENCES `receipt`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `batchrequest` ADD CONSTRAINT `batchrequest_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `batch`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `batchrequest` ADD CONSTRAINT `batchrequest_requesterId_fkey` FOREIGN KEY (`requesterId`) REFERENCES `user`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `batchrequest` ADD CONSTRAINT `batchrequest_decidedById_fkey` FOREIGN KEY (`decidedById`) REFERENCES `user`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Moving over from Accounting-made batches (docs/PLAN.md, "Med Ref's own batch").
-- Receipts already being worked on are older than any Med Ref's batch, so they are accepted once without a request.
UPDATE `receipt` SET `dateRuleExempt` = true WHERE `status` IN ('draft', 'submitted', 'returned', 'checked', 'reserved', 'approved');
-- Drafts no longer wait for an Accounting batch.
UPDATE `receipt` SET `wantBatchId` = NULL;
-- Old batches become history: closed (so their approved receipts can still be paid), and nothing runs by itself any more.
UPDATE `batch` SET `closedAt` = UTC_TIMESTAMP(3) WHERE `closedAt` IS NULL;
UPDATE `batchschedule` SET `isOn` = false;
-- The two old batch permissions are gone. The new one (batch.override) is added by the seed.
DELETE FROM `rolepermission` WHERE `permissionId` IN (SELECT `id` FROM `permission` WHERE `code` IN ('batch.manage', 'batch.schedule'));
DELETE FROM `permission` WHERE `code` IN ('batch.manage', 'batch.schedule');
