-- AlterTable: "Where to charge" becomes Location, then Hospital or company, then Doctor.
ALTER TABLE `chargelocation` ADD COLUMN `location` VARCHAR(60) NOT NULL DEFAULT '',
    ADD COLUMN `hospital` VARCHAR(120) NOT NULL DEFAULT '',
    ADD COLUMN `doctor` VARCHAR(80) NOT NULL DEFAULT '',
    MODIFY `name` VARCHAR(270) NOT NULL;

-- Places already listed become hospitals or companies with no location yet. Their names, and the receipts charged to them, stay as they are.
UPDATE `chargelocation` SET `hospital` = `name`;
