-- CreateTable
CREATE TABLE "Category" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Category_name_key" ON "Category"("name");

-- Reference data: the categories vendors could already pick, plus every value a product
-- already uses. The foreign key below needs the second part. No product is changed.
INSERT INTO "Category" ("id", "name")
SELECT 'cat_' || md5("name"), "name" FROM (
    VALUES ('Electronics'), ('Clothing'), ('Home & Kitchen'), ('Beauty & Health'), ('Toys & Games'),
           ('Sports & Outdoors'), ('Books & Media'), ('Food & Drink'), ('Hobbies & Crafts'), ('Others')
    UNION
    SELECT "category" FROM "Product"
) AS existing("name");

-- CreateIndex
CREATE INDEX "Product_category_idx" ON "Product"("category");

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_category_fkey" FOREIGN KEY ("category") REFERENCES "Category"("name") ON DELETE RESTRICT ON UPDATE CASCADE;
