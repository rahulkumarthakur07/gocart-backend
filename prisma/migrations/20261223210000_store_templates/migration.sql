-- AlterTable
ALTER TABLE "Store" ADD COLUMN     "templateId" TEXT;

-- CreateTable
CREATE TABLE "Template" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "thumbnail" TEXT NOT NULL DEFAULT '',
    "draft" JSONB NOT NULL,
    "published" JSONB,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanTemplate" (
    "planId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,

    CONSTRAINT "PlanTemplate_pkey" PRIMARY KEY ("planId","templateId")
);

-- CreateTable
CREATE TABLE "StoreSiteDraft" (
    "storeId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "page" JSONB NOT NULL,
    "pageFrom" TIMESTAMP(3) NOT NULL,
    "content" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreSiteDraft_pkey" PRIMARY KEY ("storeId","templateId")
);

-- CreateTable
CREATE TABLE "StoreSiteVersion" (
    "id" SERIAL NOT NULL,
    "storeId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "templateId" TEXT,
    "templateName" TEXT NOT NULL,
    "page" JSONB NOT NULL,
    "content" JSONB NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "publishedBy" TEXT NOT NULL,
    "revertedFrom" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreSiteVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Template_slug_key" ON "Template"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "StoreSiteVersion_storeId_number_key" ON "StoreSiteVersion"("storeId", "number");

-- AddForeignKey
ALTER TABLE "Store" ADD CONSTRAINT "Store_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "Template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanTemplate" ADD CONSTRAINT "PlanTemplate_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanTemplate" ADD CONSTRAINT "PlanTemplate_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "Template"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSiteDraft" ADD CONSTRAINT "StoreSiteDraft_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSiteDraft" ADD CONSTRAINT "StoreSiteDraft_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "Template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSiteVersion" ADD CONSTRAINT "StoreSiteVersion_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSiteVersion" ADD CONSTRAINT "StoreSiteVersion_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "Template"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The three templates every installation starts with, from src/lib/template-catalog.js. They are
-- listed by age.
INSERT INTO "Template" ("id", "slug", "name", "description", "draft", "published", "isPublished", "publishedAt", "createdAt", "updatedAt") VALUES
('classic', 'classic', 'Classic', 'Your logo and story first, then your offers and products.',
 '{"sections":[{"id":"header","type":"header","props":{"tagline":"","size":"standard"}},{"id":"about","type":"about","props":{"image":"","heading":"About us","text":""}},{"id":"offers","type":"offers","props":{"heading":"Offers"}},{"id":"products","type":"products","props":{"heading":"Shop products","text":"","density":"standard"}},{"id":"contact","type":"contact","props":{"heading":"Contact","text":""}},{"id":"footer","type":"footer","props":{"text":""}}]}',
 '{"sections":[{"id":"header","type":"header","props":{"tagline":"","size":"standard"}},{"id":"about","type":"about","props":{"image":"","heading":"About us","text":""}},{"id":"offers","type":"offers","props":{"heading":"Offers"}},{"id":"products","type":"products","props":{"heading":"Shop products","text":"","density":"standard"}},{"id":"contact","type":"contact","props":{"heading":"Contact","text":""}},{"id":"footer","type":"footer","props":{"text":""}}]}',
 true, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'),
('showcase', 'showcase', 'Showcase', 'A large picture and headline, with your best products up front.',
 '{"sections":[{"id":"header","type":"header","props":{"tagline":"","size":"standard"}},{"id":"hero","type":"hero","props":{"image":"","heading":"","text":"Welcome to our store. Have a look around.","button":"Shop now","style":"cover"}},{"id":"featured","type":"featured","props":{"heading":"Featured products","text":"","count":"4"}},{"id":"offers","type":"offers","props":{"heading":"Offers"}},{"id":"about","type":"about","props":{"image":"","heading":"Our story","text":""}},{"id":"products","type":"products","props":{"heading":"All products","text":"","density":"standard"}},{"id":"contact","type":"contact","props":{"heading":"Contact","text":""}},{"id":"footer","type":"footer","props":{"text":""}}]}',
 '{"sections":[{"id":"header","type":"header","props":{"tagline":"","size":"standard"}},{"id":"hero","type":"hero","props":{"image":"","heading":"","text":"Welcome to our store. Have a look around.","button":"Shop now","style":"cover"}},{"id":"featured","type":"featured","props":{"heading":"Featured products","text":"","count":"4"}},{"id":"offers","type":"offers","props":{"heading":"Offers"}},{"id":"about","type":"about","props":{"image":"","heading":"Our story","text":""}},{"id":"products","type":"products","props":{"heading":"All products","text":"","density":"standard"}},{"id":"contact","type":"contact","props":{"heading":"Contact","text":""}},{"id":"footer","type":"footer","props":{"text":""}}]}',
 true, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC' + interval '1 milliseconds', now() AT TIME ZONE 'UTC'),
('catalog', 'catalog', 'Catalog', 'A compact page for many products, with categories to filter by.',
 '{"sections":[{"id":"header","type":"header","props":{"tagline":"","size":"compact"}},{"id":"offers","type":"offers","props":{"heading":""}},{"id":"categories","type":"categories","props":{"heading":"Categories"}},{"id":"products","type":"products","props":{"heading":"Catalog","text":"","density":"dense"}},{"id":"contact","type":"contact","props":{"heading":"Contact","text":""}},{"id":"footer","type":"footer","props":{"text":""}}]}',
 '{"sections":[{"id":"header","type":"header","props":{"tagline":"","size":"compact"}},{"id":"offers","type":"offers","props":{"heading":""}},{"id":"categories","type":"categories","props":{"heading":"Categories"}},{"id":"products","type":"products","props":{"heading":"Catalog","text":"","density":"dense"}},{"id":"contact","type":"contact","props":{"heading":"Contact","text":""}},{"id":"footer","type":"footer","props":{"text":""}}]}',
 true, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC' + interval '2 milliseconds', now() AT TIME ZONE 'UTC');

INSERT INTO "PlanTemplate" ("planId", "templateId")
SELECT "Plan"."id", "Template"."id" FROM "Plan", "Template"
WHERE ("Plan"."id", "Template"."id") IN (('starter', 'classic'), ('growth', 'classic'), ('business', 'classic'), ('growth', 'showcase'), ('business', 'showcase'), ('business', 'catalog'));
