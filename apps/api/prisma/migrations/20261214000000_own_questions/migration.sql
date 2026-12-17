-- The answers to the questions an administrator adds to the receipt form (Access → Form), as text: {"q1":"ABC 123"}.
ALTER TABLE `receipt` ADD COLUMN `extraAnswers` LONGTEXT NULL;
