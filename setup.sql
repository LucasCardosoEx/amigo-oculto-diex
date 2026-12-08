-- =====================================================================
--  AMIGO OCULTO DE JOGOS — DiEx
--  Supabase → SQL Editor → New query → cole TUDO → Run (de uma vez só).
--
--  Rode DEPOIS do base.sql (que cria perfis, admins e o login do Discord).
--  Pode rodar de novo sem perder dados. Quando o site ganhar novidades,
--  é só rodar este arquivo inteiro de novo: ele adiciona o que falta.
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
               check (status in ('nao_comecou', 'jogando', 'zerado', 'desistiu')),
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

-- Colunas que chegaram depois (o "add column if not exists" não mexe no que já existe)
-- Datas do cronograma: vazias = sem prazo (igual ao Awards)
alter table public.ao_edicoes add column if not exists inscricao_ate timestamptz;
alter table public.ao_edicoes add column if not exists sorteio_em    timestamptz;
alter table public.ao_edicoes add column if not exists escolha_ate   timestamptz;
-- Jogo escolhido: comentário, prints (vindos da sugestão) e de qual pasta é a capa
alter table public.ao_pares add column if not exists nota text not null default '';
alter table public.ao_pares add column if not exists prints text[] not null default '{}';
alter table public.ao_pares add column if not exists capa_pasta text not null default 'ao-capas';
alter table public.ao_pares drop constraint if exists ao_pares_extras_check;
alter table public.ao_pares add constraint ao_pares_extras_check check (
  char_length(nota) <= 300 and cardinality(prints) <= 6 and capa_pasta in ('ao-capas', 'ao-prints'));

-- Prints opcionais das sugestões (caminhos na pasta privada ao-prints), até 6
alter table public.ao_sugestoes add column if not exists prints text[] not null default '{}';
alter table public.ao_sugestoes drop constraint if exists ao_sugestoes_prints_max;
alter table public.ao_sugestoes add constraint ao_sugestoes_prints_max check (cardinality(prints) <= 6);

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

-- Inscrição aberta = fase de inscrição e antes do prazo (se tiver prazo)
create or replace function public.ao_inscricao_aberta(p_ano int) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select fase = 'inscricao' and (inscricao_ate is null or now() < inscricao_ate)
                     from public.ao_edicoes where ano = p_ano), false);
$$;

-- Escolha aberta = fase do sorteio e antes do prazo de escolha (se tiver prazo)
create or replace function public.ao_escolha_aberta(p_ano int) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select fase = 'sorteado' and (escolha_ate is null or now() < escolha_ate)
                     from public.ao_edicoes where ano = p_ano), false);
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
  f  text;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  -- espera um sorteio em andamento terminar (senão a pessoa entraria sem par)
  perform 1 from public.ao_edicoes where ano = p_ano for share;
  f := public.ao_fase(p_ano);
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
    if not public.ao_inscricao_aberta(p_ano) then raise exception 'As inscrições já fecharam.'; end if;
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
  perform 1 from public.ao_edicoes where ano = p_ano for share;
  if public.ao_fase(p_ano) is distinct from 'inscricao' then
    raise exception 'Depois do sorteio não dá mais para sair. Fale com o admin.';
  end if;
  delete from public.ao_sugestoes where ano = p_ano and (autor = eu or para = eu);
  delete from public.ao_participantes where ano = p_ano and user_id = eu;
end;
$$;

-- Escolher o jogo para quem você tirou. Depois de confirmado, fica travado.
-- p_capa: uma capa enviada (pasta ao-capas) OU um dos seus prints (pasta ao-prints).
-- p_nota e p_prints vêm, por exemplo, de uma sugestão sua (opcionais).
drop function if exists public.ao_escolher_jogo(int, text, text);
create or replace function public.ao_escolher_jogo(
  p_ano int, p_jogo text, p_capa text, p_nota text default '', p_prints text[] default '{}')
returns void language plpgsql security definer set search_path = public as $$
declare
  eu       uuid := auth.uid();
  v_jogo   text := public.ao_limpo(p_jogo);
  v_nota   text := coalesce(public.ao_limpo(p_nota), '');
  v_prints text[] := coalesce(p_prints, '{}');
  v_pasta  text;
  padrao   text;
  pr       text;
  n        int;
  v_troca  text;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  -- depois da revelação só escolhe quem teve a troca aprovada (ou o plano B)
  v_troca := public.ao_reescolha(p_ano, eu);
  if v_troca is null then
    if public.ao_fase(p_ano) is distinct from 'sorteado' then
      raise exception 'Agora não é a fase de escolher o jogo.';
    end if;
    if not public.ao_escolha_aberta(p_ano) and not public.ao_troca_previa_aberta(p_ano, eu) then
      raise exception 'O prazo para escolher o jogo acabou. Fale com o admin.';
    end if;
  end if;
  if v_jogo is null or char_length(v_jogo) > 120 then
    raise exception 'O nome do jogo precisa ter de 1 a 120 caracteres.';
  end if;
  if char_length(v_nota) > 300 then raise exception 'Comentário grande demais.'; end if;
  padrao := '^' || p_ano || '/' || eu || '/[a-z0-9-]{8,64}\.(webp|jpg|png)$';

  -- prints extras: até 6, seus, existentes
  if cardinality(v_prints) > 6 then raise exception 'No máximo 6 prints.'; end if;
  foreach pr in array v_prints loop
    if pr !~ padrao or not exists (select 1 from storage.objects where bucket_id = 'ao-prints' and name = pr) then
      raise exception 'Print inválido. Tente de novo.';
    end if;
  end loop;

  -- capa principal: enviada agora (ao-capas) ou um dos seus prints (ao-prints)
  if p_capa is not null and p_capa ~ padrao then
    if exists (select 1 from storage.objects where bucket_id = 'ao-capas' and name = p_capa) then
      v_pasta := 'ao-capas';
    elsif exists (select 1 from storage.objects where bucket_id = 'ao-prints' and name = p_capa) then
      v_pasta := 'ao-prints';
    end if;
  end if;
  if v_pasta is null then raise exception 'A capa do jogo é obrigatória.'; end if;

  update public.ao_pares
     set jogo = v_jogo, capa = p_capa, capa_pasta = v_pasta, nota = v_nota, prints = v_prints,
         escolhido_em = now(),
         -- plano B: quem recebeu escolheu o próprio jogo
         escolheu_sozinho = coalesce(v_troca = 'recebeu', false)
   where ano = p_ano and ao_pares.jogo is null
     and case v_troca when 'recebeu' then tirou = eu else quem = eu end;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Você já escolheu o jogo (ou não está neste sorteio).'; end if;
  if v_troca is not null then
    update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
  end if;
end;
$$;

-- Status do jogo que VOCÊ recebeu (depois de encerrar)
-- Edição "passada": o prazo para zerar acabou (horário de Brasília) ou já existe uma edição mais nova.
-- Nela, o status fica travado para os participantes; só o admin ajusta.
create or replace function public.ao_edicao_passada(p_ano int) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (now() at time zone 'America/Sao_Paulo')::date > prazo
                     from public.ao_edicoes where ano = p_ano), false);
$$;

create or replace function public.ao_mudar_status(p_ano int, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare eu uuid := auth.uid(); n int;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  if p_status not in ('nao_comecou', 'jogando', 'zerado', 'desistiu') then raise exception 'Status inválido.'; end if;
  if public.ao_fase(p_ano) is distinct from 'encerrado' then
    raise exception 'O status só abre depois da revelação.';
  end if;
  if public.ao_edicao_passada(p_ano) then
    raise exception 'Essa edição já terminou. Só o admin ajusta o status agora.';
  end if;
  update public.ao_pares set status = p_status, status_em = now()
   where ano = p_ano and tirou = eu and jogo is not null;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Você não tem jogo para marcar nesta edição.'; end if;
end;
$$;

-- Adicionar sugestão para alguém (antes de encerrar). Máximo 30 por pessoa.
-- p_prints: até 6 prints já enviados para a SUA pasta em ao-prints (opcional).
drop function if exists public.ao_sugerir(int, uuid, text, text);
create or replace function public.ao_sugerir(
  p_ano int, p_para uuid, p_titulo text, p_nota text, p_prints text[] default '{}')
returns bigint language plpgsql security definer set search_path = public as $$
declare
  eu       uuid := auth.uid();
  v_titulo text := public.ao_limpo(p_titulo);
  v_nota   text := coalesce(public.ao_limpo(p_nota), '');
  v_prints text[] := coalesce(p_prints, '{}');
  pr       text;
  novo     bigint;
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
  if cardinality(v_prints) > 6 then raise exception 'No máximo 6 prints por sugestão.'; end if;
  if cardinality(v_prints) <> (select count(distinct x) from unnest(v_prints) x) then
    raise exception 'Print repetido.';
  end if;
  foreach pr in array v_prints loop
    if pr !~ ('^' || p_ano || '/' || eu || '/[a-z0-9-]{8,64}\.(webp|jpg)$')
       or not exists (select 1 from storage.objects where bucket_id = 'ao-prints' and name = pr)
       or exists (select 1 from public.ao_sugestoes where pr = any(prints)) then
      raise exception 'Print inválido. Envie de novo.';
    end if;
  end loop;
  if (select count(*) from public.ao_sugestoes
       where ano = p_ano and autor = eu and para = p_para) >= 30 then
    raise exception 'Limite de 30 sugestões por pessoa.';
  end if;
  insert into public.ao_sugestoes (ano, autor, para, titulo, nota, prints)
  values (p_ano, eu, p_para, v_titulo, v_nota, v_prints) returning id into novo;
  return novo;
end;
$$;

-- Editar uma sugestão SUA (antes de encerrar): nome, comentário e, se mandar p_prints, os prints.
-- p_prints = null mantém os prints como estão; uma lista substitui (até 6, todos da sua pasta).
drop function if exists public.ao_editar_sugestao(bigint, text, text);
create or replace function public.ao_editar_sugestao(
  p_id bigint, p_titulo text, p_nota text, p_prints text[] default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  eu       uuid := auth.uid();
  v_titulo text := public.ao_limpo(p_titulo);
  v_nota   text := coalesce(public.ao_limpo(p_nota), '');
  v_ano    int;
  pr       text;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  select s.ano into v_ano from public.ao_sugestoes s
   where s.id = p_id and s.autor = eu and public.ao_fase(s.ano) in ('inscricao', 'sorteado');
  if v_ano is null then raise exception 'Não deu para editar essa sugestão.'; end if;
  if v_titulo is null or char_length(v_titulo) > 120 then
    raise exception 'O nome do jogo precisa ter de 1 a 120 caracteres.';
  end if;
  if char_length(v_nota) > 300 then raise exception 'Comentário grande demais.'; end if;
  if p_prints is not null then
    if cardinality(p_prints) > 6 then raise exception 'No máximo 6 prints por sugestão.'; end if;
    if cardinality(p_prints) <> (select count(distinct x) from unnest(p_prints) x) then
      raise exception 'Print repetido.';
    end if;
    foreach pr in array p_prints loop
      if pr !~ ('^' || v_ano || '/' || eu || '/[a-z0-9-]{8,64}\.(webp|jpg)$')
         or not exists (select 1 from storage.objects where bucket_id = 'ao-prints' and name = pr)
         or exists (select 1 from public.ao_sugestoes where id <> p_id and pr = any(prints)) then
        raise exception 'Print inválido. Envie de novo.';
      end if;
    end loop;
  end if;
  update public.ao_sugestoes
     set titulo = v_titulo, nota = v_nota, prints = coalesce(p_prints, prints)
   where id = p_id;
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
  perform 1 from public.ao_edicoes where ano = p_ano for share;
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
  -- trava a edição ANTES de conferir: dois cliques ao mesmo tempo não sorteiam duas vezes,
  -- e ninguém entra ou sai no meio do sorteio
  perform 1 from public.ao_edicoes where ano = p_ano for update;
  if public.ao_fase(p_ano) is distinct from 'inscricao' then
    raise exception 'O sorteio só roda na fase de inscrição.';
  end if;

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
  if to_regclass('public.ao_trocas_previas') is not null then
    execute 'delete from public.ao_trocas_previas where ano = $1' using p_ano;
  end if;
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
  if to_regclass('public.ao_trocas_previas') is not null then
    execute 'delete from public.ao_trocas_previas where ano = $1' using p_ano;
  end if;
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

-- Admin ajusta o status de quem recebeu o jogo (qualquer edição já encerrada)
create or replace function public.ao_admin_status(p_ano int, p_recebeu uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if p_status not in ('nao_comecou', 'jogando', 'zerado', 'desistiu', 'atrasado') then raise exception 'Status inválido.'; end if;
  if public.ao_fase(p_ano) is distinct from 'encerrado' then
    raise exception 'Só dá para ajustar edições já reveladas.';
  end if;
  update public.ao_pares set status = p_status, status_em = now()
   where ano = p_ano and tirou = p_recebeu and jogo is not null;
  if not found then raise exception 'Essa pessoa não tem jogo nessa edição.'; end if;
end;
$$;

-- Cronograma: datas de inscrição, sorteio e escolha + prazo para zerar.
-- Data vazia (null) = sem prazo. As de inscrição e escolha valem no banco:
-- passou do horário, ninguém entra nem escolhe mais. A do sorteio é só aviso.
create or replace function public.ao_definir_datas(
  p_ano int, p_inscricao_ate timestamptz, p_sorteio_em timestamptz,
  p_escolha_ate timestamptz, p_prazo date)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if p_prazo is null then raise exception 'O prazo para zerar é obrigatório.'; end if;
  update public.ao_edicoes
     set inscricao_ate = p_inscricao_ate, sorteio_em = p_sorteio_em,
         escolha_ate = p_escolha_ate, prazo = p_prazo
   where ano = p_ano;
  if not found then raise exception 'Essa edição não existe.'; end if;
end;
$$;

-- Funções: ninguém anônimo chama; logado chama (cada uma confere o resto)
revoke execute on function
  public.ao_salvar_inscricao(int, text, text, text), public.ao_sair(int),
  public.ao_escolher_jogo(int, text, text, text, text[]), public.ao_mudar_status(int, text),
  public.ao_sugerir(int, uuid, text, text, text[]), public.ao_apagar_sugestao(bigint),
  public.ao_editar_sugestao(bigint, text, text, text[]),
  public.ao_contagem(int), public.ao_criar_edicao(int, date),
  public.ao_remover_participante(int, uuid), public.ao_sortear(int),
  public.ao_desfazer_sorteio(int), public.ao_encerrar(int, boolean),
  public.ao_definir_datas(int, timestamptz, timestamptz, timestamptz, date),
  public.ao_inscricao_aberta(int), public.ao_escolha_aberta(int),
  public.ao_edicao_passada(int), public.ao_admin_status(int, uuid, text)
  from public, anon;
grant execute on function
  public.ao_salvar_inscricao(int, text, text, text), public.ao_sair(int),
  public.ao_escolher_jogo(int, text, text, text, text[]), public.ao_mudar_status(int, text),
  public.ao_sugerir(int, uuid, text, text, text[]), public.ao_apagar_sugestao(bigint),
  public.ao_editar_sugestao(bigint, text, text, text[]),
  public.ao_contagem(int), public.ao_criar_edicao(int, date),
  public.ao_remover_participante(int, uuid), public.ao_sortear(int),
  public.ao_desfazer_sorteio(int), public.ao_encerrar(int, boolean),
  public.ao_definir_datas(int, timestamptz, timestamptz, timestamptz, date),
  public.ao_inscricao_aberta(int), public.ao_escolha_aberta(int),
  public.ao_edicao_passada(int), public.ao_admin_status(int, uuid, text)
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
     and (((public.ao_escolha_aberta(v_ano) or public.ao_troca_previa_aberta(v_ano, eu))
           and exists (select 1 from public.ao_pares p where p.ano = v_ano and p.quem = eu and p.jogo is null))
          or public.ao_reescolha(v_ano, eu) is not null)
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
     and not exists (select 1 from public.ao_pares where capa = nome or capa_antiga = nome or capa_previa = nome);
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
-- 6a) Prints das sugestões (Storage)
--   Pasta privada "ao-prints". Caminho: <ano>/<seu id>/<nome aleatório>.webp
--   Seguem a mesma regra das sugestões: só quem enviou vê até a revelação.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ao-prints', 'ao-prints', false, 1572864, array['image/webp', 'image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.ao_pode_enviar_print(nome text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  eu    uuid := auth.uid();
  v_ano int  := public.ao_ano_do_arquivo(nome);
begin
  return eu is not null and v_ano is not null
     and nome ~ ('^' || v_ano || '/' || eu || '/[a-z0-9-]{8,64}\.(webp|jpg)$')
     and public.ao_fase(v_ano) in ('inscricao', 'sorteado')
     and public.ao_participa(v_ano, eu)
     and (select count(*) from storage.objects o
           where o.bucket_id = 'ao-prints' and o.name like v_ano || '/' || eu || '/%') < 60;
end;
$$;

create or replace function public.ao_pode_ver_print(nome text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  eu    uuid := auth.uid();
  v_ano int  := public.ao_ano_do_arquivo(nome);
begin
  return eu is not null and v_ano is not null
     and (split_part(nome, '/', 2) = eu::text or public.ao_fase(v_ano) = 'encerrado');
end;
$$;

-- apaga só os seus e só se não estão numa sugestão (ou se a edição não encerrou)
create or replace function public.ao_pode_apagar_print(nome text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare eu uuid := auth.uid();
begin
  return eu is not null
     and split_part(nome, '/', 2) = eu::text
     and public.ao_fase(public.ao_ano_do_arquivo(nome)) is distinct from 'encerrado'
     and not exists (select 1 from public.ao_sugestoes where nome = any(prints))
     and not exists (select 1 from public.ao_pares where capa = nome or nome = any(prints));
end;
$$;

revoke execute on function public.ao_pode_enviar_print(text), public.ao_pode_ver_print(text),
  public.ao_pode_apagar_print(text) from public, anon;
grant execute on function public.ao_pode_enviar_print(text), public.ao_pode_ver_print(text),
  public.ao_pode_apagar_print(text) to authenticated;

drop policy if exists "ao prints envia" on storage.objects;
drop policy if exists "ao prints ve"    on storage.objects;
drop policy if exists "ao prints apaga" on storage.objects;

create policy "ao prints envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'ao-prints' and public.ao_pode_enviar_print(name));
create policy "ao prints ve" on storage.objects for select to authenticated
  using (bucket_id = 'ao-prints' and public.ao_pode_ver_print(name));
create policy "ao prints apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'ao-prints' and public.ao_pode_apagar_print(name));

-- ---------------------------------------------------------------------
-- 6b) Atualização ao vivo
--   Toda vez que alguém escolhe o jogo ou muda o status, a edição ganha
--   uma "versão" nova e a contagem pública de quem já escolheu. Como a
--   edição é pública e está no tempo real, todo mundo com o site aberto
--   é avisado na hora, sem o aviso dizer QUEM mudou nem O QUÊ.
-- ---------------------------------------------------------------------
alter table public.ao_pares drop constraint if exists ao_pares_status_check;
alter table public.ao_pares add constraint ao_pares_status_check
  check (status in ('nao_comecou', 'jogando', 'zerado', 'desistiu', 'atrasado'));

alter table public.ao_edicoes add column if not exists escolheram int not null default 0;
alter table public.ao_edicoes add column if not exists versao bigint not null default 0;

create or replace function public.ao_avisar_mudanca() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_ano int;
begin
  v_ano := case when tg_op = 'DELETE' then old.ano else new.ano end;
  update public.ao_edicoes
     set versao = versao + 1,
         escolheram = (select count(*) from public.ao_pares where ano = v_ano and jogo is not null)
   where ano = v_ano;
  return null;
end;
$$;
revoke execute on function public.ao_avisar_mudanca() from public, anon, authenticated;

drop trigger if exists ao_pares_avisa on public.ao_pares;
create trigger ao_pares_avisa
  after insert or update or delete on public.ao_pares
  for each row execute function public.ao_avisar_mudanca();

update public.ao_edicoes e
   set escolheram = (select count(*) from public.ao_pares p where p.ano = e.ano and p.jogo is not null);

-- ---------------------------------------------------------------------
-- 6c) Quem está online (igual ao Awards)
--   Cada pessoa logada avisa a cada 30 s em qual página está.
--   Só o admin LÊ a lista; cada pessoa só grava a própria linha.
-- ---------------------------------------------------------------------
create table if not exists public.online (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  pagina   text not null default '',
  visto_em timestamptz not null default now()
);

-- o horário é sempre o do banco (ninguém finge estar online) e a página tem tamanho limitado
create or replace function public.online_carimbo()
returns trigger language plpgsql set search_path = public as $$
begin
  new.visto_em := now();
  new.pagina := left(coalesce(new.pagina, ''), 80);
  return new;
end;
$$;
drop trigger if exists online_carimbo on public.online;
create trigger online_carimbo before insert or update on public.online
  for each row execute function public.online_carimbo();

alter table public.online enable row level security;
drop policy if exists "admin ve online"      on public.online;
drop policy if exists "ve a propria linha"   on public.online;
drop policy if exists "avisa que esta on"    on public.online;
drop policy if exists "atualiza que esta on" on public.online;
create policy "admin ve online"      on public.online for select to authenticated using (public.eh_admin());
create policy "ve a propria linha"   on public.online for select to authenticated using (auth.uid() = user_id);
create policy "avisa que esta on"    on public.online for insert to authenticated with check (auth.uid() = user_id);
create policy "atualiza que esta on" on public.online for update to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

revoke all on public.online from anon, authenticated;
grant select, insert, update on public.online to authenticated;

-- ---------------------------------------------------------------------
-- 6d) Edições antigas (antes do site): 2024 e 2025
--   Montadas a partir dos prints. Qualquer um vê; só o admin edita
--   (status, jogo e quem escolheu). Fotos e capas ficam em img/historico/.
--   Rodar o setup de novo NÃO desfaz o que você editou.
-- ---------------------------------------------------------------------
create table if not exists public.ao_historico (
  ano      int  not null check (ano between 2000 and 2100),
  ordem    int  not null,
  nome     text not null check (char_length(nome) between 1 and 40),
  usuario  text not null default '' check (char_length(usuario) <= 40),
  avatar   text not null default '',
  escolheu text not null default '' check (char_length(escolheu) <= 40),
  jogo     text not null check (char_length(jogo) between 1 and 120),
  capa     text not null default '',
  status   text not null default 'nao_comecou'
           check (status in ('nao_comecou', 'jogando', 'zerado', 'desistiu', 'atrasado')),
  primary key (ano, ordem)
);

insert into public.ao_historico (ano, ordem, nome, usuario, avatar, escolheu, jogo, capa, status) values
  (2024, 1, 'Alazard',          'vampiribeck', 'img/historico/2024-alazard-avatar.webp',   'Unundark',         'Naruto Shippuden: Ultimate Ninja Storm 4', 'img/historico/2024-alazard-capa.webp',   'zerado'),
  (2024, 2, 'Lironai',          'bern_rezz',   'img/historico/2024-lironai-avatar.webp',   'Alazard',          'Elden Ring',                               'img/historico/2024-lironai-capa.webp',   'zerado'),
  (2024, 3, 'ArthasEx',         'arthasex',    'img/historico/2024-arthasex-avatar.webp',  'Lironai',          'Fear & Hunger',                            'img/historico/2024-arthasex-capa.webp',  'atrasado'),
  (2024, 4, 'robs',             'arakinator',  'img/historico/2024-robs-avatar.webp',      'ArthasEx',         'Projekt: Passion',                         'img/historico/2024-robs-capa.webp',      'zerado'),
  (2024, 5, 'Kamurakun',        'kamurakun',   'img/historico/2024-kamurakun-avatar.webp', 'robs',             'Inscryption',                              'img/historico/2024-kamurakun-capa.webp', 'zerado'),
  (2024, 6, 'Unundark',         'unundark',    'img/historico/2024-unundark-avatar.webp',  'Kamurakun',        'Far Cry',                                  'img/historico/2024-unundark-capa.webp',  'nao_comecou'),
  (2025, 1, 'Alazard',          'vampiribeck', 'img/historico/2025-alazard-avatar.webp',   'ArthasEx',                 'Hollow Knight: Silksong',                  'img/historico/2025-alazard-capa.webp',   'nao_comecou'),
  (2025, 2, 'O dragão de Diex', 'bern_rezz',   'img/historico/2025-dragao-avatar.webp',    'robs',             'Judgment',                                 'img/historico/2025-dragao-capa.webp',    'nao_comecou'),
  (2025, 3, 'ArthasEx',         'arthasex',    'img/historico/2025-arthasex-avatar.webp',  'Kamurakun',                 'Kingdom Come: Deliverance',                'img/historico/2025-arthasex-capa.webp',  'nao_comecou'),
  (2025, 4, 'robs',             'arakinator',  'img/historico/2025-robs-avatar.webp',      'Alazard',                 'Forza Horizon 4: LEGO Speed Champions',    'img/historico/2025-robs-capa.webp',      'nao_comecou'),
  (2025, 5, 'Kamurakun',        'kamurakun',   'img/historico/2025-kamurakun-avatar.webp', 'Fran_',            'Castle Crashers',                          'img/historico/2025-kamurakun-capa.webp', 'nao_comecou'),
  (2025, 6, 'Fran_',            'frantutu',    'img/historico/2025-fran-avatar.webp',      'O dragão de Diex', 'Yakuza 0',                                 'img/historico/2025-fran-capa.webp',      'nao_comecou')
on conflict (ano, ordem) do nothing;

alter table public.ao_historico enable row level security;
drop policy if exists "historico visivel"     on public.ao_historico;
drop policy if exists "admin edita historico" on public.ao_historico;
create policy "historico visivel"     on public.ao_historico for select using (true);
create policy "admin edita historico" on public.ao_historico for update to authenticated
  using (public.eh_admin()) with check (public.eh_admin());

revoke all on public.ao_historico from anon, authenticated;
grant select on public.ao_historico to anon, authenticated;
grant update (escolheu, jogo, status) on public.ao_historico to authenticated;

-- ---------------------------------------------------------------------
-- 6e) Endurecimento: funções internas só para quem está logado
-- ---------------------------------------------------------------------
revoke execute on function public.ao_fase(int), public.ao_participa(int, uuid) from public, anon;
grant execute on function public.ao_fase(int), public.ao_participa(int, uuid) to authenticated;
revoke execute on function public.preencher_perfil_do_discord() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 6f) Entrada atrasada (depois do sorteio): a pessoa pede, o admin aprova
--   e ela é ENCAIXADA na corrente sem refazer o sorteio:
--     ... → X → Y → ...   vira   ... → X → Novo → Y → ...
--   X é sorteado ao acaso entre quem ainda NÃO escolheu o jogo, então
--   nenhum jogo confirmado se perde. A função não devolve nada: nem o
--   admin fica sabendo quem foi mexido. Só X percebe (o aviso aparece pra ele).
-- ---------------------------------------------------------------------
create table if not exists public.ao_pedidos (
  ano         int  not null references public.ao_edicoes(ano) on delete cascade,
  user_id     uuid not null references public.perfis(id) on delete cascade,
  plataformas text not null default '' check (char_length(plataformas) <= 200),
  gosta       text not null default '' check (char_length(gosta) <= 400),
  evita       text not null default '' check (char_length(evita) <= 400),
  pedido_em   timestamptz not null default now(),
  primary key (ano, user_id)
);
alter table public.ao_pedidos enable row level security;
drop policy if exists "pedido proprio ou admin" on public.ao_pedidos;
create policy "pedido proprio ou admin" on public.ao_pedidos
  for select to authenticated using (user_id = auth.uid() or public.eh_admin());
revoke all on public.ao_pedidos from anon, authenticated;
grant select on public.ao_pedidos to authenticated;

-- quando o amigo oculto de alguém mudou por causa de um encaixe
alter table public.ao_pares add column if not exists trocado_em timestamptz;

create or replace function public.ao_pedir_entrada(
  p_ano int, p_plataformas text, p_gosta text, p_evita text)
returns void language plpgsql security definer set search_path = public as $$
declare eu uuid := auth.uid();
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  perform 1 from public.ao_edicoes where ano = p_ano for share;
  if public.ao_fase(p_ano) is distinct from 'sorteado' then
    raise exception 'Agora não dá para pedir para entrar.';
  end if;
  if public.ao_participa(p_ano, eu) then raise exception 'Você já está participando.'; end if;
  if not exists (select 1 from public.perfis where id = eu) then
    raise exception 'Seu perfil ainda não foi criado. Recarregue a página.';
  end if;
  if char_length(coalesce(p_plataformas, '')) > 200
     or char_length(coalesce(p_gosta, '')) > 400
     or char_length(coalesce(p_evita, '')) > 400 then
    raise exception 'Texto grande demais.';
  end if;
  insert into public.ao_pedidos (ano, user_id, plataformas, gosta, evita)
  values (p_ano, eu, coalesce(public.ao_limpo(p_plataformas), ''),
          coalesce(public.ao_limpo(p_gosta), ''), coalesce(public.ao_limpo(p_evita), ''))
  on conflict (ano, user_id) do update
     set plataformas = excluded.plataformas, gosta = excluded.gosta, evita = excluded.evita;
  -- avisa os sites abertos (o admin vê o pedido na hora)
  update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
end;
$$;

create or replace function public.ao_cancelar_pedido(p_ano int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Entre com o Discord primeiro.'; end if;
  delete from public.ao_pedidos where ano = p_ano and user_id = auth.uid();
  update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
end;
$$;

create or replace function public.ao_recusar_pedido(p_ano int, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  delete from public.ao_pedidos where ano = p_ano and user_id = p_user;
  update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
end;
$$;

create or replace function public.ao_encaixar(p_ano int, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  ped public.ao_pedidos;
  x   public.ao_pares;
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  -- trava a edição: dois encaixes ao mesmo tempo não pegam o mesmo elo
  perform 1 from public.ao_edicoes where ano = p_ano for update;
  if public.ao_fase(p_ano) is distinct from 'sorteado' then
    raise exception 'Só dá para encaixar depois do sorteio e antes da revelação.';
  end if;
  select * into ped from public.ao_pedidos where ano = p_ano and user_id = p_user;
  if not found then raise exception 'Esse pedido não existe mais.'; end if;
  if public.ao_participa(p_ano, p_user) then raise exception 'Essa pessoa já participa.'; end if;

  -- elo sorteado ao acaso entre quem ainda não escolheu o jogo
  select * into x from public.ao_pares
   where ano = p_ano and jogo is null
     and not exists (select 1 from public.ao_trocas_previas t
                      where t.ano = p_ano and t.quem = ao_pares.quem and t.status = 'aprovada')
   order by random() limit 1
   for update;
  if not found then
    raise exception 'Todo mundo já escolheu o jogo: não tem onde encaixar sem desfazer uma escolha.';
  end if;

  insert into public.ao_participantes (ano, user_id, plataformas, gosta, evita)
  values (p_ano, p_user, ped.plataformas, ped.gosta, ped.evita);
  -- abre espaço na ordem da revelação logo depois de X
  update public.ao_pares set ordem = ordem + 1 where ano = p_ano and ordem > x.ordem;
  -- X passa a ter tirado o novo; o novo fica com quem era de X
  update public.ao_pares set tirou = p_user, trocado_em = now()
   where ano = p_ano and quem = x.quem;
  insert into public.ao_pares (ano, quem, tirou, ordem)
  values (p_ano, p_user, x.tirou, x.ordem + 1);
  delete from public.ao_pedidos where ano = p_ano and user_id = p_user;
end;
$$;

revoke execute on function public.ao_pedir_entrada(int, text, text, text), public.ao_cancelar_pedido(int),
  public.ao_recusar_pedido(int, uuid), public.ao_encaixar(int, uuid) from public, anon;
grant execute on function public.ao_pedir_entrada(int, text, text, text), public.ao_cancelar_pedido(int),
  public.ao_recusar_pedido(int, uuid), public.ao_encaixar(int, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 6g) Ajuda para quem escolhe: jogos que a pessoa já zerou
-- ---------------------------------------------------------------------
alter table public.ao_participantes add column if not exists zerados text not null default '';
-- o campo "no que roda" saiu: remove a coluna e a função antiga (se já tinham sido criadas)
alter table public.ao_participantes drop column if exists maquina;
drop function if exists public.ao_salvar_extras(int, text, text);
do $$ begin
  alter table public.ao_participantes add constraint ao_participantes_zerados_tam
    check (char_length(zerados) <= 500);
exception when duplicate_object then null; end $$;

create or replace function public.ao_salvar_extras(p_ano int, p_zerados text)
returns void language plpgsql security definer set search_path = public as $$
declare eu uuid := auth.uid(); n int;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  if public.ao_fase(p_ano) not in ('inscricao', 'sorteado') then
    raise exception 'Depois da revelação não dá mais para mudar.';
  end if;
  if char_length(coalesce(p_zerados, '')) > 500 then raise exception 'Texto grande demais.'; end if;
  update public.ao_participantes
     set zerados = coalesce(public.ao_limpo(p_zerados), '')
   where ano = p_ano and user_id = eu;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Você não está participando desta edição.'; end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 6h) Troca do jogo depois da revelação ("já zerei" / "não roda")
--   1. quem RECEBEU pede em até 7 dias depois da revelação (uma vez só)
--   2. o admin aprova ou recusa
--   3. aprovada: quem DEU escolhe outro jogo em até 7 dias
--   4. plano B: passou o prazo sem escolher, quem recebeu escolhe sozinho
--   O jogo antigo fica guardado (jogo_antigo / capa_antiga).
-- ---------------------------------------------------------------------
alter table public.ao_pares add column if not exists troca_status text;
alter table public.ao_pares add column if not exists troca_motivo text;
alter table public.ao_pares add column if not exists troca_texto text not null default '';
alter table public.ao_pares add column if not exists troca_pedida_em timestamptz;
alter table public.ao_pares add column if not exists troca_ate timestamptz;
alter table public.ao_pares add column if not exists jogo_antigo text;
alter table public.ao_pares add column if not exists capa_antiga text;
alter table public.ao_pares add column if not exists capa_antiga_pasta text;
alter table public.ao_pares add column if not exists escolheu_sozinho boolean not null default false;
do $$ begin
  alter table public.ao_pares add constraint ao_pares_troca_ok check (
    (troca_status is null or troca_status in ('pedida', 'aprovada', 'recusada'))
    and (troca_motivo is null or troca_motivo in ('zerado', 'nao_roda', 'outro'))
    and char_length(troca_texto) <= 300);
exception when duplicate_object then null; end $$;

-- Quem pode escolher de novo agora: 'deu' (quem deu o presente, no prazo da troca),
-- 'recebeu' (plano B, depois do prazo) ou null
create or replace function public.ao_reescolha(p_ano int, p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
           when p.quem = p_user and now() < p.troca_ate then 'deu'
           when p.tirou = p_user and now() >= p.troca_ate then 'recebeu'
         end
    from public.ao_pares p
   where p.ano = p_ano and p.troca_status = 'aprovada' and p.jogo is null
     and (p.quem = p_user or p.tirou = p_user)
     and public.ao_fase(p_ano) = 'encerrado'
     and not public.ao_edicao_passada(p_ano)
   order by (p.quem = p_user) desc
   limit 1;
$$;

create or replace function public.ao_pedir_troca(p_ano int, p_motivo text, p_texto text)
returns void language plpgsql security definer set search_path = public as $$
declare eu uuid := auth.uid(); e public.ao_edicoes; n int;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  select * into e from public.ao_edicoes where ano = p_ano;
  if e.fase is distinct from 'encerrado' then raise exception 'A troca só abre depois da revelação.'; end if;
  if now() > e.encerrado_em + interval '7 days' then
    raise exception 'O prazo para pedir troca (7 dias depois da revelação) acabou.';
  end if;
  if p_motivo not in ('zerado', 'nao_roda', 'outro') then raise exception 'Motivo inválido.'; end if;
  if char_length(coalesce(p_texto, '')) > 300 then raise exception 'Texto grande demais.'; end if;
  if p_motivo = 'outro' and public.ao_limpo(p_texto) is null then
    raise exception 'Conte o motivo da troca.';
  end if;
  update public.ao_pares
     set troca_status = 'pedida', troca_motivo = p_motivo,
         troca_texto = coalesce(public.ao_limpo(p_texto), ''), troca_pedida_em = now()
   where ano = p_ano and tirou = eu and jogo is not null and troca_status is null;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Não dá para pedir troca (já pediu antes ou não tem jogo).'; end if;
  update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
end;
$$;

create or replace function public.ao_cancelar_troca(p_ano int)
returns void language plpgsql security definer set search_path = public as $$
declare eu uuid := auth.uid(); n int;
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  update public.ao_pares
     set troca_status = null, troca_motivo = null, troca_texto = '', troca_pedida_em = null
   where ano = p_ano and tirou = eu and troca_status = 'pedida';
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Não há pedido de troca para cancelar.'; end if;
  update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
end;
$$;

create or replace function public.ao_decidir_troca(p_ano int, p_tirou uuid, p_aprovar boolean)
returns void language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if public.ao_fase(p_ano) is distinct from 'encerrado' then raise exception 'Só depois da revelação.'; end if;
  if p_aprovar then
    update public.ao_pares
       set troca_status = 'aprovada', troca_ate = now() + interval '7 days',
           jogo_antigo = jogo, capa_antiga = capa, capa_antiga_pasta = capa_pasta,
           jogo = null, capa = null, capa_pasta = 'ao-capas', nota = '', prints = '{}',
           escolhido_em = null, status = 'nao_comecou', status_em = now()
     where ano = p_ano and tirou = p_tirou and troca_status = 'pedida';
  else
    update public.ao_pares set troca_status = 'recusada'
     where ano = p_ano and tirou = p_tirou and troca_status = 'pedida';
  end if;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Esse pedido de troca não existe mais.'; end if;
  update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
end;
$$;

revoke execute on function public.ao_salvar_extras(int, text), public.ao_reescolha(int, uuid),
  public.ao_pedir_troca(int, text, text), public.ao_cancelar_troca(int),
  public.ao_decidir_troca(int, uuid, boolean) from public, anon;
grant execute on function public.ao_salvar_extras(int, text), public.ao_reescolha(int, uuid),
  public.ao_pedir_troca(int, text, text), public.ao_cancelar_troca(int),
  public.ao_decidir_troca(int, uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- 6i) Troca ANTES da revelação (quem deu o presente pede para trocar)
--   O admin aprova vendo só QUEM pediu e o motivo: nem o jogo nem quem
--   a pessoa tirou (a tabela de pedidos não guarda nada disso).
--   Uma troca por pessoa. Aprovada: escolhe de novo até o fim da escolha,
--   ou até 48h depois da aprovação se o prazo já estiver perto/passado.
-- ---------------------------------------------------------------------
create table if not exists public.ao_trocas_previas (
  ano         int  not null references public.ao_edicoes(ano) on delete cascade,
  quem        uuid not null references public.perfis(id) on delete cascade,
  motivo      text not null check (motivo in ('zerado', 'nao_roda')),
  status      text not null default 'pedida' check (status in ('pedida', 'aprovada', 'recusada')),
  pedido_em   timestamptz not null default now(),
  decidido_em timestamptz,
  ate         timestamptz,
  primary key (ano, quem)
);
alter table public.ao_trocas_previas enable row level security;
drop policy if exists "troca previa propria ou admin" on public.ao_trocas_previas;
create policy "troca previa propria ou admin" on public.ao_trocas_previas
  for select to authenticated using (quem = auth.uid() or public.eh_admin());
revoke all on public.ao_trocas_previas from anon, authenticated;
grant select on public.ao_trocas_previas to authenticated;

-- jogo que foi trocado antes da revelação (aparece depois de revelar)
alter table public.ao_pares add column if not exists jogo_previo text;
alter table public.ao_pares add column if not exists capa_previa text;
alter table public.ao_pares add column if not exists capa_previa_pasta text;

create or replace function public.ao_troca_previa_aberta(p_ano int, p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select t.status = 'aprovada' and (t.ate is null or now() < t.ate)
                     from public.ao_trocas_previas t
                    where t.ano = p_ano and t.quem = p_user), false)
     and public.ao_fase(p_ano) = 'sorteado';
$$;

create or replace function public.ao_pedir_troca_previa(p_ano int, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare eu uuid := auth.uid();
begin
  if eu is null then raise exception 'Entre com o Discord primeiro.'; end if;
  perform 1 from public.ao_edicoes where ano = p_ano for share;
  if public.ao_fase(p_ano) is distinct from 'sorteado' then
    raise exception 'Só dá para pedir troca antes da revelação.';
  end if;
  if p_motivo not in ('zerado', 'nao_roda') then raise exception 'Motivo inválido.'; end if;
  if not exists (select 1 from public.ao_pares where ano = p_ano and quem = eu and jogo is not null) then
    raise exception 'Você ainda não escolheu o jogo.';
  end if;
  if exists (select 1 from public.ao_trocas_previas where ano = p_ano and quem = eu) then
    raise exception 'Você já usou o seu pedido de troca.';
  end if;
  insert into public.ao_trocas_previas (ano, quem, motivo) values (p_ano, eu, p_motivo);
  update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
end;
$$;

create or replace function public.ao_cancelar_troca_previa(p_ano int)
returns void language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if auth.uid() is null then raise exception 'Entre com o Discord primeiro.'; end if;
  delete from public.ao_trocas_previas where ano = p_ano and quem = auth.uid() and status = 'pedida';
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Não há pedido de troca para cancelar.'; end if;
  update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
end;
$$;

create or replace function public.ao_decidir_troca_previa(p_ano int, p_quem uuid, p_aprovar boolean)
returns void language plpgsql security definer set search_path = public as $$
declare e public.ao_edicoes; v_ate timestamptz; n int;
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  select * into e from public.ao_edicoes where ano = p_ano for update;
  if e.fase is distinct from 'sorteado' then raise exception 'Só antes da revelação.'; end if;
  if not exists (select 1 from public.ao_trocas_previas where ano = p_ano and quem = p_quem and status = 'pedida') then
    raise exception 'Esse pedido de troca não existe mais.';
  end if;
  if not p_aprovar then
    update public.ao_trocas_previas set status = 'recusada', decidido_em = now()
     where ano = p_ano and quem = p_quem;
  else
    -- prazo para escolher de novo: o da edição, mas nunca menos que 48h a partir de agora
    v_ate := case when e.escolha_ate is null then null
                  else greatest(e.escolha_ate, now() + interval '48 hours') end;
    update public.ao_pares
       set jogo_previo = jogo, capa_previa = capa, capa_previa_pasta = capa_pasta,
           jogo = null, capa = null, capa_pasta = 'ao-capas', nota = '', prints = '{}', escolhido_em = null
     where ano = p_ano and quem = p_quem and jogo is not null;
    get diagnostics n = row_count;
    if n = 0 then raise exception 'Essa pessoa não tem jogo escolhido.'; end if;
    update public.ao_trocas_previas set status = 'aprovada', decidido_em = now(), ate = v_ate
     where ano = p_ano and quem = p_quem;
  end if;
  update public.ao_edicoes set versao = versao + 1 where ano = p_ano;
end;
$$;

revoke execute on function public.ao_troca_previa_aberta(int, uuid), public.ao_pedir_troca_previa(int, text),
  public.ao_cancelar_troca_previa(int), public.ao_decidir_troca_previa(int, uuid, boolean) from public, anon;
grant execute on function public.ao_troca_previa_aberta(int, uuid), public.ao_pedir_troca_previa(int, text),
  public.ao_cancelar_troca_previa(int), public.ao_decidir_troca_previa(int, uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- 6j) Mostrar quem ainda falta escolher (o admin liga quando o prazo apertar)
--   Só diz QUEM não escolheu: nunca quem a pessoa tirou nem o jogo.
--   Desligado (o padrão), ninguém vê a lista, nem o admin.
-- ---------------------------------------------------------------------
alter table public.ao_edicoes add column if not exists mostrar_pendentes boolean not null default false;

create or replace function public.ao_pendentes(p_ano int) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
           'mostrar', e.mostrar_pendentes and e.fase = 'sorteado',
           'pessoas', case when e.mostrar_pendentes and e.fase = 'sorteado' then
             coalesce((select jsonb_agg(p.quem order by pf.nick)
                         from public.ao_pares p left join public.perfis pf on pf.id = p.quem
                        where p.ano = p_ano and p.jogo is null), '[]'::jsonb)
           end)
    from public.ao_edicoes e
   where e.ano = p_ano and auth.uid() is not null;
$$;

create or replace function public.ao_mostrar_pendentes(p_ano int, p_mostrar boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if public.ao_fase(p_ano) is distinct from 'sorteado' then
    raise exception 'Só durante a escolha dos jogos.';
  end if;
  update public.ao_edicoes set mostrar_pendentes = p_mostrar, versao = versao + 1 where ano = p_ano;
end;
$$;

revoke execute on function public.ao_pendentes(int), public.ao_mostrar_pendentes(int, boolean) from public, anon;
grant execute on function public.ao_pendentes(int), public.ao_mostrar_pendentes(int, boolean) to authenticated;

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
  (select count(*) from storage.buckets where id in ('ao-capas', 'ao-prints') and not public) as pastas_privadas,
  (select count(*) from pg_trigger where tgname = 'ao_pares_avisa') as atualizacao_ao_vivo,
  (select count(*) from pg_policies where tablename = 'online') as regras_online,
  (select count(*) from public.ao_historico) as edicoes_antigas_linhas;
