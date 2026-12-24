-- 批 4（R2）：来源关系表 DocumentSource。
--
-- 目标形态：sourceDocIds（JSON 列）保留为派生缓存，DocumentSource 是可查询的关系层。
-- 写入点双写（lib/documents/sources.ts 是唯一同步入口）；读路径先查本表，
-- 该文档没有任何行时回落到 JSON（兼容回填未覆盖的历史数据）。
--
-- sourceDocId 刻意不设外键：被引用来源删除后关系保留，由体检指出（dangling_source）。
-- docId 是外键：文档删除时级联清理，不留孤儿行。

CREATE TABLE IF NOT EXISTS "DocumentSource" (
    "id" TEXT NOT NULL,
    "docId" TEXT NOT NULL,
    "sourceDocId" TEXT NOT NULL,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "addedBy" TEXT NOT NULL DEFAULT 'compile',
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentSource_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DocumentSource_docId_sourceDocId_key"
    ON "DocumentSource" ("docId", "sourceDocId");

CREATE INDEX IF NOT EXISTS "DocumentSource_sourceDocId_idx"
    ON "DocumentSource" ("sourceDocId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'DocumentSource_docId_fkey'
    ) THEN
        ALTER TABLE "DocumentSource"
            ADD CONSTRAINT "DocumentSource_docId_fkey"
            FOREIGN KEY ("docId") REFERENCES "Document"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- 回填：从 Document.sourceDocIds（TEXT 存 JSON 数组）展开成关系行。
-- JSON 非法（历史脏数据）按空数组处理，不让回填整体失败。
-- auto 取自 autoSourceDocIds 是否包含该来源（标签唯一命中自动并入的子集）。
INSERT INTO "DocumentSource" ("id", "docId", "sourceDocId", "auto", "addedBy", "addedAt")
SELECT
    'ds_' || substr(md5(d."id" || ':' || src.value), 1, 24),
    d."id",
    src.value,
    CASE
        WHEN d."autoSourceDocIds" ~ '^\s*\[' AND jsonb_exists(d."autoSourceDocIds"::jsonb, src.value)
            THEN TRUE
        ELSE FALSE
    END,
    'backfill',
    d."updatedAt"
FROM "Document" d
CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN d."sourceDocIds" ~ '^\s*\[' THEN d."sourceDocIds"::jsonb ELSE '[]'::jsonb END
) AS src(value)
WHERE btrim(src.value) <> ''
ON CONFLICT ("docId", "sourceDocId") DO NOTHING;
