-- Classic, Showcase and Catalog are no longer offered. Published store pages are full copies,
-- so they stay online.
DELETE FROM "Template"
WHERE "id" IN ('classic', 'showcase', 'catalog')
  AND NOT EXISTS (SELECT 1 FROM "StoreSiteDraft" WHERE "StoreSiteDraft"."templateId" = "Template"."id");

-- One that a store has worked on is only withdrawn, so that the store keeps its draft.
DELETE FROM "PlanTemplate" WHERE "templateId" IN ('classic', 'showcase', 'catalog');
UPDATE "Template" SET "isPublished" = false, "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "id" IN ('classic', 'showcase', 'catalog');
