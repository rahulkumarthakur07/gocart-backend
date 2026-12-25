-- The profile of a shopper: one for all stores.
ALTER TABLE "User"
    ADD COLUMN "phone" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "whatsapp" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "addressId" TEXT,
    -- Not known for the accounts there are already, so the default comes after.
    ADD COLUMN "createdAt" TIMESTAMP(3);
ALTER TABLE "User" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;
CREATE UNIQUE INDEX "User_addressId_key" ON "User"("addressId");
ALTER TABLE "User" ADD CONSTRAINT "User_addressId_fkey" FOREIGN KEY ("addressId") REFERENCES "Address"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Somebody who has filled in the form, and has not entered the code yet.
CREATE TABLE "PendingRegistration" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "whatsapp" BOOLEAN NOT NULL,
    "address" JSONB NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PendingRegistration_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PendingRegistration_email_idx" ON "PendingRegistration"("email");
CREATE INDEX "PendingRegistration_createdAt_idx" ON "PendingRegistration"("createdAt");
