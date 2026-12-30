BEGIN;
SET LOCAL lock_timeout='10s';
CREATE TABLE "CatalogChoice" (
 "id" UUID PRIMARY KEY, "kind" TEXT NOT NULL, "name" TEXT NOT NULL,
 "scope" TEXT NOT NULL, "normalized" TEXT NOT NULL,
 "categoryId" UUID REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 CHECK ("kind" IN ('DEPARTMENT','SUBCATEGORY','SIZE','COLOR')),
 CHECK (length(trim("name")) BETWEEN 1 AND 64),
 CHECK (("kind"='SUBCATEGORY' AND "categoryId" IS NOT NULL AND "scope"="categoryId"::text)
 OR ("kind"<>'SUBCATEGORY' AND "categoryId" IS NULL AND "scope"='GLOBAL'))
);
CREATE UNIQUE INDEX "CatalogChoice_kind_scope_normalized_key" ON "CatalogChoice"("kind","scope","normalized");
CREATE TABLE "CatalogArticle" (
 "productId" UUID PRIMARY KEY REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "articleNumber" TEXT CHECK (length(trim("articleNumber")) BETWEEN 1 AND 64),
 "departmentId" UUID REFERENCES "CatalogChoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 "subcategoryId" UUID REFERENCES "CatalogChoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "CatalogArticle_articleNumber_idx" ON "CatalogArticle"("articleNumber");
COMMIT;
