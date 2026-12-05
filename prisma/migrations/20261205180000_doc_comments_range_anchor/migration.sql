-- 选区评论锚点 v3（C1）：块内归一化文本偏移，可空，旧评论不受影响。
ALTER TABLE "DocumentComment" ADD COLUMN "anchorStart" INTEGER,
ADD COLUMN "anchorEnd" INTEGER;
