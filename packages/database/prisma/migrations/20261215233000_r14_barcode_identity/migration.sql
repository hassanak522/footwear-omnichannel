-- R14B3_BARCODE_IDENTITY
--
-- Preserve all existing product identifiers.
-- Reject ambiguous normalized barcode identities.
-- Never automatically rename or delete existing barcodes.

BEGIN;

LOCK TABLE "ProductVariant"
IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN

 IF EXISTS (
  SELECT 1
  FROM "ProductVariant"
  GROUP BY lower(
   regexp_replace(
    "barcode",
    '^[[:space:]]+|[[:space:]]+$',
    '',
    'g'
   )
  )
  HAVING COUNT(*) > 1
 ) THEN

  RAISE EXCEPTION
   'R14 barcode migration blocked: duplicate normalized barcode identities exist';

 END IF;

END
$$;

CREATE UNIQUE INDEX
 "ProductVariant_barcode_normalized_unique"
ON "ProductVariant" (
 lower(
  regexp_replace(
   "barcode",
   '^[[:space:]]+|[[:space:]]+$',
   '',
   'g'
  )
 )
);

COMMIT;