-- 块旁淡显行的展示位置线索（可空）：评论挂在哪个具体段落下的归一化块文本。
-- 锚点三元组只精确到 span（markdown 大段），没有它纯文本文档的旁注行
-- 只能挂 span 首块。对不上时渲染层降级回 span 首块，不影响锚点定位。
ALTER TABLE "DocumentComment" ADD COLUMN "blockHint" TEXT;
