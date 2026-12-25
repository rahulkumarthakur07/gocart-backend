-- New steps of an order. None of them is used in this migration.
ALTER TYPE "OrderStatus" ADD VALUE 'CONFIRMED' AFTER 'ORDER_PLACED';
ALTER TYPE "OrderStatus" ADD VALUE 'READY_FOR_DISPATCH' AFTER 'PROCESSING';
ALTER TYPE "OrderStatus" ADD VALUE 'OUT_FOR_DELIVERY' AFTER 'SHIPPED';

-- Shoppers without an account.
ALTER TABLE "User" ADD COLUMN "isGuest" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CheckoutVerification" ALTER COLUMN "userId" DROP NOT NULL;
CREATE INDEX "CheckoutVerification_email_idx" ON "CheckoutVerification"("email");

ALTER TABLE "Store" ADD COLUMN "deliveryEstimate" TEXT NOT NULL DEFAULT '';

-- The master order.
CREATE TABLE "Purchase" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL DEFAULT ('YW-'::text || upper(substr(md5(((random())::text || (clock_timestamp())::text)), 1, 10))),
    "checkoutId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "street" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "zip" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "subtotal" DOUBLE PRECISION,
    "discount" DOUBLE PRECISION,
    "deliveryFee" DOUBLE PRECISION,
    "total" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Purchase_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Purchase_number_key" ON "Purchase"("number");
CREATE UNIQUE INDEX "Purchase_checkoutId_key" ON "Purchase"("checkoutId");
CREATE INDEX "Purchase_userId_idx" ON "Purchase"("userId");
CREATE INDEX "Purchase_email_createdAt_idx" ON "Purchase"("email", "createdAt");
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The order of one store. Orders there are already get a number, but no master order.
ALTER TABLE "Order"
    ADD COLUMN "number" TEXT NOT NULL DEFAULT ('SO-'::text || upper(substr(md5(((random())::text || (clock_timestamp())::text)), 1, 10))),
    ADD COLUMN "purchaseId" TEXT,
    ADD COLUMN "deliveryEstimate" TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX "Order_number_key" ON "Order"("number");
CREATE INDEX "Order_purchaseId_idx" ON "Order"("purchaseId");
ALTER TABLE "Order" ADD CONSTRAINT "Order_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "OrderEvent" (
    "id" SERIAL NOT NULL,
    "orderId" TEXT NOT NULL,
    "status" "OrderStatus" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OrderEvent_orderId_idx" ON "OrderEvent"("orderId");
ALTER TABLE "OrderEvent" ADD CONSTRAINT "OrderEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What is known about the orders there are.
INSERT INTO "OrderEvent" ("orderId", "status", "createdAt") SELECT "id", 'ORDER_PLACED', "createdAt" FROM "Order";
INSERT INTO "OrderEvent" ("orderId", "status", "createdAt") SELECT "id", "status", COALESCE("deliveredAt", "updatedAt") FROM "Order" WHERE "status" <> 'ORDER_PLACED';
