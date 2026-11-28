ALTER TABLE `Payment` ADD COLUMN `originalFeeFils` INTEGER NULL, ADD COLUMN `exchangeRate` DECIMAL(18,8) NULL;
CREATE TABLE `PayPalEvent` (
  `id` VARCHAR(140) NOT NULL,
  `mode` VARCHAR(10) NOT NULL,
  `transactionId` VARCHAR(24) NOT NULL,
  `eventCode` VARCHAR(5) NOT NULL,
  `referenceId` VARCHAR(24) NULL,
  `currency` VARCHAR(3) NOT NULL,
  `date` DATETIME(3) NOT NULL,
  `sourceUpdatedAt` DATETIME(3) NOT NULL,
  `accounted` BOOLEAN NOT NULL DEFAULT false,
  `payload` JSON NOT NULL,
  INDEX `PayPalEvent_mode_referenceId_idx` (`mode`, `referenceId`),
  INDEX `PayPalEvent_mode_date_idx` (`mode`, `date`),
  INDEX `PayPalEvent_mode_accounted_date_idx` (`mode`, `accounted`, `date`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
