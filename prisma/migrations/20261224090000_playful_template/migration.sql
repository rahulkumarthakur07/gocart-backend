-- Newsletter sign-ups from store pages.
CREATE TABLE "StoreSubscriber" (
    "storeId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreSubscriber_pkey" PRIMARY KEY ("storeId", "email")
);

ALTER TABLE "StoreSubscriber" ADD CONSTRAINT "StoreSubscriber_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The Playful template, listed before the others.
INSERT INTO "Template" ("id", "slug", "name", "description", "draft", "published", "isPublished", "publishedAt", "createdAt", "updatedAt")
SELECT 'playful', 'playful', 'Playful', 'A colorful storefront with stickers, category circles, reviews and a newsletter. It fills itself from your store and asks for the rest.',
  '{"theme":"playful","sections":[{"id":"play-bar","type":"play-bar","props":{"text":"","text2":""}},{"id":"play-nav","type":"play-nav","props":{}},{"id":"play-hero","type":"play-hero","props":{"heading":"","text":"","image":"","image2":"","button":"Shop now","button2":"Browse categories","sticker":"","sticker2":"","proof":"","proofText":""}},{"id":"play-categories","type":"play-categories","props":{}},{"id":"play-products","type":"play-products","props":{"label":"Top picks","heading":"Our *favorites*"}},{"id":"play-promo","type":"play-promo","props":{"label":"Special offer","heading":"","text":"","button":"I want it","image":"","sticker":"","sticker2":""}},{"id":"play-collections","type":"play-collections","props":{"category1":"","heading1":"","text1":"","image1":"","category2":"","heading2":"","text2":"","image2":""}},{"id":"play-perks","type":"play-perks","props":{"badge1":"COD","title1":"Cash on delivery","text1":"Pay when your order arrives.","badge2":"","title2":"","text2":"","badge3":"","title3":"","text3":"","badge4":"","title4":"","text4":""}},{"id":"play-reviews","type":"play-reviews","props":{"label":"Reviews","heading":"What customers *say*"}},{"id":"play-footer","type":"play-footer","props":{"heading":"Stay in *touch*","text":"New products and offers, straight to your inbox.","button":"Sign up","image":"","instagram":"","tiktok":"","youtube":"","facebook":""}}]}'::jsonb,
  '{"theme":"playful","sections":[{"id":"play-bar","type":"play-bar","props":{"text":"","text2":""}},{"id":"play-nav","type":"play-nav","props":{}},{"id":"play-hero","type":"play-hero","props":{"heading":"","text":"","image":"","image2":"","button":"Shop now","button2":"Browse categories","sticker":"","sticker2":"","proof":"","proofText":""}},{"id":"play-categories","type":"play-categories","props":{}},{"id":"play-products","type":"play-products","props":{"label":"Top picks","heading":"Our *favorites*"}},{"id":"play-promo","type":"play-promo","props":{"label":"Special offer","heading":"","text":"","button":"I want it","image":"","sticker":"","sticker2":""}},{"id":"play-collections","type":"play-collections","props":{"category1":"","heading1":"","text1":"","image1":"","category2":"","heading2":"","text2":"","image2":""}},{"id":"play-perks","type":"play-perks","props":{"badge1":"COD","title1":"Cash on delivery","text1":"Pay when your order arrives.","badge2":"","title2":"","text2":"","badge3":"","title3":"","text3":"","badge4":"","title4":"","text4":""}},{"id":"play-reviews","type":"play-reviews","props":{"label":"Reviews","heading":"What customers *say*"}},{"id":"play-footer","type":"play-footer","props":{"heading":"Stay in *touch*","text":"New products and offers, straight to your inbox.","button":"Sign up","image":"","instagram":"","tiktok":"","youtube":"","facebook":""}}]}'::jsonb,
  true, now() AT TIME ZONE 'UTC',
  COALESCE((SELECT min("createdAt") FROM "Template"), now() AT TIME ZONE 'UTC') - interval '1 millisecond',
  now() AT TIME ZONE 'UTC'
ON CONFLICT DO NOTHING;

INSERT INTO "PlanTemplate" ("planId", "templateId")
SELECT "Plan"."id", "Template"."id" FROM "Plan", "Template"
WHERE "Plan"."id" IN ('growth', 'business') AND "Template"."id" = 'playful';
