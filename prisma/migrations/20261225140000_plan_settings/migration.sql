-- Admins edit plans, choose the integrations of each, and can turn an integration off.
ALTER TABLE "Plan" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "isFeatured" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "PlanIntegration" (
    "planId" TEXT NOT NULL,
    "key" TEXT NOT NULL,

    CONSTRAINT "PlanIntegration_pkey" PRIMARY KEY ("planId","key")
);

CREATE TABLE "IntegrationSwitch" (
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationSwitch_pkey" PRIMARY KEY ("key")
);

ALTER TABLE "PlanIntegration" ADD CONSTRAINT "PlanIntegration_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What the code decided until now.
UPDATE "Plan" SET "isFeatured" = true WHERE "id" = 'growth';
INSERT INTO "PlanIntegration" ("planId", "key")
SELECT "Plan"."id", "app"."key"
FROM (VALUES ('smtp', 'growth'), ('whatsapp', 'growth'), ('tawk', 'growth'), ('stripe', 'business')) AS "app" ("key", "from")
JOIN "Plan" AS "first" ON "first"."id" = "app"."from"
JOIN "Plan" ON "Plan"."sortOrder" >= "first"."sortOrder";
