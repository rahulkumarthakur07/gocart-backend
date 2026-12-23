-- A new store is open for a few days before an admin has to approve it. Stores that are
-- already waiting have no trial.
ALTER TABLE "Store" ADD COLUMN "trialEndsAt" TIMESTAMP(3);
