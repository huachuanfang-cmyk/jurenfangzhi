-- NULL distinguishes unknown historical selections from explicit empty selections.
alter table public.weaving_docs
  add column if not exists proc_state jsonb,
  add column if not exists selected_colors jsonb,
  add column if not exists color_kg_map jsonb,
  add column if not exists color_kg_manual_map jsonb;
alter table public.dyeing_docs
  add column if not exists proc_state jsonb,
  add column if not exists selected_vat_colors jsonb,
  add column if not exists vat_q1_manual jsonb;
