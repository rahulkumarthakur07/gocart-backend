-- The address a shopper confirmed at checkout. Orders from before have none.
ALTER TABLE "Order" ADD COLUMN "contactEmail" TEXT;

-- Set while an admin keeps the account out.
ALTER TABLE "User" ADD COLUMN "suspendedAt" TIMESTAMP(3);

CREATE TABLE "CheckoutVerification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CheckoutVerification_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CheckoutVerification_userId_idx" ON "CheckoutVerification"("userId");
ALTER TABLE "CheckoutVerification" ADD CONSTRAINT "CheckoutVerification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "AdminEvent" (
    "id" SERIAL NOT NULL,
    "actorId" TEXT,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AdminEvent_createdAt_idx" ON "AdminEvent"("createdAt");
ALTER TABLE "AdminEvent" ADD CONSTRAINT "AdminEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
