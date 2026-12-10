-- Stroški / Nakupi: razvrščanje izdelkov z računov v vrste (npr. »piščančji file«), da se primerjajo med trgovinami.
-- Aplikacija tu hrani samo IMENA izdelkov z računov (ključ, ime, skupina) – brez cen, datumov in trgovin;
-- ti ostanejo šifrirani v trezorju. Sobotno opravilo Claude v oblaku (scraper/razvrsti.mjs) prebere imena
-- prek shop_jobs, jih razvrsti in zapiše rezultat s shop_save. Ključ opravila pride v glavi »x-agent-secret«
-- (Network secret okolja Claude), v bazi je samo njegov SHA-256 odtis.
--
-- Namestitev: Supabase → SQL Editor → prilepi celotno datoteko → Run. Ponovni zagon je varen.
-- Ključ je naključen; spodaj je samo njegov odtis. Nov ključ: nov odtis (sha256) in ponovni zagon datoteke.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.shop_items (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  key text not null,          -- itemKey(ime), npr. »pisc file«
  name text not null,         -- zadnje ime z računa, npr. »PISC.FILE 500G«
  g text,                     -- skupina iz aplikacije (meso, mlecni …)
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.shop_items enable row level security;
drop policy if exists "own items" on public.shop_items;
create policy "own items" on public.shop_items for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Rezultat razvrščanja: { types: { id: { name, g, basis, terms, not } }, items: { key: { t, q?, u?, p?, k? } }, note, at }.
-- p = id izdelka iz shop_catalog (ali null), k = kosov v enem pakiranju (za hladilnik RTC).
create table if not exists public.shop_types (
  user_id uuid primary key references auth.users on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.shop_types enable row level security;
drop policy if exists "own types" on public.shop_types;
create policy "own types" on public.shop_types for select to authenticated using ((select auth.uid()) = user_id);

-- Tvoji izdelki iz knjižnice (Izdelki): samo id, ime, velikost, iskalna imena in oznaka RTC – brez cen.
-- Opravilo vsako ime z računa poveže z izdelkom (items[key].p) in določi kose v paketu (items[key].k).
create table if not exists public.shop_catalog (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  data jsonb not null,        -- { products: [{ id, name, size, terms, variant, rtc }] }
  updated_at timestamptz not null default now()
);
alter table public.shop_catalog enable row level security;
drop policy if exists "own catalog" on public.shop_catalog;
create policy "own catalog" on public.shop_catalog for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.secrets (name text primary key, hash text not null);
alter table private.secrets enable row level security;
insert into private.secrets (name, hash) values ('shop', 'f1e8237a50eb4bdc6374bb3363254334d1a3eadf4eaa0cc3da9d5e500a590ef2')
  on conflict (name) do update set hash = excluded.hash;

-- Ključ iz glave zahteve (ne iz parametra), da ga lahko doda posrednik okolja in ga agent sploh ne vidi.
create or replace function private.shop_ok() returns boolean
language sql stable security definer set search_path = private, extensions as $$
  select exists (select 1 from private.secrets where name = 'shop' and hash = encode(digest(
    regexp_replace(coalesce(current_setting('request.headers', true)::json ->> 'x-agent-secret', ''), '^Bearer\s+', ''), 'sha256'), 'hex'));
$$;

-- Vsi uporabniki z imeni izdelkov in dosedanjo razvrstitvijo.
create or replace function public.shop_jobs() returns jsonb
language plpgsql security definer set search_path = public, private, extensions as $$
begin
  if not private.shop_ok() then raise exception 'forbidden'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', u.user_id,
      'items', (select jsonb_agg(jsonb_build_object('key', i.key, 'name', i.name, 'g', i.g) order by i.key) from shop_items i where i.user_id = u.user_id),
      'data', (select t.data from shop_types t where t.user_id = u.user_id),
      'catalog', (select c.data -> 'products' from shop_catalog c where c.user_id = u.user_id)))
    from (select distinct user_id from shop_items) u), '[]'::jsonb);
end $$;

create or replace function public.shop_save(p_user uuid, p_data jsonb) returns void
language plpgsql security definer set search_path = public, private, extensions as $$
begin
  if not private.shop_ok() then raise exception 'forbidden'; end if;
  if jsonb_typeof(p_data -> 'types') <> 'object' or jsonb_typeof(p_data -> 'items') <> 'object' then raise exception 'bad data'; end if;
  insert into shop_types (user_id, data, updated_at) values (p_user, p_data, now())
    on conflict (user_id) do update set data = excluded.data, updated_at = now();
end $$;

revoke all on function private.shop_ok() from public, anon, authenticated;
revoke all on function public.shop_jobs() from public;
revoke all on function public.shop_save(uuid, jsonb) from public;
grant execute on function public.shop_jobs() to anon;
grant execute on function public.shop_save(uuid, jsonb) to anon;
