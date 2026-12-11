-- =====================================================================
--  Amigo Oculto DiEx: avisos no Discord (webhook no vault: ao_discord_webhook)
-- =====================================================================

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

-- schema privado: não aparece na API do site e ninguém de fora consegue chamar
create schema if not exists ao_bot;
revoke all on schema ao_bot from public;
do $$ begin
  revoke all on schema ao_bot from anon, authenticated;
exception when undefined_object then null; end $$;

create table if not exists ao_bot.ajustes (
  id            int primary key default 1 check (id = 1),
  site          text not null,
  ligado        boolean not null default true,
  avisar_status boolean not null default true
);
insert into ao_bot.ajustes (id, site)
values (1, 'https://lucascardosoex.github.io/amigo-oculto-diex/')
on conflict (id) do update set site = excluded.site;

-- avisos já enviados (para não repetir)
create table if not exists ao_bot.enviados (
  chave text primary key,
  em    timestamptz not null default now()
);

-- RLS ligado e sem regras: ninguém de fora lê nada (as funções do bot rodam como dono)
alter table ao_bot.ajustes add column if not exists supabase_url text;
update ao_bot.ajustes set supabase_url = 'https://rydvehgbtjnfbrxffamu.supabase.co'
 where supabase_url is null;

alter table ao_bot.ajustes  enable row level security;
alter table ao_bot.enviados enable row level security;

-- ---------------------------------------------------------------------
--  Ajudantes
-- ---------------------------------------------------------------------
create or replace function ao_bot.nick(p uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select nick from public.perfis where id = p), 'Alguém');
$$;

-- "12/12 às 20h" (horário de Brasília)
create or replace function ao_bot.quando(t timestamptz) returns text
language sql immutable set search_path = public as $$
  select case when t is null then null else
    to_char(t at time zone 'America/Sao_Paulo', 'DD/MM') || ' às ' ||
    to_char(t at time zone 'America/Sao_Paulo', 'FMHH24') || 'h' ||
    case when extract(minute from t at time zone 'America/Sao_Paulo') = 0 then ''
         else to_char(t at time zone 'America/Sao_Paulo', 'MI') end end;
$$;

-- marca um aviso como enviado; devolve false se já tinha sido
create or replace function ao_bot.primeira_vez(k text) returns boolean
language plpgsql security definer set search_path = ao_bot as $$
begin
  insert into ao_bot.enviados (chave) values (k) on conflict do nothing;
  return found;
end $$;

-- O resultado só vai para o Discord quando o admin aperta o botão (depois da
-- revelação na call). Até lá, nenhum aviso cita jogos daquela edição.
create or replace function ao_bot.resultado_postado(p_ano int) returns boolean
language sql stable security definer set search_path = ao_bot as $$
  select exists (select 1 from ao_bot.enviados where chave = 'resultado-' || p_ano);
$$;
-- (uma vez só: as edições que já estavam reveladas antes do botão contam como postadas)
do $$ begin
  if ao_bot.primeira_vez('migracao-resultado') then
    insert into ao_bot.enviados (chave)
    select 'resultado-' || ano from public.ao_edicoes where fase = 'encerrado'
    on conflict do nothing;
  end if;
end $$;

-- Edição nova fica em silêncio até o admin anunciar (pode ser teste)
create or replace function ao_bot.anunciada(p_ano int) returns boolean
language sql stable security definer set search_path = ao_bot as $$
  select exists (select 1 from ao_bot.enviados where chave = 'abertura-' || p_ano);
$$;
do $$ begin
  if ao_bot.primeira_vez('migracao-abertura') then
    insert into ao_bot.enviados (chave)
    select 'abertura-' || ano from public.ao_edicoes on conflict do nothing;
  end if;
end $$;

create or replace function ao_bot.embed(titulo text, texto text, cor int, rota text default '')
returns jsonb language plpgsql stable security definer set search_path = ao_bot as $$
declare aj ao_bot.ajustes;
begin
  select * into aj from ao_bot.ajustes where id = 1;
  return jsonb_build_object('embeds', jsonb_build_array(jsonb_build_object(
    'title', left(titulo, 250),
    'url', aj.site || rota,
    'color', cor,
    'description', left(texto, 4000))));
end $$;

-- foto do Discord da pessoa no topo do aviso (só aceita foto do servidor do Discord)
create or replace function ao_bot.com_autor(msg jsonb, p uuid) returns jsonb
language plpgsql stable security definer set search_path = public, ao_bot as $$
declare
  foto text;
begin
  if msg is null then return null; end if;
  select avatar into foto from public.perfis where id = p;
  return jsonb_set(msg, '{embeds,0,author}', jsonb_strip_nulls(jsonb_build_object(
    'name', left(ao_bot.nick(p), 100),
    'icon_url', case when foto like 'https://cdn.discordapp.com/%' then foto end)));
end $$;

-- link público de um arquivo da pasta ao-publico
create or replace function ao_bot.link_publico(caminho text) returns text
language sql stable security definer set search_path = ao_bot as $$
  select supabase_url || '/storage/v1/object/public/ao-publico/' || caminho
    from ao_bot.ajustes where id = 1;
$$;

-- capa publicada (pelo admin, depois da revelação) de quem recebeu o jogo
create or replace function ao_bot.capa_publica(p_ano int, p_tirou uuid) returns text
language sql stable security definer set search_path = public, ao_bot, storage as $$
  -- "<id>-2" é a capa do jogo novo depois de uma troca: tem prioridade
  select ao_bot.link_publico(name) from storage.objects
   where bucket_id = 'ao-publico'
     and (name like p_ano || '/capas/' || p_tirou || '.%' or name like p_ano || '/capas/' || p_tirou || '-2.%')
   order by name like '%-2.%' desc
   limit 1;
$$;

-- ---------------------------------------------------------------------
--  Envia uma mensagem pelo webhook
-- ---------------------------------------------------------------------
create or replace function ao_bot.enviar(corpo jsonb) returns void
language plpgsql security definer set search_path = public, ao_bot, extensions as $$
declare
  url text;
  aj  ao_bot.ajustes;
begin
  if corpo is null then return; end if;
  select * into aj from ao_bot.ajustes where id = 1;
  if aj is null or not aj.ligado then return; end if;
  select decrypted_secret into url from vault.decrypted_secrets
   where name = 'ao_discord_webhook' limit 1;
  if url is null
     or not (url like 'https://discord.com/api/webhooks/%'
          or url like 'https://discordapp.com/api/webhooks/%'
          or url like 'https://ptb.discord.com/api/webhooks/%'
          or url like 'https://canary.discord.com/api/webhooks/%') then
    raise notice 'Webhook do Discord não configurado (veja o topo do discord.sql)';
    return;
  end if;
  perform net.http_post(
    url     := url,
    body    := corpo || jsonb_build_object(
                 'username', 'Amigo Oculto DiEx',
                 'avatar_url', aj.site || 'img/icone-180.png',
                 -- nunca marca @everyone nem cargos, mesmo se um nick tiver @; só marca
                 -- as pessoas que o próprio aviso listar (ex.: quem falta escolher)
                 'allowed_mentions', jsonb_build_object(
                   'parse', '[]'::jsonb,
                   'users', coalesce(corpo -> 'allowed_mentions' -> 'users', '[]'::jsonb))),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
end $$;

-- cronograma em linhas ("Inscrições até 10/12 às 20h"...)
create or replace function ao_bot.cronograma(e public.ao_edicoes) returns text
language sql stable security definer set search_path = public, ao_bot as $$
  select concat_ws(E'\n',
    case when e.inscricao_ate is not null then '📝 Inscrições até **' || ao_bot.quando(e.inscricao_ate) || '**' end,
    case when e.sorteio_em    is not null then '🎲 Sorteio **' || ao_bot.quando(e.sorteio_em) || '**' end,
    case when e.escolha_ate   is not null then '🎮 Escolha do jogo até **' || ao_bot.quando(e.escolha_ate) || '**' end,
    '🏁 Zerar até **' || to_char(e.prazo, 'DD/MM/YYYY') || '**');
$$;

-- ---------------------------------------------------------------------
--  Mudanças na edição (abrir, datas, sorteio, revelação, todos escolheram)
-- ---------------------------------------------------------------------
create or replace function ao_bot.ao_mudar_edicao() returns trigger
language plpgsql security definer set search_path = public, ao_bot as $$
declare
  n      int;
  linhas text;
  e      public.ao_edicoes := new;
begin
  begin
    select count(*) into n from public.ao_participantes where ano = e.ano;

    -- abrir edição não posta nada: o anúncio sai pelo botão do admin
    if tg_op = 'INSERT' or not ao_bot.anunciada(e.ano) then return null; end if;

    -- datas mudaram (sem mudar de fase)
    if old.fase = new.fase and (old.inscricao_ate, old.sorteio_em, old.escolha_ate, old.prazo)
         is distinct from (new.inscricao_ate, new.sorteio_em, new.escolha_ate, new.prazo) then
      perform ao_bot.enviar(ao_bot.embed('📅 Cronograma atualizado', ao_bot.cronograma(e), 16762189));
    end if;

    if old.fase = 'inscricao' and new.fase = 'sorteado' then
      perform ao_bot.enviar(ao_bot.embed(
        '🎲 O sorteio saiu!',
        format('**%s participantes**. Cada um já pode entrar no site e ver quem tirou. ', n)
          || 'Escolha um jogo e suba a capa: tudo fica em segredo até a revelação.'
          || case when e.escolha_ate is not null
                  then E'\n\n🎮 Escolha até **' || ao_bot.quando(e.escolha_ate) || '**' else '' end,
        16732013));
    elsif old.fase = 'sorteado' and new.fase = 'inscricao' then
      perform ao_bot.enviar(ao_bot.embed('↩️ Sorteio desfeito',
        'O sorteio foi desfeito e as inscrições reabriram. Um novo sorteio sai em breve.', 9807270));
    elsif old.fase = 'sorteado' and new.fase = 'encerrado' then
      -- sem a lista: ela sai pelo botão do admin depois da revelação na call
      perform ao_bot.enviar(ao_bot.embed(
        format('🎁 A revelação do Amigo Oculto DiEx %s começou!', e.ano),
        'Os presentes estão sendo abertos. O resultado completo sai aqui daqui a pouco 👀', 16732013));
    end if;

    -- todo mundo escolheu (só contagem)
    if new.fase = 'sorteado' and n > 0 and new.escolheram = n
       and old.escolheram is distinct from new.escolheram
       and ao_bot.primeira_vez('todos-escolheram-' || e.ano || '-' || coalesce(e.sorteado_em::text, '')) then
      perform ao_bot.enviar(ao_bot.embed('✅ Todo mundo já escolheu o jogo!',
        format('Os %s presentes estão embrulhados. Agora é esperar a revelação 🤫', n), 3923332));
    end if;
  exception when others then
    -- aviso no Discord nunca impede o site de funcionar
    raise warning 'Discord: %', sqlerrm;
  end;
  return null;
end $$;

-- ID do Discord da pessoa (vem do login), para marcar; null se não achar
create or replace function ao_bot.discord_id(p_user uuid) returns text
language sql stable security definer set search_path = public, auth as $$
  select id from (
    select coalesce(u.raw_user_meta_data ->> 'provider_id', u.raw_user_meta_data ->> 'sub') as id
      from auth.users u where u.id = p_user
  ) x where id ~ '^[0-9]{15,21}$';
$$;
revoke execute on function ao_bot.discord_id(uuid) from public;

-- ⏳ O admin liberou a lista de quem falta escolher: posta os nomes e marca essas pessoas
create or replace function ao_bot.ao_pendentes() returns trigger
language plpgsql security definer set search_path = public, ao_bot as $$
declare nomes text; n int; ids jsonb; marcas text;
begin
  begin
    if not ao_bot.anunciada(new.ano)
       or not coalesce((to_jsonb(new) ->> 'mostrar_pendentes')::boolean, false)
       or coalesce((to_jsonb(old) ->> 'mostrar_pendentes')::boolean, false)
       or new.fase <> 'sorteado' then
      return null;
    end if;
    -- ligar e desligar várias vezes seguidas não repete o aviso na mesma hora
    if not ao_bot.primeira_vez(format('pendentes-%s-%s', new.ano,
             to_char(now() at time zone 'America/Sao_Paulo', 'YYYYMMDDHH24'))) then
      return null;
    end if;
    select count(*), string_agg('• ' || ao_bot.nick(p.quem), E'\n' order by ao_bot.nick(p.quem))
      into n, nomes
      from public.ao_pares p where p.ano = new.ano and p.jogo is null;
    if n = 0 then return null; end if;
    select coalesce(jsonb_agg(d), '[]'::jsonb), string_agg('<@' || d || '>', ' ')
      into ids, marcas
      from (select ao_bot.discord_id(p.quem) as d from public.ao_pares p
             where p.ano = new.ano and p.jogo is null) x
     where d is not null;
    perform ao_bot.enviar(jsonb_build_object(
      'content', coalesce('⏳ Bora escolher o jogo: ' || marcas, ''),
      'allowed_mentions', jsonb_build_object('users', ids)) || ao_bot.embed(
      format('⏳ Ainda falta%s escolher o jogo (%s)', case when n > 1 then 'm' else '' end, n),
      nomes || E'\n\n' ||
        case when new.escolha_ate is not null
             then format('A escolha vai até **%s**. Bora escolher!', ao_bot.quando(new.escolha_ate))
             else 'Bora escolher!' end,
      16765503, ''));
  exception when others then
    raise warning 'Discord: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists ao_bot_pendentes on public.ao_edicoes;
create trigger ao_bot_pendentes
  after update on public.ao_edicoes
  for each row execute function ao_bot.ao_pendentes();

drop trigger if exists ao_bot_edicao on public.ao_edicoes;
create trigger ao_bot_edicao
  after insert or update on public.ao_edicoes
  for each row execute function ao_bot.ao_mudar_edicao();

-- ---------------------------------------------------------------------
--  Nova inscrição: avisa quem entrou e lembra de montar as sugestões
-- ---------------------------------------------------------------------
create or replace function ao_bot.ao_nova_inscricao() returns trigger
language plpgsql security definer set search_path = public, ao_bot as $$
declare
  n      int;
  perfil text;
begin
  begin
    if not ao_bot.anunciada(new.ano) then return null; end if;
    if public.ao_fase(new.ano) = 'sorteado' then
      if ao_bot.primeira_vez(format('inscricao-%s-%s', new.ano, new.user_id)) then
        perform ao_bot.enviar(ao_bot.com_autor(ao_bot.embed(
          format('🧩 %s entrou atrasado no Amigo Oculto!', ao_bot.nick(new.user_id)),
          'Foi encaixado na corrente sem refazer o sorteio: só uma pessoa, que ainda não '
            || 'tinha escolhido o jogo, teve o amigo oculto trocado (ela vê o aviso no site). '
            || 'Dá para montar sugestões para quem entrou.',
          16732013, '#/sugestoes'), new.user_id));
      end if;
      return null;
    end if;
    if public.ao_fase(new.ano) is distinct from 'inscricao' then return null; end if;
    -- cada pessoa só é anunciada uma vez por edição (cancelar e voltar não repete)
    if not ao_bot.primeira_vez(format('inscricao-%s-%s', new.ano, new.user_id)) then return null; end if;
    select count(*) into n from public.ao_participantes where ano = new.ano;
    perfil := concat_ws(E'\n',
      case when new.plataformas <> '' then '🕹️ Joga em: ' || left(new.plataformas, 200) end,
      case when new.gosta <> '' then '💜 Curte: ' || left(new.gosta, 300) end,
      case when new.evita <> '' then '🚫 Evita: ' || left(new.evita, 300) end);
    perform ao_bot.enviar(ao_bot.com_autor(ao_bot.embed(
      format('🙋 %s entrou no Amigo Oculto!', ao_bot.nick(new.user_id)),
      case when perfil <> '' then perfil || E'\n\n' else '' end
        || case when n = 1 then 'É a primeira pessoa inscrita! '
                else format('Agora somos **%s participantes**. ', n) end
        || 'Se quiser, já monte as suas sugestões de jogos para quem entrou: '
        || 'ficam em segredo até a revelação.',
      16732013, '#/sugestoes'), new.user_id));
  exception when others then
    raise warning 'Discord: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists ao_bot_inscricao on public.ao_participantes;
create trigger ao_bot_inscricao
  after insert on public.ao_participantes
  for each row execute function ao_bot.ao_nova_inscricao();

-- ---------------------------------------------------------------------
--  Status depois da revelação (jogando, zerou, depois do prazo, desistiu)
-- ---------------------------------------------------------------------
create or replace function ao_bot.ao_mudar_status() returns trigger
language plpgsql security definer set search_path = public, ao_bot as $$
declare
  aj      ao_bot.ajustes;
  e       public.ao_edicoes;
  quem    text;
  de      text;
  zeraram int;
  total   int;
  extra   text := '';
  msg     jsonb;
  capa    text;
begin
  begin
    if new.status is not distinct from old.status or new.jogo is null then return null; end if;
    select * into aj from ao_bot.ajustes where id = 1;
    if aj is null or not aj.avisar_status then return null; end if;
    select * into e from public.ao_edicoes where ano = new.ano;
    -- só edições reveladas com o prazo correndo (ajustes em edições antigas não avisam)
    if e.fase <> 'encerrado' or (now() at time zone 'America/Sao_Paulo')::date > e.prazo
       or not ao_bot.resultado_postado(e.ano) then return null; end if;
    -- cada status só avisa uma vez por pessoa (evita spam de quem fica trocando)
    -- (depois de uma troca de jogo, o jogo novo avisa de novo)
    if not ao_bot.primeira_vez(format('status-%s-%s-%s', new.ano, new.tirou, new.status)
                               || coalesce('-' || (to_jsonb(new) ->> 'troca_ate'), '')) then return null; end if;

    quem := ao_bot.nick(new.tirou);
    de   := ao_bot.nick(new.quem);
    select count(*) filter (where status in ('zerado', 'atrasado')), count(*)
      into zeraram, total from public.ao_pares where ano = new.ano and jogo is not null;

    if new.status = 'zerado' then
      if not exists (select 1 from public.ao_pares
                      where ano = new.ano and status = 'zerado' and tirou <> new.tirou) then
        extra := E'\n🥇 **Primeiro a zerar da edição!**';
      end if;
      if e.encerrado_em is not null and now() - e.encerrado_em < interval '24 hours' then
        extra := extra || E'\n⚡ **Speedrunner:** zerou em menos de 24 horas!';
      end if;
      msg := ao_bot.embed(
        format('🏆 %s zerou %s!', quem, new.jogo),
        format('Jogo escolhido por **%s**.', de) || extra
          || format(E'\n\n📊 Já zeraram: **%s de %s**', zeraram, total),
        3923332, '#/progresso');
      capa := ao_bot.capa_publica(new.ano, new.tirou);
      if capa is not null then
        msg := jsonb_set(msg, '{embeds,0,thumbnail}', jsonb_build_object('url', capa));
      end if;
      perform ao_bot.enviar(ao_bot.com_autor(msg, new.tirou));
    elsif new.status = 'atrasado' then
      perform ao_bot.enviar(ao_bot.com_autor(ao_bot.embed(
        format('🟣 %s zerou %s depois do prazo', quem, new.jogo),
        format('Atrasado, mas zerou! Jogo escolhido por **%s**.', de), 11832575, '#/resultados'), new.tirou));
    elsif new.status = 'jogando' then
      perform ao_bot.enviar(ao_bot.com_autor(ao_bot.embed(
        format('🎮 %s começou %s', quem, new.jogo),
        format('Jogo escolhido por **%s**. Boa sorte!', de), 16765503, '#/progresso'), new.tirou));
    elsif new.status = 'desistiu' then
      perform ao_bot.enviar(ao_bot.com_autor(ao_bot.embed(
        format('🏳️ %s desistiu de %s', quem, new.jogo),
        format('Fica para a próxima… (escolhido por **%s**)', de), 16734810, '#/progresso'), new.tirou));
    end if;

    -- 🔗 corrente completa: todo mundo da edição zerou (no prazo ou depois)
    if new.status in ('zerado', 'atrasado') and total > 0
       and not exists (select 1 from public.ao_pares
                        where ano = new.ano and (jogo is null or status not in ('zerado', 'atrasado')))
       and ao_bot.primeira_vez('corrente-' || new.ano) then
      perform ao_bot.enviar(ao_bot.embed('🔗 Corrente completa!',
        format('Todos os **%s** participantes zeraram o jogo que receberam. Edição %s fechada com chave de ouro! 🏆',
               total, new.ano), 16762189, '#/resultados'));
    end if;
  exception when others then
    raise warning 'Discord: %', sqlerrm;
  end;
  return null;
end $$;

-- 🔁 Troca de jogo depois da revelação (aprovada pelo admin) e o jogo novo
create or replace function ao_bot.ao_troca() returns trigger
language plpgsql security definer set search_path = public, ao_bot as $$
declare
  aj ao_bot.ajustes;
  quem text; de text; motivo text;
begin
  begin
    select * into aj from ao_bot.ajustes where id = 1;
    if aj is null or not aj.avisar_status then return null; end if;
    if public.ao_fase(new.ano) <> 'encerrado' or not ao_bot.resultado_postado(new.ano) then return null; end if;
    quem := ao_bot.nick(new.tirou);
    de   := ao_bot.nick(new.quem);
    if new.troca_status = 'aprovada' and old.troca_status is distinct from 'aprovada' then
      motivo := case new.troca_motivo when 'zerado' then 'já tinha zerado' when 'nao_roda' then 'não roda pra ele'
                                      else 'outro motivo' end;
      perform ao_bot.enviar(ao_bot.com_autor(ao_bot.embed(
        format('🔁 %s vai ganhar outro jogo', quem),
        format('**%s** %s. Agora **%s** escolhe outro jogo até **%s**.',
               new.jogo_antigo, motivo, de, ao_bot.quando(new.troca_ate)),
        16765503, '#/progresso'), new.tirou));
    elsif new.jogo is not null and old.jogo is null and new.troca_status = 'aprovada' then
      perform ao_bot.enviar(ao_bot.com_autor(ao_bot.embed(
        format('🎁 Jogo novo para %s: %s', quem, new.jogo),
        case when new.escolheu_sozinho then format('Escolhido por **%s** mesmo (o prazo da troca passou).', quem)
             else format('Escolhido por **%s** no lugar de %s.', de, new.jogo_antigo) end,
        3923332, '#/progresso'), new.tirou));
    end if;
  exception when others then
    raise warning 'Discord: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists ao_bot_troca on public.ao_pares;
create trigger ao_bot_troca
  after update of troca_status, jogo on public.ao_pares
  for each row execute function ao_bot.ao_troca();

drop trigger if exists ao_bot_status on public.ao_pares;
create trigger ao_bot_status
  after update of status on public.ao_pares
  for each row execute function ao_bot.ao_mudar_status();

-- ---------------------------------------------------------------------
--  Conferência de hora em hora: prazos de inscrição e de escolha
-- ---------------------------------------------------------------------
create or replace function ao_bot.verificar() returns void
language plpgsql security definer set search_path = public, ao_bot as $$
declare
  e   public.ao_edicoes;
  n   int;
begin
  select * into e from public.ao_edicoes order by ano desc limit 1;
  if e is null or not ao_bot.anunciada(e.ano) then return; end if;
  select count(*) into n from public.ao_participantes where ano = e.ano;

  -- 🎲 1 hora antes do sorteio (confere a cada 15 min)
  if e.fase = 'inscricao' and e.sorteio_em is not null
     and e.sorteio_em - now() between interval '0 minutes' and interval '62 minutes'
     and ao_bot.primeira_vez('sorteio-1h-' || e.ano || '-' || e.sorteio_em) then
    perform ao_bot.enviar(ao_bot.embed('🎲 O sorteio é daqui a pouco!',
      format('Hoje às **%s**. Já são **%s participantes**.',
             to_char(e.sorteio_em at time zone 'America/Sao_Paulo', 'FMHH24') || 'h'
               || case when extract(minute from e.sorteio_em at time zone 'America/Sao_Paulo') = 0 then ''
                       else to_char(e.sorteio_em at time zone 'America/Sao_Paulo', 'MI') end, n)
        || E'\nBora todo mundo na call para ver quem tirou quem? 🎤', 16732013));
  end if;

  if e.fase = 'inscricao' and e.inscricao_ate is not null and now() >= e.inscricao_ate
     and ao_bot.primeira_vez('insc-fechou-' || e.ano || '-' || e.inscricao_ate) then
    perform ao_bot.enviar(ao_bot.embed('🔒 Inscrições encerradas',
      format('Fechamos com **%s participantes**. ', n)
        || case when e.sorteio_em is not null then 'O sorteio está marcado para **' || ao_bot.quando(e.sorteio_em) || '**.'
                else 'O sorteio sai em breve!' end, 16762189));
  end if;

  if e.fase = 'sorteado' and e.escolha_ate is not null then
    if e.escolha_ate - now() between interval '23 hours' and interval '25 hours'
       and e.escolheram < n
       and ao_bot.primeira_vez('escolha-24h-' || e.ano || '-' || e.escolha_ate) then
      perform ao_bot.enviar(ao_bot.embed('⏰ Falta 1 dia para escolher o jogo!',
        format('Já escolheram: **%s de %s**. A escolha fecha **%s**.', e.escolheram, n, ao_bot.quando(e.escolha_ate)),
        16765503));
    end if;
    if now() >= e.escolha_ate
       and ao_bot.primeira_vez('escolha-fechou-' || e.ano || '-' || e.escolha_ate) then
      perform ao_bot.enviar(ao_bot.embed('🔒 A escolha dos jogos encerrou',
        format('**%s de %s** escolheram. A revelação sai em breve! 🎁', e.escolheram, n), 16762189));
    end if;
  end if;
end $$;

-- ---------------------------------------------------------------------
--  Todo dia ao meio-dia: lembretes do prazo para zerar e o resumo final
-- ---------------------------------------------------------------------
create or replace function ao_bot.lista_status(p_ano int, p_status text[]) returns text
language sql stable security definer set search_path = public, ao_bot as $$
  select string_agg(format('%s (%s)', ao_bot.nick(tirou), jogo), ', ' order by ordem)
    from public.ao_pares where ano = p_ano and jogo is not null and status = any(p_status);
$$;

create or replace function ao_bot.diario() returns void
language plpgsql security definer set search_path = public, ao_bot as $$
declare
  e     public.ao_edicoes;
  hoje  date := (now() at time zone 'America/Sao_Paulo')::date;
  dias  int;
  texto text;
  zeraram int;
  total   int;
begin
  -- 🕰️ aniversário: edições reveladas há exatamente 1 ano
  for e in select * from public.ao_edicoes
            where fase = 'encerrado' and encerrado_em is not null
              and (encerrado_em at time zone 'America/Sao_Paulo')::date = hoje - interval '1 year' loop
    if ao_bot.primeira_vez('aniversario-' || e.ano) then
      select string_agg(format('🎁 %s recebeu **%s** de %s', ao_bot.nick(tirou), jogo, ao_bot.nick(quem)),
                        E'\n' order by ordem)
        into texto from public.ao_pares where ano = e.ano and jogo is not null;
      perform ao_bot.enviar(ao_bot.embed(
        format('🕰️ Há um ano no Amigo Oculto DiEx %s…', e.ano),
        coalesce(texto, '') || E'\n\nQuem aí ainda lembra? 👀', 11832575, '#/resultados'));
    end if;
  end loop;

  -- todas as edições reveladas que ainda estão no prazo (ou acabaram ontem):
  -- a de 2026 continua recebendo lembretes mesmo depois de abrir a de 2027
  for e in select * from public.ao_edicoes
            where fase = 'encerrado' and prazo >= hoje - 1 and ao_bot.resultado_postado(ano) order by ano loop
  dias := e.prazo - hoje;

  -- 📆 resumo mensal (dia 1º), enquanto o prazo corre e se a revelação não foi nos últimos 7 dias
  if extract(day from hoje) = 1 and dias > 0
     and (e.encerrado_em is null or now() - e.encerrado_em > interval '7 days')
     and ao_bot.primeira_vez(format('mensal-%s-%s', e.ano, to_char(hoje, 'YYYY-MM'))) then
    select count(*) filter (where status in ('zerado', 'atrasado')), count(*)
      into zeraram, total from public.ao_pares where ano = e.ano and jogo is not null;
    texto := concat_ws(E'\n',
      format('🏆 Zeraram: **%s de %s** %s', zeraram, total,
             repeat('▰', least(zeraram, 20)) || repeat('▱', least(greatest(total - zeraram, 0), 20))),
      '🎮 Jogando: ' || ao_bot.lista_status(e.ano, array['jogando']),
      '⏳ Ainda não começaram: ' || ao_bot.lista_status(e.ano, array['nao_comecou']));
    perform ao_bot.enviar(ao_bot.embed(
      format('📆 Amigo Oculto %s · %s', e.ano,
             (array['janeiro','fevereiro','março','abril','maio','junho','julho','agosto',
                    'setembro','outubro','novembro','dezembro'])[extract(month from hoje - 1)::int]),
      texto || format(E'\n\nFaltam **%s dias** para o fim do prazo.', dias), 5793266, '#/progresso'));
  end if;

  if dias in (30, 7, 1, 0) and ao_bot.primeira_vez(format('prazo-%s-%s', e.ano, dias)) then
    texto := concat_ws(E'\n',
      '🏆 Zeraram: ' || ao_bot.lista_status(e.ano, array['zerado']),
      '🎮 Jogando: ' || ao_bot.lista_status(e.ano, array['jogando']),
      '⏳ Ainda não começaram: ' || ao_bot.lista_status(e.ano, array['nao_comecou']));
    perform ao_bot.enviar(ao_bot.embed(
      case dias when 0 then '⏰ Último dia para zerar!'
                when 1 then '⏳ Falta 1 dia para zerar!'
                else format('⏳ Faltam %s dias para zerar!', dias) end,
      format('O prazo da edição %s acaba **%s**.', e.ano, to_char(e.prazo, 'DD/MM/YYYY'))
        || case when texto <> '' then E'\n\n' || texto else '' end,
      16765503, '#/progresso'));
  end if;

  if dias = -1 and ao_bot.primeira_vez('fim-' || e.ano) then
    texto := concat_ws(E'\n',
      '🏆 Zeraram: ' || ao_bot.lista_status(e.ano, array['zerado']),
      '🔴 Não zeraram: ' || ao_bot.lista_status(e.ano, array['jogando', 'nao_comecou']),
      '🏳️ Desistiram: ' || ao_bot.lista_status(e.ano, array['desistiu']));
    perform ao_bot.enviar(ao_bot.embed(
      format('🏁 Fim do Amigo Oculto DiEx %s!', e.ano),
      'O prazo acabou. Assim ficou:' || case when texto <> '' then E'\n\n' || texto else '' end,
      3923332, '#/resultados'));
  end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
--  Pasta pública "ao-publico": capas e relatório, só depois da revelação.
--  Só o admin envia (pelo site). Qualquer um com o link vê (o Discord precisa).
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ao-publico', 'ao-publico', true, 5242880, array['image/png', 'image/webp', 'image/jpeg'])
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- edição revelada no site OU edição antiga do histórico (2024, 2025…)
create or replace function ao_bot.edicao_revelada(p_ano int) returns boolean
language sql stable security definer set search_path = public as $$
  select public.ao_fase(p_ano) = 'encerrado'
      or exists (select 1 from public.ao_historico where ano = p_ano);
$$;

create or replace function public.ao_pode_publicar(nome text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_ano int := public.ao_ano_do_arquivo(nome);
begin
  return public.eh_admin() and v_ano is not null
     and ao_bot.edicao_revelada(v_ano)
     and nome ~ ('^' || v_ano || '/(capas/[0-9a-f-]{36}(-2)?\.(webp|jpg)|relatorio-[a-z0-9-]{8,64}\.png)$');
end;
$$;
revoke execute on function public.ao_pode_publicar(text) from public, anon;
grant execute on function public.ao_pode_publicar(text) to authenticated;

drop policy if exists "ao publico envia" on storage.objects;
drop policy if exists "ao publico ve"    on storage.objects;
drop policy if exists "ao publico apaga" on storage.objects;
create policy "ao publico envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'ao-publico' and public.ao_pode_publicar(name));
create policy "ao publico ve" on storage.objects for select
  using (bucket_id = 'ao-publico');
create policy "ao publico apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'ao-publico' and public.eh_admin());

-- Botão "Postar no Discord" (admin): posta a imagem do relatório já enviada
create or replace function public.ao_postar_relatorio(p_ano int, p_caminho text)
returns text language plpgsql security definer set search_path = public, ao_bot as $$
declare
  aj ao_bot.ajustes;
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  if not coalesce(ao_bot.edicao_revelada(p_ano), false) then
    raise exception 'O relatório só pode ser postado depois da revelação.';
  end if;
  if p_caminho !~ ('^' || p_ano || '/relatorio-[a-z0-9-]{8,64}\.png$')
     or not exists (select 1 from storage.objects where bucket_id = 'ao-publico' and name = p_caminho) then
    raise exception 'Imagem do relatório não encontrada.';
  end if;
  select * into aj from ao_bot.ajustes where id = 1;
  if aj is null or not aj.ligado then raise exception 'Os avisos do Discord estão desligados.'; end if;
  perform ao_bot.enviar(jsonb_set(
    ao_bot.embed(format('📸 Resultados Amigo Oculto DiEx %s', p_ano),
      'Como cada um está no desafio deste ano.', 16732013, '#/resultados'),
    '{embeds,0,image}', jsonb_build_object('url', ao_bot.link_publico(p_caminho))));
  return 'Relatório postado no Discord.';
end;
$$;
revoke execute on function public.ao_postar_relatorio(int, text) from public, anon;
grant execute on function public.ao_postar_relatorio(int, text) to authenticated;

-- 📣 Admin anuncia a edição (uma vez): a partir daí o bot avisa tudo dela
create or replace function public.ao_anunciar_edicao(p_ano int)
returns text language plpgsql security definer set search_path = public, ao_bot as $$
declare aj ao_bot.ajustes; e public.ao_edicoes;
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  select * into e from public.ao_edicoes where ano = p_ano;
  if e is null then raise exception 'Essa edição não existe.'; end if;
  select * into aj from ao_bot.ajustes where id = 1;
  if aj is null or not aj.ligado then raise exception 'O bot está desligado. Ligue antes de anunciar.'; end if;
  if not ao_bot.primeira_vez('abertura-' || p_ano) then raise exception 'Essa edição já foi anunciada.'; end if;
  perform ao_bot.enviar(ao_bot.embed(
    format('🎁 Inscrições abertas: Amigo Oculto DiEx %s!', e.ano),
    'Entre no site com o Discord, clique em **Participar** e conte do que você curte. '
      || E'Depois do sorteio, cada um escolhe um jogo para quem tirou.\n\n'
      || ao_bot.cronograma(e), 16732013));
  return 'Edição anunciada no Discord.';
end;
$$;

-- estado do bot para o painel do admin (null para quem não é admin)
create or replace function public.ao_bot_estado(p_ano int) returns jsonb
language sql stable security definer set search_path = public, ao_bot as $$
  select case when public.eh_admin() then jsonb_build_object(
           'ligado', coalesce((select ligado from ao_bot.ajustes where id = 1), false),
           'anunciada', ao_bot.anunciada(p_ano),
           'resultado', ao_bot.resultado_postado(p_ano)) end;
$$;

create or replace function public.ao_ligar_bot(p_ligado boolean)
returns void language plpgsql security definer set search_path = public, ao_bot as $$
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  update ao_bot.ajustes set ligado = p_ligado where id = 1;
end;
$$;

revoke execute on function public.ao_anunciar_edicao(int), public.ao_bot_estado(int), public.ao_ligar_bot(boolean)
  from public, anon;
grant execute on function public.ao_anunciar_edicao(int), public.ao_bot_estado(int), public.ao_ligar_bot(boolean)
  to authenticated;

-- 🛠️ Ajuste nas edições antigas (2024, 2025...): status, jogo ou quem escolheu
create or replace function ao_bot.ao_ajuste_historico() returns trigger
language plpgsql security definer set search_path = public, ao_bot as $$
declare
  aj ao_bot.ajustes;
  mudou text[] := '{}';
  rot jsonb := '{"nao_comecou":"Não começou","jogando":"Jogando","zerado":"Zerou",
                 "atrasado":"Zerou depois do prazo","desistiu":"Desistiu"}';
  cor int;
begin
  begin
    select * into aj from ao_bot.ajustes where id = 1;
    if aj is null or not aj.avisar_status then return null; end if;
    if new.status is distinct from old.status then
      mudou := mudou || format('Status: %s → **%s**', rot ->> old.status, rot ->> new.status);
    end if;
    if new.jogo is distinct from old.jogo then
      mudou := mudou || format('Jogo: %s → **%s**', old.jogo, new.jogo);
    end if;
    if new.escolheu is distinct from old.escolheu then
      mudou := mudou || format('Escolhido por: %s → **%s**', nullif(old.escolheu, ''), nullif(new.escolheu, ''));
    end if;
    if cardinality(mudou) = 0 then return null; end if;
    cor := case new.status when 'zerado' then 3923332 when 'atrasado' then 11832575
                           when 'jogando' then 16765503 when 'desistiu' then 15548997 else 7254527 end;
    perform ao_bot.enviar(ao_bot.embed(
      format('🛠️ Ajuste no Amigo Oculto %s: %s', new.ano, new.nome),
      format('🎮 %s', new.jogo) || E'\n' || array_to_string(mudou, E'\n'),
      cor, '#/resultados'));
  exception when others then
    raise warning 'Discord: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists ao_bot_historico on public.ao_historico;
create trigger ao_bot_historico
  after update on public.ao_historico
  for each row execute function ao_bot.ao_ajuste_historico();

-- 🎉 Admin posta o resultado completo (uma vez por edição)
create or replace function public.ao_postar_resultado(p_ano int)
returns text language plpgsql security definer set search_path = public, ao_bot as $$
declare aj ao_bot.ajustes; e public.ao_edicoes; linhas text;
begin
  if not public.eh_admin() then raise exception 'Só o admin.'; end if;
  select * into e from public.ao_edicoes where ano = p_ano;
  if e.fase is distinct from 'encerrado' then raise exception 'Só depois da revelação.'; end if;
  select * into aj from ao_bot.ajustes where id = 1;
  if aj is null or not aj.ligado then raise exception 'Os avisos do Discord estão desligados.'; end if;
  if not ao_bot.primeira_vez('resultado-' || p_ano) then
    raise exception 'O resultado desta edição já foi postado.';
  end if;
  select string_agg(
           case when p.jogo is not null
                then format('🎁 **%s** recebeu **%s** _(de %s)_', ao_bot.nick(p.tirou), p.jogo, ao_bot.nick(p.quem))
                else format('🎁 **%s**: %s não escolheu a tempo', ao_bot.nick(p.tirou), ao_bot.nick(p.quem)) end,
           E'\n' order by p.ordem)
    into linhas from public.ao_pares p where p.ano = p_ano;
  perform ao_bot.enviar(ao_bot.embed(
    format('🎉 Resultado do Amigo Oculto DiEx %s!', p_ano),
    coalesce(linhas, '') || E'\n\n🏁 Agora é zerar até **' || to_char(e.prazo, 'DD/MM/YYYY') || '**!',
    3923332, '#/resultados'));
  return 'Resultado postado no Discord.';
end;
$$;
revoke execute on function public.ao_postar_resultado(int) from public, anon;
grant execute on function public.ao_postar_resultado(int) to authenticated;

drop function if exists ao_bot.testar();

-- ninguém além do próprio banco chama essas funções
revoke all on all functions in schema ao_bot from public;
revoke all on all tables in schema ao_bot from public;
do $$ begin
  revoke all on all functions in schema ao_bot from anon, authenticated;
  revoke all on all tables in schema ao_bot from anon, authenticated;
exception when undefined_object then null; end $$;

-- ---------------------------------------------------------------------
--  Agendamentos (horário do servidor é UTC: 15h UTC = 12h de Brasília)
-- ---------------------------------------------------------------------
select cron.schedule('ao-verificar', '*/15 * * * *', 'select ao_bot.verificar()');
select cron.schedule('ao-diario', '0 15 * * *', 'select ao_bot.diario()');

-- Conferência
select
  (select count(*) from vault.secrets where name = 'ao_discord_webhook') as webhook_configurado,
  (select count(*) from cron.job where jobname like 'ao-%') as agendamentos,
  (select count(*) from pg_trigger where tgname in ('ao_bot_edicao', 'ao_bot_status', 'ao_bot_inscricao')) as gatilhos,
  (select count(*) from storage.buckets where id = 'ao-publico' and public) as pasta_publica;
