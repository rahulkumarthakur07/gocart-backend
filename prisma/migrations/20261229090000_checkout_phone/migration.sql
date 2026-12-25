-- The checkout confirms a phone number by SMS now, and no email address. What is in this table
-- lives for half an hour at most: a shopper who is in the middle of it asks for a new code.
DELETE FROM "CheckoutVerification";
ALTER TABLE "CheckoutVerification"
    DROP COLUMN "email",
    ADD COLUMN "phone" TEXT NOT NULL,
    ADD COLUMN "sentAt" TIMESTAMP(3);
CREATE INDEX "CheckoutVerification_phone_idx" ON "CheckoutVerification"("phone");

-- An address that somebody typed without signing in is not in the address book of an account.
ALTER TABLE "Address" ADD COLUMN "saved" BOOLEAN NOT NULL DEFAULT true;

-- A coupon for new customers looks for earlier orders with the same number.
CREATE INDEX "Purchase_phone_idx" ON "Purchase"("phone");
