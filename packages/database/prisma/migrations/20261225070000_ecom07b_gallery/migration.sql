ALTER TABLE "EcomListing"
  ADD COLUMN "media" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT "EcomListing_media_check"
    CHECK (jsonb_typeof("media") = 'array' AND jsonb_array_length("media") <= 8);
