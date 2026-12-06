-- =====================================================================
--  Amigo Oculto DiEx → avisos no Discord (webhook)
--  Mesmo esquema do DiEx Awards. Rode DEPOIS do setup.sql.
--
--  O que avisa (nada do sorteio vaza antes da revelação):
--   • Inscrições abertas, cronograma atualizado e inscrições encerradas
--   • Cada nova inscrição (com o perfil da pessoa, para lembrar das sugestões)
--   • Sorteio feito / desfeito
--   • Escolha dos jogos: lembrete 1 dia antes, "todo mundo escolheu" e
--     "escolha encerrada" (só contagem, sem nomes)
--   • Revelação: a lista completa de quem recebeu qual jogo
--   • Depois da revelação: quem começou, zerou (🥇 primeiro, ⚡ speedrun),
--     zerou depois do prazo ou desistiu
--   • Prazo para zerar: lembretes com 30, 7 e 1 dia, e o resumo final
--
--  Pode rodar de novo quantas vezes quiser (não apaga nada).
--
--  O LINK DO WEBHOOK NÃO FICA NESTE ARQUIVO. Depois de rodar este SQL,
--  rode SEPARADO, numa query nova (e não salve essa query):
--
--    select vault.create_secret('COLE_O_LINK_DO_WEBHOOK_AQUI', 'ao_discord_webhook');
--
--  Para trocar o link depois:
--    select vault.update_secret(
--      (select id from vault.secrets where name = 'ao_discord_webhook'),
--      'NOVO_LINK');
--
--  Testar (manda uma mensagem de teste no canal):
--    select ao_bot.testar();
--
--  Desligar tudo sem apagar:   update ao_bot.ajustes set ligado = false;
--  Religar:                    update ao_bot.ajustes set ligado = true;
--  Desligar só os avisos de status (zerou/jogando/desistiu):
--                              update ao_bot.ajustes set avisar_status = false;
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
                 -- nunca marca ninguém (nem @everyone), mesmo se um nick tiver @
                 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb)),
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

    if tg_op = 'INSERT' then
      perform ao_bot.enviar(ao_bot.embed(
        format('🎁 Inscrições abertas: Amigo Oculto DiEx %s!', e.ano),
        'Entre no site com o Discord, clique em **Participar** e conte do que você curte. '
          || E'Depois do sorteio, cada um escolhe um jogo para quem tirou.\n\n'
          || ao_bot.cronograma(e), 16732013));
      return null;
    end if;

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
      select string_agg(
               case when p.jogo is not null
                    then format('🎁 **%s** recebeu **%s** _(de %s)_', ao_bot.nick(p.tirou), p.jogo, ao_bot.nick(p.quem))
                    else format('🎁 **%s**: %s não escolheu a tempo', ao_bot.nick(p.tirou), ao_bot.nick(p.quem)) end,
               E'\n' order by p.ordem)
        into linhas from public.ao_pares p where p.ano = e.ano;
      perform ao_bot.enviar(ao_bot.embed(
        format('🎉 Resultado do Amigo Oculto DiEx %s!', e.ano),
        coalesce(linhas, '') || E'\n\n🏁 Agora é zerar até **' || to_char(e.prazo, 'DD/MM/YYYY') || '**!',
        3923332, '#/resultados'));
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
    if public.ao_fase(new.ano) is distinct from 'inscricao' then return null; end if;
    -- cada pessoa só é anunciada uma vez por edição (cancelar e voltar não repete)
    if not ao_bot.primeira_vez(format('inscricao-%s-%s', new.ano, new.user_id)) then return null; end if;
    select count(*) into n from public.ao_participantes where ano = new.ano;
    perfil := concat_ws(E'\n',
      case when new.plataformas <> '' then '🕹️ Joga em: ' || left(new.plataformas, 200) end,
      case when new.gosta <> '' then '💜 Curte: ' || left(new.gosta, 300) end,
      case when new.evita <> '' then '🚫 Evita: ' || left(new.evita, 300) end);
    perform ao_bot.enviar(ao_bot.embed(
      format('🙋 %s entrou no Amigo Oculto!', ao_bot.nick(new.user_id)),
      case when perfil <> '' then perfil || E'\n\n' else '' end
        || case when n = 1 then 'É a primeira pessoa inscrita! '
                else format('Agora somos **%s participantes**. ', n) end
        || 'Se quiser, já monte as suas sugestões de jogos para quem entrou: '
        || 'ficam em segredo até a revelação.',
      16732013, '#/sugestoes'));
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
begin
  begin
    if new.status is not distinct from old.status or new.jogo is null then return null; end if;
    select * into aj from ao_bot.ajustes where id = 1;
    if aj is null or not aj.avisar_status then return null; end if;
    select * into e from public.ao_edicoes where ano = new.ano;
    -- só a edição mais recente e já revelada (ajustes em edições antigas não avisam)
    if e.fase <> 'encerrado' or e.ano <> (select max(ano) from public.ao_edicoes) then return null; end if;
    -- cada status só avisa uma vez por pessoa (evita spam de quem fica trocando)
    if not ao_bot.primeira_vez(format('status-%s-%s-%s', new.ano, new.tirou, new.status)) then return null; end if;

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
      perform ao_bot.enviar(ao_bot.embed(
        format('🏆 %s zerou %s!', quem, new.jogo),
        format('Jogo escolhido por **%s**.', de) || extra
          || format(E'\n\n📊 Já zeraram: **%s de %s**', zeraram, total),
        3923332, '#/progresso'));
    elsif new.status = 'atrasado' then
      perform ao_bot.enviar(ao_bot.embed(
        format('🟣 %s zerou %s depois do prazo', quem, new.jogo),
        format('Atrasado, mas zerou! Jogo escolhido por **%s**.', de), 11832575, '#/resultados'));
    elsif new.status = 'jogando' then
      perform ao_bot.enviar(ao_bot.embed(
        format('🎮 %s começou %s', quem, new.jogo),
        format('Jogo escolhido por **%s**. Boa sorte!', de), 16765503, '#/progresso'));
    elsif new.status = 'desistiu' then
      perform ao_bot.enviar(ao_bot.embed(
        format('🏳️ %s desistiu de %s', quem, new.jogo),
        format('Fica para a próxima… (escolhido por **%s**)', de), 16734810, '#/progresso'));
    end if;
  exception when others then
    raise warning 'Discord: %', sqlerrm;
  end;
  return null;
end $$;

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
  if e is null then return; end if;
  select count(*) into n from public.ao_participantes where ano = e.ano;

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
begin
  select * into e from public.ao_edicoes where fase = 'encerrado' order by ano desc limit 1;
  if e is null then return; end if;
  dias := e.prazo - hoje;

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
end $$;

-- ---------------------------------------------------------------------
--  Mensagem de teste
-- ---------------------------------------------------------------------
create or replace function ao_bot.testar() returns text
language plpgsql security definer set search_path = public, ao_bot as $$
begin
  perform ao_bot.enviar(ao_bot.embed('👋 Amigo Oculto DiEx conectado!',
    'Os avisos do sorteio, da revelação e de quem zerou vão aparecer aqui.', 16732013));
  return 'Mensagem de teste enviada (se não aparecer em alguns segundos, confira o link do webhook).';
end $$;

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
select cron.schedule('ao-verificar', '5 * * * *', 'select ao_bot.verificar()');
select cron.schedule('ao-diario', '0 15 * * *', 'select ao_bot.diario()');

-- Conferência
select
  (select count(*) from vault.secrets where name = 'ao_discord_webhook') as webhook_configurado,
  (select count(*) from cron.job where jobname like 'ao-%') as agendamentos,
  (select count(*) from pg_trigger where tgname in ('ao_bot_edicao', 'ao_bot_status', 'ao_bot_inscricao')) as gatilhos;
