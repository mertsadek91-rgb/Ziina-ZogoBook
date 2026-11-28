-- Existing expenses remain shared company expenses until explicitly reclassified.
ALTER TABLE `LedgerEntry` ADD COLUMN `beneficiaryAccountId` VARCHAR(191) NULL;
CREATE INDEX `LedgerEntry_beneficiaryAccountId_idx` ON `LedgerEntry`(`beneficiaryAccountId`);
ALTER TABLE `LedgerEntry` ADD CONSTRAINT `LedgerEntry_beneficiaryAccountId_fkey`
    FOREIGN KEY (`beneficiaryAccountId`) REFERENCES `LedgerAccount`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
