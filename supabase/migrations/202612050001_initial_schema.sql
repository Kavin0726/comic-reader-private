n-- PanelFlow private-user library schema. Apply in Supabase SQL Editor.
create table if not exists public.comics (
  id text not null,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  author text not null default '',
  format text not null,
  direction text not null check (direction in ('ltr','rtl','vertical')),
  summary text not null default '',
  tags text[] not null default '{}',
  page_count integer not null default 0 check (page_count >= 0),
  storage_path text not null,
  original_filename text not null,
  original_mime_type text not null default 'application/octet-stream',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.favorites (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  book_id text not null,
  is_favorite boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (user_id, book_id),
  foreign key (user_id, book_id) references public.comics(user_id, id) on delete cascade
);

create table if not exists public.reading_progress (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  book_id text not null,
  last_panel_step integer not null default 0 check (last_panel_step >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, book_id),
  foreign key (user_id, book_id) references public.comics(user_id, id) on delete cascade
);

create table if not exists public.reader_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Website integrations should save source references, not scrape or mirror copyrighted pages.
create table if not exists public.source_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  label text not null,
  source_url text not null,
  created_at timestamptz not null default now()
);

alter table public.comics enable row level security;
alter table public.favorites enable row level security;
alter table public.reading_progress enable row level security;
alter table public.reader_settings enable row level security;
alter table public.source_links enable row level security;

create policy "Users manage their comics" on public.comics for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage their favorites" on public.favorites for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage their reading progress" on public.reading_progress for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage their settings" on public.reader_settings for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage their source links" on public.source_links for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Private bucket: each user may access only objects under their own auth UID folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('comics', 'comics', false, 52428800, null)
on conflict (id) do nothing;

create policy "Users read their own comic objects" on storage.objects for select
using (bucket_id = 'comics' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Users upload their own comic objects" on storage.objects for insert
with check (bucket_id = 'comics' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Users update their own comic objects" on storage.objects for update
using (bucket_id = 'comics' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'comics' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "Users delete their own comic objects" on storage.objects for delete
using (bucket_id = 'comics' and (storage.foldername(name))[1] = auth.uid()::text);
