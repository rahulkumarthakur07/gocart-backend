-- What stores may do with their page, the log of it, and whose an uploaded picture is.
-- Only adds: nothing that exists is changed.

-- CreateTable
CREATE TABLE "SiteSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "customization" BOOLEAN NOT NULL DEFAULT true,
    "customCss" BOOLEAN NOT NULL DEFAULT true,
    "maxSections" INTEGER NOT NULL DEFAULT 20,
    "maxCssBytes" INTEGER NOT NULL DEFAULT 20000,
    "blockedSections" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiteSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoreSiteControl" (
    "storeId" TEXT NOT NULL,
    "customization" BOOLEAN NOT NULL DEFAULT true,
    "customCss" BOOLEAN NOT NULL DEFAULT true,
    "suspended" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreSiteControl_pkey" PRIMARY KEY ("storeId")
);

-- CreateTable
CREATE TABLE "StoreSiteEvent" (
    "id" SERIAL NOT NULL,
    "storeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreSiteEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Upload" (
    "url" TEXT NOT NULL,
    "userId" TEXT,
    "storeId" TEXT,
    "bytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Upload_pkey" PRIMARY KEY ("url")
);

-- CreateIndex
CREATE INDEX "StoreSiteEvent_storeId_kind_id_idx" ON "StoreSiteEvent"("storeId", "kind", "id");

-- CreateIndex
CREATE INDEX "StoreSiteEvent_kind_createdAt_idx" ON "StoreSiteEvent"("kind", "createdAt");

-- CreateIndex
CREATE INDEX "Upload_storeId_idx" ON "Upload"("storeId");

-- CreateIndex
CREATE INDEX "Upload_userId_idx" ON "Upload"("userId");

-- AddForeignKey
ALTER TABLE "StoreSiteControl" ADD CONSTRAINT "StoreSiteControl_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoreSiteEvent" ADD CONSTRAINT "StoreSiteEvent_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Upload" ADD CONSTRAINT "Upload_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Upload" ADD CONSTRAINT "Upload_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The Studio template, on every plan. Listed after the others.
INSERT INTO "Template" ("id", "slug", "name", "description", "draft", "published", "isPublished", "publishedAt", "createdAt", "updatedAt")
VALUES ('studio', 'studio', 'Studio', 'A plain page to make your own: every section, color, font and card can be changed.',
  '{"design":{},"sections":[{"id":"header","type":"header","props":{"tagline":"","size":"standard"}},{"id":"hero","type":"hero","props":{"image":"","heading":"","text":"","button":"Shop now","style":"cover"}},{"id":"categories","type":"categories","props":{"heading":"Shop by category"}},{"id":"featured","type":"featured","props":{"heading":"Picked for you","text":"","count":"4"}},{"id":"banner","type":"banner","props":{"image":"","label":"","heading":"","text":"","button":"See the offers","target":"offers","style":"card"}},{"id":"products","type":"products","props":{"heading":"All products","text":"","density":"standard"}},{"id":"testimonials","type":"testimonials","props":{"heading":"What customers say","text":"","count":"3"}},{"id":"contact","type":"contact","props":{"heading":"Contact","text":""}},{"id":"footer","type":"footer","props":{"text":""}}]}',
  '{"design":{},"sections":[{"id":"header","type":"header","props":{"tagline":"","size":"standard"}},{"id":"hero","type":"hero","props":{"image":"","heading":"","text":"","button":"Shop now","style":"cover"}},{"id":"categories","type":"categories","props":{"heading":"Shop by category"}},{"id":"featured","type":"featured","props":{"heading":"Picked for you","text":"","count":"4"}},{"id":"banner","type":"banner","props":{"image":"","label":"","heading":"","text":"","button":"See the offers","target":"offers","style":"card"}},{"id":"products","type":"products","props":{"heading":"All products","text":"","density":"standard"}},{"id":"testimonials","type":"testimonials","props":{"heading":"What customers say","text":"","count":"3"}},{"id":"contact","type":"contact","props":{"heading":"Contact","text":""}},{"id":"footer","type":"footer","props":{"text":""}}]}',
  true, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')
ON CONFLICT DO NOTHING;

INSERT INTO "PlanTemplate" ("planId", "templateId")
SELECT "Plan"."id", "Template"."id" FROM "Plan", "Template"
WHERE "Plan"."id" IN ('starter', 'growth', 'business') AND "Template"."id" = 'studio'
ON CONFLICT DO NOTHING;
