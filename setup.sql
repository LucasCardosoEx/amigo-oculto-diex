-- =====================================================================
--  AMIGO OCULTO DE JOGOS — DiEx
--  Supabase → SQL Editor → New query → cole TUDO → Run (de uma vez só).
--
--  Rode DEPOIS do base.sql (que cria perfis, admins e o login do Discord).
--  Pode rodar de novo sem perder dados.
--
--  Regra geral de segurança: o site só LÊ as tabelas. Tudo que grava
--  (inscrição, sorteio, escolha do jogo, sugestões, status) passa por
--  funções do banco que conferem quem está pedindo e em que fase está.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0) Confere se está no projeto certo
-- ---------------------------------------------------------------------
do $$ begin
  if to_regclass('public.perfis') is null
     or to_regclass('public.admins') is null
     or to_regprocedure('public.eh_admin()') is null then
    raise exception 'Rode o base.sql antes deste arquivo (faltam perfis/admins).';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1) Tabelas
-- ---------------------------------------------------------------------
-- Uma linha por ano. fase: inscricao → sorteado → encerrado
create table if not exists public.ao_edicoes (
  ano          int primary key check (ano between 2020 and 2100),
  fase         text not null default 'inscricao'
               check (fase in ('inscricao', 'sorteado', 'encerrado')),
  prazo        date not null,
  sorteado_em  timestamptz,
  encerrado_em timestamptz,
  criado_em    timestamptz not null default now()
);

-- Quem entrou na edição + o perfil livre (o que joga, do que gosta, o que evita)
create table if not exists public.ao_participantes (
  ano         int  not null references public.ao_edicoes(ano) on delete cascade,
  user_id     uuid not null references public.perfis(id) on delete cascade,
  plataformas text not null default '' check (char_length(plataformas) <= 200),
  gosta       text not null default '' check (char_length(gosta) <= 400),
  evita       text not null default '' check (char_length(evita) <= 400),
  inscrito_em timestamptz not null default now(),
  primary key (ano, user_id)
);

-- O sorteio: "quem" tirou "tirou" e escolheu o jogo "jogo" para ele.
-- ordem = posição na corrente (A→B→C→...→A), usada na revelação.
create table if not exists public.ao_pares (
  ano          int  not null references public.ao_edicoes(ano) on delete cascade,
  quem         uuid not null references public.perfis(id) on delete cascade,
  tirou        uuid not null references public.perfis(id) on delete cascade,
  ordem        int  not null,
  jogo         text check (jogo is null or char_length(jogo) between 1 and 120),
  capa         text,
  escolhido_em timestamptz,
  status       text not null default 'nao_comecou'
               check (status in ('nao_comecou', 'jogando', 'zerado')),
  status_em    timestamptz,
  primary key (ano, quem),
  unique (ano, tirou),
  check (quem <> tirou),
  check ((jogo is null) = (capa is null))
);

-- Listas de sugestões que cada um monta para cada participante
create table if not exists public.ao_sugestoes (
  id        bigint generated always as identity primary key,
  ano       int  not null references public.ao_edicoes(ano) on delete cascade,
  autor     uuid not null references public.perfis(id) on delete cascade,
  para      uuid not null references public.perfis(id) on delete cascade,
  titulo    text not null check (char_length(titulo) between 1 and 120),
  nota      text not null default '' check (char_length(nota) <= 300),
  criado_em timestamptz not null default now(),
  check (autor <> para)
);
create index if not exists ao_sugestoes_por_autor on public.ao_sugestoes (ano, autor, para);

-- ---------------------------------------------------------------------
-- 2) Funções de apoio
-- ---------------------------------------------------------------------
create or replace function public.ao_fase(p_ano int) returns text
language sql stable security definer set search_path = public as $$
  select fase from public.ao_edicoes where ano = p_ano;
$$;

create or replace function public.ao_participa(p_ano int, p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.ao_participantes where ano = p_ano and user_id = p_user);
$$;

-- Tira espaços das pontas e junta espaços repetidos
create or replace function public.ao_limpo(t text) returns text
language sql immutable set search_path = public as $$
  select nullif(regexp_replace(trim(coalesce(t, '')), '\s+', ' ', 'g'), '');
$$;

-- Ano dentro do caminho da capa ("2026/<id>/<nome>.webp"), ou null
create or replace function public.ao_ano_do_arquivo(nome text) returns int
language sql immutable set search_path = public as $$
  select case when split_part(nome, '/', 1) ~ '^[0-9]{4}$'
              then split_part(nome, '/', 1)::int end;
$$;

-- ---------------------------------------------------------------------
-- 3) Leitura (RLS). O admin NÃO tem exceção nos pares nem nas sugestões.
-- ---------------------------------------------------------------------
alter table public.ao_edicoes       enable row level security;
alter table public.ao_participantes enable row level security;
alter table public.ao_pares         enable row level security;
alter table public.ao_sugestoes     enable row level security;

drop policy if exists "edicoes visiveis"       on public.ao_edicoes;
drop policy if exists "participantes visiveis" on public.ao_participantes;
drop policy if exists "ve o proprio par"       on public.ao_pares;
drop policy if exists "ve as proprias sugestoes" on public.ao_sugestoes;

create policy "edicoes visiveis"       on public.ao_edicoes       for select using (true);
create policy "participantes visiveis" on public.ao_participantes for select using (true);

-- Antes de encerrar: cada um vê só a própria linha (quem ele tirou e o jogo que ELE escolheu).
-- Depois de encerrar: todo mundo logado vê tudo.
create policy "ve o proprio par" on public.ao_pares for select to authenticated
  using (quem = auth.uid() or public.ao_fase(ano) = 'encerrado');

create policy "ve as proprias sugestoes" on public.ao_sugestoes for select to authenticated
  using (autor = auth.uid() or public.ao_fase(ano) = 'encerrado');

-- Ninguém grava direto nas tabelas pelo site, nem apaga tabela inteira
revoke all on public.ao_edicoes, public.ao_participantes, public.ao_pares, public.ao_sugestoes
  from anon, authenticated;
grant select on public.ao_edicoes, public.ao_participantes to anon, authenticated;
grant select on public.ao_pares, public.ao_sugestoes to authenticated;

-- ---------------------------------------------------------------------
-- 4) Ações dos participantes
-- ---------------------------------------------------------------------
-- Entrar na edição ou atualizar o próprio perfil
create or replace function public.ao_salvar_inscricao(
  p_ano int, p_plataformas text, p_gosta text, p_evita text)
returns void language plpgsql security definer set search_path = public as $$
declare
  eu uuid := auth.uid();
  f  text := public.ao_fase(p_ano);
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  if f is null then raise exception 'Essa edição não existe.'; end if;
  if char_length(coalesce(p_plataformas, '')) > 200
     or char_length(coalesce(p_gosta, '')) > 400
     or char_length(coalesce(p_evita, '')) > 400 then
    raise exception 'Texto grande demais.';
  end if;

  if public.ao_participa(p_ano, eu) then
    if f = 'encerrado' then raise exception 'A edição já foi encerrada.'; end if;
    update public.ao_participantes
       set plataformas = coalesce(public.ao_limpo(p_plataformas), ''),
           gosta       = coalesce(public.ao_limpo(p_gosta), ''),
           evita       = coalesce(public.ao_limpo(p_evita), '')
     where ano = p_ano and user_id = eu;
  else
    if f <> 'inscricao' then raise exception 'As inscrições já fecharam.'; end if;
    if not exists (select 1 from public.perfis where id = eu) then
      raise exception 'Seu perfil ainda não foi criado. Recarregue a página.';
    end if;
    insert into public.ao_participantes (ano, user_id, plataformas, gosta, evita)
    values (p_ano, eu,
            coalesce(public.ao_limpo(p_plataformas), ''),
            coalesce(public.ao_limpo(p_gosta), ''),
            coalesce(public.ao_limpo(p_evita), ''));
  end if;
end;
$$;

-- Sair (só antes do sorteio). Leva junto as sugestões feitas por ela e para ela.
create or replace function public.ao_sair(p_ano int)
returns void language plpgsql security definer set search_path = public as $$
declare eu uuid := auth.uid();
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  if public.ao_fase(p_ano) is distinct from 'inscricao' then
    raise exception 'Depois do sorteio não dá mais para sair. Fale com o admin.';
  end if;
  delete from public.ao_sugestoes where ano = p_ano and (autor = eu or para = eu);
  delete from public.ao_participantes where ano = p_ano and user_id = eu;
end;
$$;

-- Escolher o jogo para quem você tirou. Depois de confirmado, fica travado.
create or replace function public.ao_escolher_jogo(p_ano int, p_jogo text, p_capa text)
returns void language plpgsql security definer set search_path = public as $$
declare
  eu     uuid := auth.uid();
  v_jogo text := public.ao_limpo(p_jogo);
  n      int;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  if public.ao_fase(p_ano) is distinct from 'sorteado' then
    raise exception 'Agora não é a fase de escolher o jogo.';
  end if;
  if v_jogo is null or char_length(v_jogo) > 120 then
    raise exception 'O nome do jogo precisa ter de 1 a 120 caracteres.';
  end if;
  if p_capa is null
     or p_capa !~ ('^' || p_ano || '/' || eu || '/[a-z0-9-]{8,64}\.(webp|jpg|png)$')
     or not exists (select 1 from storage.objects
                     where bucket_id = 'ao-capas' and name = p_capa) then
    raise exception 'A capa do jogo é obrigatória.';
  end if;

  update public.ao_pares
     set jogo = v_jogo, capa = p_capa, escolhido_em = now()
   where ano = p_ano and quem = eu and ao_pares.jogo is null;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Você já escolheu o jogo (ou não está neste sorteio).'; end if;
end;
$$;

-- Status do jogo que VOCÊ recebeu (depois de encerrar)
create or replace function public.ao_mudar_status(p_ano int, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare eu uuid := auth.uid(); n int;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  if p_status not in ('nao_comecou', 'jogando', 'zerado') then raise exception 'Status inválido.'; end if;
  if public.ao_fase(p_ano) is distinct from 'encerrado' then
    raise exception 'O status só abre depois da revelação.';
  end if;
  update public.ao_pares set status = p_status, status_em = now()
   where ano = p_ano and tirou = eu and jogo is not null;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Você não tem jogo para marcar nesta edição.'; end if;
end;
$$;

-- Adicionar sugestão para alguém (antes de encerrar). Máximo 30 por pessoa.
create or replace function public.ao_sugerir(p_ano int, p_para uuid, p_titulo text, p_nota text)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  eu     uuid := auth.uid();
  v_titulo text := public.ao_limpo(p_titulo);
  v_nota   text := coalesce(public.ao_limpo(p_nota), '');
  novo   bigint;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  if public.ao_fase(p_ano) not in ('inscricao', 'sorteado') then
    raise exception 'As sugestões fecharam.';
  end if;
  if not public.ao_participa(p_ano, eu) then raise exception 'Entre na edição primeiro.'; end if;
  if p_para = eu or not public.ao_participa(p_ano, p_para) then
    raise exception 'Essa pessoa não está na edição.';
  end if;
  if v_titulo is null or char_length(v_titulo) > 120 then
    raise exception 'O nome do jogo precisa ter de 1 a 120 caracteres.';
  end if;
  if char_length(v_nota) > 300 then raise exception 'Comentário grande demais.'; end if;
  if (select count(*) from public.ao_sugestoes
       where ano = p_ano and autor = eu and para = p_para) >= 30 then
    raise exception 'Limite de 30 sugestões por pessoa.';
  end if;
  insert into public.ao_sugestoes (ano, autor, para, titulo, nota)
  values (p_ano, eu, p_para, v_titulo, v_nota) returning id into novo;
  return novo;
end;
$$;

create or replace function public.ao_apagar_sugestao(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare eu uuid := auth.uid();
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  delete from public.ao_sugestoes s
   where s.id = p_id and s.autor = eu and public.ao_fase(s.ano) <> 'encerrado';
end;
$$;

-- Contagem anônima: quantos participam e quantos já escolheram (sem dizer quem)
create or replace function public.ao_contagem(p_ano int)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'participantes', (select count(*) from public.ao_participantes where ano = p_ano),
    'escolheram',    (select count(*) from public.ao_pares where ano = p_ano and jogo is not null));
$$;

-- ---------------------------------------------------------------------
-- 5) Ações do admin (pelo ID na tabela admins)
-- ---------------------------------------------------------------------
create or replace function public.ao_criar_edicao(p_ano int, p_prazo date)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if exists (select 1 from public.ao_edicoes where fase <> 'encerrado') then
    raise exception 'Já existe uma edição em andamento.';
  end if;
  if p_prazo is null or p_prazo < current_date then raise exception 'Prazo inválido.'; end if;
  insert into public.ao_edicoes (ano, prazo) values (p_ano, p_prazo);
exception when unique_violation then
  raise exception 'A edição % já existe.', p_ano;
end;
$$;

create or replace function public.ao_remover_participante(p_ano int, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if public.ao_fase(p_ano) is distinct from 'inscricao' then
    raise exception 'Só dá para remover antes do sorteio.';
  end if;
  delete from public.ao_sugestoes where ano = p_ano and (autor = p_user or para = p_user);
  delete from public.ao_participantes where ano = p_ano and user_id = p_user;
end;
$$;

-- O sorteio. Forma UMA corrente só (A→B→C→...→A), então:
--  - ninguém tira a si mesmo
--  - não existe par fechado (A tira B e B tira A), com 3 ou mais pessoas
--  - tenta evitar repetir quem-tirou-quem da edição anterior
-- Não devolve nada sobre os pares: nem o admin fica sabendo.
create or replace function public.ao_sortear(p_ano int)
returns json language plpgsql security definer set search_path = public as $$
declare
  ids   uuid[];
  perm  uuid[];
  n     int;
  ok    boolean := false;
  i     int;
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if public.ao_fase(p_ano) is distinct from 'inscricao' then
    raise exception 'O sorteio só roda na fase de inscrição.';
  end if;
  -- trava a edição para dois cliques ao mesmo tempo não sortearem duas vezes
  perform 1 from public.ao_edicoes where ano = p_ano for update;

  select array_agg(user_id) into ids from public.ao_participantes where ano = p_ano;
  n := coalesce(array_length(ids, 1), 0);
  if n < 3 then raise exception 'Precisa de pelo menos 3 participantes.'; end if;

  for tentativa in 1..2000 loop
    select array_agg(x order by random()) into perm from unnest(ids) as x;
    ok := true;
    for i in 1..n loop
      if exists (select 1 from public.ao_pares
                  where ano = p_ano - 1 and quem = perm[i] and tirou = perm[(i % n) + 1]) then
        ok := false;
        exit;
      end if;
    end loop;
    exit when ok;
  end loop;
  -- Se for impossível evitar repetição (grupo pequeno igual ao do ano passado),
  -- fica com a última corrente sorteada mesmo.

  delete from public.ao_pares where ano = p_ano;
  insert into public.ao_pares (ano, quem, tirou, ordem)
  select p_ano, perm[g], perm[(g % n) + 1], g from generate_series(1, n) as g;

  update public.ao_edicoes set fase = 'sorteado', sorteado_em = now() where ano = p_ano;
  return json_build_object('participantes', n, 'repetiu_par_do_ano_passado', not ok);
end;
$$;

-- Desfazer o sorteio (ex.: alguém desistiu). Só se ninguém escolheu jogo ainda.
create or replace function public.ao_desfazer_sorteio(p_ano int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if public.ao_fase(p_ano) is distinct from 'sorteado' then raise exception 'Não há sorteio para desfazer.'; end if;
  if exists (select 1 from public.ao_pares where ano = p_ano and jogo is not null) then
    raise exception 'Alguém já escolheu o jogo. Não dá mais para desfazer.';
  end if;
  delete from public.ao_pares where ano = p_ano;
  update public.ao_edicoes set fase = 'inscricao', sorteado_em = null where ano = p_ano;
end;
$$;

-- Encerrar e revelar. Com p_forcar = false, só encerra se todos escolheram.
create or replace function public.ao_encerrar(p_ano int, p_forcar boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare faltam int;
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if public.ao_fase(p_ano) is distinct from 'sorteado' then raise exception 'Só dá para encerrar depois do sorteio.'; end if;
  select count(*) into faltam from public.ao_pares where ano = p_ano and jogo is null;
  if faltam > 0 and not coalesce(p_forcar, false) then
    raise exception 'Ainda faltam % pessoa(s) escolherem o jogo.', faltam;
  end if;
  update public.ao_edicoes set fase = 'encerrado', encerrado_em = now() where ano = p_ano;
end;
$$;

-- Funções: ninguém anônimo chama; logado chama (cada uma confere o resto)
revoke execute on function
  public.ao_salvar_inscricao(int, text, text, text), public.ao_sair(int),
  public.ao_escolher_jogo(int, text, text), public.ao_mudar_status(int, text),
  public.ao_sugerir(int, uuid, text, text), public.ao_apagar_sugestao(bigint),
  public.ao_contagem(int), public.ao_criar_edicao(int, date),
  public.ao_remover_participante(int, uuid), public.ao_sortear(int),
  public.ao_desfazer_sorteio(int), public.ao_encerrar(int, boolean)
  from public, anon;
grant execute on function
  public.ao_salvar_inscricao(int, text, text, text), public.ao_sair(int),
  public.ao_escolher_jogo(int, text, text), public.ao_mudar_status(int, text),
  public.ao_sugerir(int, uuid, text, text), public.ao_apagar_sugestao(bigint),
  public.ao_contagem(int), public.ao_criar_edicao(int, date),
  public.ao_remover_participante(int, uuid), public.ao_sortear(int),
  public.ao_desfazer_sorteio(int), public.ao_encerrar(int, boolean)
  to authenticated;

-- ---------------------------------------------------------------------
-- 6) Capas dos jogos (Storage)
--   Pasta privada "ao-capas". Caminho: <ano>/<seu id>/<nome aleatório>.webp
--   - envia: só na sua pasta, só na fase de escolha e só se ainda não escolheu
--   - vê: a própria capa sempre; as dos outros só depois de encerrar
--   - apaga: só a própria e só se ela não é a capa de um jogo confirmado
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ao-capas', 'ao-capas', false, 1048576, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.ao_pode_enviar_capa(nome text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  eu  uuid := auth.uid();
  v_ano int := public.ao_ano_do_arquivo(nome);
begin
  return eu is not null and v_ano is not null
     and nome ~ ('^' || v_ano || '/' || eu || '/[a-z0-9-]{8,64}\.(webp|jpg|png)$')
     and public.ao_fase(v_ano) = 'sorteado'
     and exists (select 1 from public.ao_pares p where p.ano = v_ano and p.quem = eu and p.jogo is null)
     and (select count(*) from storage.objects o
           where o.bucket_id = 'ao-capas' and o.name like v_ano || '/' || eu || '/%') < 10;
end;
$$;

create or replace function public.ao_pode_ver_capa(nome text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  eu  uuid := auth.uid();
  v_ano int := public.ao_ano_do_arquivo(nome);
begin
  return eu is not null and v_ano is not null
     and (split_part(nome, '/', 2) = eu::text or public.ao_fase(v_ano) = 'encerrado');
end;
$$;

create or replace function public.ao_pode_apagar_capa(nome text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare eu uuid := auth.uid();
begin
  return eu is not null
     and split_part(nome, '/', 2) = eu::text
     and not exists (select 1 from public.ao_pares where capa = nome);
end;
$$;

revoke execute on function public.ao_pode_enviar_capa(text), public.ao_pode_ver_capa(text),
  public.ao_pode_apagar_capa(text) from public, anon;
grant execute on function public.ao_pode_enviar_capa(text), public.ao_pode_ver_capa(text),
  public.ao_pode_apagar_capa(text) to authenticated;

drop policy if exists "ao capas envia" on storage.objects;
drop policy if exists "ao capas ve"    on storage.objects;
drop policy if exists "ao capas apaga" on storage.objects;

create policy "ao capas envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'ao-capas' and public.ao_pode_enviar_capa(name));
create policy "ao capas ve" on storage.objects for select to authenticated
  using (bucket_id = 'ao-capas' and public.ao_pode_ver_capa(name));
create policy "ao capas apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'ao-capas' and public.ao_pode_apagar_capa(name));
-- Sem política de UPDATE: ninguém troca o arquivo de uma capa já enviada.

-- ---------------------------------------------------------------------
-- 7) Tempo real: só tabelas que já são públicas (fase e inscritos)
-- ---------------------------------------------------------------------
do $$ begin
  alter publication supabase_realtime add table public.ao_edicoes;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.ao_participantes;
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- Conferência: deve aparecer 1 admin e as 4 tabelas com RLS ligada
-- ---------------------------------------------------------------------
select
  (select count(*) from public.admins) as admins,
  (select count(*) from pg_tables
    where schemaname = 'public' and tablename like 'ao\_%' and rowsecurity) as tabelas_com_rls,
  (select count(*) from storage.buckets where id = 'ao-capas' and not public) as pasta_de_capas_privada;
