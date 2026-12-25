CREATE TABLE "EcomContent" (
  "businessId" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "draft" JSONB NOT NULL,
  "released" JSONB NOT NULL,
  "releasedVersion" INTEGER NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EcomContent_pkey" PRIMARY KEY ("businessId"),
  CONSTRAINT "EcomContent_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "EcomBusiness"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "EcomContent_versions" CHECK ("version" > 0 AND "releasedVersion" BETWEEN 0 AND "version"),
  CONSTRAINT "EcomContent_draft" CHECK (jsonb_typeof("draft") = 'array' AND jsonb_array_length("draft") <= 60),
  CONSTRAINT "EcomContent_released" CHECK (jsonb_typeof("released") = 'array' AND jsonb_array_length("released") <= 60)
);
