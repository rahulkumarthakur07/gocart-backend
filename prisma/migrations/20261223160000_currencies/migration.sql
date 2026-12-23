-- CreateTable
CREATE TABLE "Currency" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "decimalPlaces" INTEGER NOT NULL DEFAULT 2,
    "locale" TEXT NOT NULL DEFAULT 'en-US',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Currency_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Currency_code_check" CHECK ("code" ~ '^[A-Z]{3}$'),
    CONSTRAINT "Currency_decimalPlaces_check" CHECK ("decimalPlaces" BETWEEN 0 AND 4),
    CONSTRAINT "Currency_default_is_active_check" CHECK ("isActive" OR NOT "isDefault")
);

-- CreateIndex
CREATE UNIQUE INDEX "Currency_code_key" ON "Currency"("code");

-- At most one default. Prisma cannot describe a partial index, so it is only here.
CREATE UNIQUE INDEX "Currency_one_default_key" ON "Currency"("isDefault") WHERE "isDefault";

-- Everything so far was sold in US dollars.
INSERT INTO "Currency" ("id", "code", "name", "symbol", "decimalPlaces", "locale", "isActive", "isDefault")
VALUES ('usd', 'USD', 'US Dollar', '$', 2, 'en-US', true, true);

ALTER TABLE "Currency" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable: existing stores get the default currency.
ALTER TABLE "Store" ADD COLUMN "currencyId" TEXT NOT NULL DEFAULT 'usd';
ALTER TABLE "Store" ALTER COLUMN "currencyId" DROP DEFAULT;

-- AddForeignKey
ALTER TABLE "Store" ADD CONSTRAINT "Store_currencyId_fkey" FOREIGN KEY ("currencyId") REFERENCES "Currency"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable: existing orders were placed in US dollars. New orders must say their currency.
ALTER TABLE "Order" ADD COLUMN "currencyCode" TEXT NOT NULL DEFAULT 'USD',
ADD COLUMN "currencySymbol" TEXT NOT NULL DEFAULT '$',
ADD COLUMN "currencyDecimalPlaces" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN "currencyLocale" TEXT NOT NULL DEFAULT 'en-US';
ALTER TABLE "Order" ALTER COLUMN "currencyCode" DROP DEFAULT,
ALTER COLUMN "currencySymbol" DROP DEFAULT,
ALTER COLUMN "currencyDecimalPlaces" DROP DEFAULT,
ALTER COLUMN "currencyLocale" DROP DEFAULT;
