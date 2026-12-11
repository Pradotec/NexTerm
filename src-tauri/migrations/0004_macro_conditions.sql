-- Conditional macro steps: run a command only if the previous command step
-- succeeded (exit code 0) or failed.
ALTER TABLE macro_steps ADD COLUMN condition TEXT NOT NULL DEFAULT 'always'
    CHECK (condition IN ('always','if_succeeded','if_failed'));
