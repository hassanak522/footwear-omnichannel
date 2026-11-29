-- D31-D34 transaction-time catalog cost evidence.
-- Existing sales retain NULL cost evidence.

ALTER TABLE "PosSaleLine"
ADD COLUMN "unitCostAtSale" DECIMAL(12,2);

-- Preserve the recorded cost after line creation.

CREATE FUNCTION r103d31_protect_sale_line_cost()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."unitCostAtSale"
       IS DISTINCT FROM OLD."unitCostAtSale" THEN
        RAISE EXCEPTION
          'Recorded sale line cost cannot be modified';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER r103d31_sale_line_cost_immutable
BEFORE UPDATE OF "unitCostAtSale"
ON "PosSaleLine"
FOR EACH ROW
EXECUTE FUNCTION r103d31_protect_sale_line_cost();