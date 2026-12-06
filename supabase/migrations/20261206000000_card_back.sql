-- The back of a card: an explanation shown when the card is flipped.
--   { "en": "simple English definition", "zh": "中文意思", "example": "An example sentence.",
--     "source": "claude" | "manual", "updated_at": "2026-12-06T…Z" }
-- Filled in for English cards by the explain-cards Edge Function, or typed in by hand.
-- Syncs like the rest of the card (latest edit wins); the existing row rules cover it.
alter table public.cards add column back jsonb;
