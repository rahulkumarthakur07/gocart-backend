-- Existing products, carts and orders keep working: a product without colors and sizes has
-- no variants, and its stock stays in "Product"."quantity".

-- AlterTable
ALTER TABLE "Category" ADD COLUMN "sizes" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Product" ADD COLUMN "sizes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "details" JSONB NOT NULL DEFAULT '{}';

-- Reference data: sizes for clothing and shoes. There was no category for shoes.
INSERT INTO "Category" ("id", "name")
SELECT 'cat_' || md5('Shoes'), 'Shoes'
WHERE NOT EXISTS (SELECT 1 FROM "Category" WHERE lower("name") IN ('shoes', 'footwear'));
UPDATE "Category" SET "sizes" = ARRAY['XS', 'S', 'M', 'L', 'XL', 'XXL'] WHERE lower("name") = 'clothing';
UPDATE "Category" SET "sizes" = ARRAY['36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46']
WHERE lower("name") IN ('shoes', 'footwear');

-- CreateTable
CREATE TABLE "ProductColor" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "hex" TEXT NOT NULL,
    "images" TEXT[],
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductColor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "colorId" TEXT,
    "size" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ProductVariant_quantity_check" CHECK ("quantity" >= 0),
    CONSTRAINT "ProductVariant_option_check" CHECK ("colorId" IS NOT NULL OR "size" IS NOT NULL)
);

-- CreateIndex
CREATE INDEX "ProductColor_productId_idx" ON "ProductColor"("productId");
CREATE INDEX "ProductVariant_productId_idx" ON "ProductVariant"("productId");
-- One variant per combination. A plain unique index would allow repeats where one is null.
CREATE UNIQUE INDEX "ProductVariant_one_per_option_key"
ON "ProductVariant"("productId", COALESCE("colorId", ''), COALESCE("size", ''));

-- AddForeignKey
ALTER TABLE "ProductColor" ADD CONSTRAINT "ProductColor_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_colorId_fkey" FOREIGN KEY ("colorId") REFERENCES "ProductColor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An order can now hold one product more than once, in different colors or sizes. The new id
-- numbers the existing rows by itself.
ALTER TABLE "OrderItem" DROP CONSTRAINT "OrderItem_pkey",
ADD COLUMN "id" SERIAL NOT NULL,
ADD COLUMN "variantId" TEXT,
ADD COLUMN "color" TEXT,
ADD COLUMN "size" TEXT,
ADD COLUMN "image" TEXT,
ADD CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id");
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");
CREATE INDEX "OrderItem_productId_idx" ON "OrderItem"("productId");
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN "variant" TEXT;

-- Staff access can be picked without a role preset.
ALTER TABLE "StaffMember" ALTER COLUMN "role" DROP NOT NULL;
