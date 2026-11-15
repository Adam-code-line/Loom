-- doc semantics status column (docs/context-system design 3.2)
-- UI needs to distinguish "not generated / generating / failed" while
-- generation runs in background; status must persist across restarts.
ALTER TABLE "Document" ADD COLUMN "semanticsStatus" TEXT NOT NULL DEFAULT '';
