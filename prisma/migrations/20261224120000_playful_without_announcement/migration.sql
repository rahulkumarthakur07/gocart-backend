-- The Playful template no longer starts with the announcement strip. Store pages are not
-- touched: stores that use the template are offered the new version.
UPDATE "Template" SET
  "draft" = jsonb_set("draft", '{sections}', (SELECT COALESCE(jsonb_agg(section ORDER BY position), '[]') FROM jsonb_array_elements("draft"->'sections') WITH ORDINALITY AS item(section, position) WHERE section->>'type' <> 'play-bar')),
  "published" = jsonb_set("published", '{sections}', (SELECT COALESCE(jsonb_agg(section ORDER BY position), '[]') FROM jsonb_array_elements("published"->'sections') WITH ORDINALITY AS item(section, position) WHERE section->>'type' <> 'play-bar')),
  "publishedAt" = now() AT TIME ZONE 'UTC',
  "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE "id" = 'playful' AND "published" IS NOT NULL;
