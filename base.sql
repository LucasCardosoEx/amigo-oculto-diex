-- =====================================================================
--  BASE — Amigo Oculto de Jogos DiEx (projeto novo do Supabase)
--  Rode PRIMEIRO. Depois rode o setup.sql.
--  Supabase → SQL Editor → New query → cole TUDO → Run.
--
--  Cria:
--   - perfis: nick e foto de quem entrou (sempre vindos do Discord)
--   - admins: quem pode abrir, sortear e encerrar
--   - eh_admin(): função que as regras usam para conferir o admin
--  Pode rodar de novo sem perder dados.
-- =====================================================================

create table if not exists public.perfis (
  id            uuid primary key references auth.users(id) on delete cascade,
  nick          text not null,
  avatar        text,
  atualizado_em timestamptz not null default now()
);

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create or replace function public.eh_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
grant execute on function public.eh_admin() to anon, authenticated;

-- Nick e foto vêm SEMPRE do Discord: o banco ignora o que o navegador mandar.
-- A foto só é aceita se for do servidor do Discord.
create or replace function public.preencher_perfil_do_discord()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  m    jsonb;
  foto text;
begin
  select raw_user_meta_data into m from auth.users where id = new.id;
  m := coalesce(m, '{}'::jsonb);
  new.nick := left(coalesce(
    nullif(trim(m->'custom_claims'->>'global_name'), ''),
    nullif(trim(m->>'full_name'), ''),
    nullif(trim(m->>'name'), ''),
    nullif(trim(m->>'user_name'), ''),
    'Sem nome'), 40);
  foto := nullif(trim(m->>'avatar_url'), '');
  new.avatar := case when foto like 'https://cdn.discordapp.com/%' then foto else null end;
  new.atualizado_em := now();
  return new;
end;
$$;

drop trigger if exists perfil_do_discord on public.perfis;
create trigger perfil_do_discord
  before insert or update on public.perfis
  for each row execute function public.preencher_perfil_do_discord();

-- Segurança
alter table public.perfis enable row level security;
alter table public.admins enable row level security;

drop policy if exists "perfis visiveis"      on public.perfis;
drop policy if exists "cria proprio perfil"  on public.perfis;
drop policy if exists "edita proprio perfil" on public.perfis;
drop policy if exists "ve se e admin"        on public.admins;

create policy "perfis visiveis"      on public.perfis for select using (true);
create policy "cria proprio perfil"  on public.perfis for insert to authenticated with check (auth.uid() = id);
create policy "edita proprio perfil" on public.perfis for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);
create policy "ve se e admin"        on public.admins for select to authenticated using (auth.uid() = user_id);

revoke all on public.perfis, public.admins from anon, authenticated;
grant select on public.perfis to anon, authenticated;
grant insert, update on public.perfis to authenticated;
grant select on public.admins to authenticated;

-- Conferência: deve aparecer "ok"
select 'ok' as base;
