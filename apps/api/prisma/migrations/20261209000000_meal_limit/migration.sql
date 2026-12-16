-- The meal rule: one meal receipt a day, sent the day of the meal, unless an admin accepts it.
ALTER TABLE `receipt` ADD COLUMN `firstSentOn` DATE NULL,
    ADD COLUMN `mealSlotDate` DATE NULL,
    ADD COLUMN `mealException` VARCHAR(10) NULL,
    ADD COLUMN `mealNote` VARCHAR(300) NULL,
    ADD COLUMN `mealExempt` BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE `batchrequest` ADD COLUMN `kinds` VARCHAR(40) NOT NULL DEFAULT 'date';

-- Receipts saved before the rule are not judged by it, while their date and meal classification stay as they are.
UPDATE `receipt` SET `mealExempt` = true;
-- What was already sent keeps its day (Philippine time) and its place for that date.
UPDATE `receipt` SET `firstSentOn` = DATE(`submittedAt` + INTERVAL 8 HOUR) WHERE `submittedAt` IS NOT NULL;
UPDATE `receipt` SET `mealSlotDate` = `receiptDate` WHERE `status` NOT IN ('draft', 'disapproved');
