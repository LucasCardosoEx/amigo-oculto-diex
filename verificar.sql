-- =====================================================================
--  Conferência da corrente (pode rodar quantas vezes quiser)
--  Não mostra quem tirou quem: só contagens e "ok" / "PROBLEMA".
--  Confere a edição mais recente.
-- =====================================================================
with ed as (
  select ano from public.ao_edicoes order by ano desc limit 1
),
par as (
  select p.*, to_jsonb(p) ->> 'trocado_em' as troca
    from public.ao_pares p join ed using (ano)
),
ins as (
  select i.user_id from public.ao_participantes i join ed using (ano)
),
-- anda pela corrente a partir de uma pessoa até voltar ao começo
volta as (
  with recursive anda(pessoa, passos) as (
    select (select quem from par order by ordem limit 1), 0
    union all
    select par.tirou, anda.passos + 1
      from anda join par on par.quem = anda.pessoa
     where anda.passos < (select count(*) from par)
       and (anda.passos = 0 or anda.pessoa <> (select quem from par order by ordem limit 1))
  )
  select count(distinct pessoa) as visitados,
         min(passos) filter (where passos > 0 and pessoa = (select quem from par order by ordem limit 1)) as fecha_em
    from anda
),
seq as (
  select ordem, quem, tirou,
         lead(quem) over (order by ordem) as proximo,
         first_value(quem) over (order by ordem) as primeiro,
         row_number() over (order by ordem) as pos,
         count(*) over () as total
    from par
),
checagens(item, valor, ok) as (
  select 'Edição conferida', (select ano from ed)::text, true
  union all
  select 'Participantes', (select count(*) from ins)::text, true
  union all
  select 'Pares na corrente', (select count(*) from par)::text,
         (select count(*) from par) = (select count(*) from ins)
  union all
  select 'Participante sem par (não tira ninguém)',
         (select count(*) from ins where user_id not in (select quem from par))::text,
         (select count(*) from ins where user_id not in (select quem from par)) = 0
  union all
  select 'Participante que ninguém tirou',
         (select count(*) from ins where user_id not in (select tirou from par))::text,
         (select count(*) from ins where user_id not in (select tirou from par)) = 0
  union all
  select 'Par de quem não está inscrito',
         (select count(*) from par where quem not in (select user_id from ins)
                                       or tirou not in (select user_id from ins))::text,
         (select count(*) from par where quem not in (select user_id from ins)
                                       or tirou not in (select user_id from ins)) = 0
  union all
  select 'Alguém tirado 2 vezes',
         (select count(*) from (select tirou from par group by tirou having count(*) > 1) x)::text,
         (select count(*) from (select tirou from par group by tirou having count(*) > 1) x) = 0
  union all
  select 'Alguém tirou a si mesmo', (select count(*) from par where quem = tirou)::text,
         (select count(*) from par where quem = tirou) = 0
  union all
  select 'Par fechado (A tirou B e B tirou A)',
         (select count(*) from par a join par b on a.tirou = b.quem and b.tirou = a.quem
           where a.quem < b.quem)::text,
         (select count(*) from par) < 3 or
         (select count(*) from par a join par b on a.tirou = b.quem and b.tirou = a.quem
           where a.quem < b.quem) = 0
  union all
  select 'Corrente única passando por todos',
         (select visitados from volta)::text || ' de ' || (select count(*) from par)::text,
         (select visitados from volta) = (select count(*) from par)
         and (select fecha_em from volta) = (select count(*) from par)
  union all
  select 'Ordem da revelação segue a corrente',
         (select count(*) from seq where tirou <> coalesce(proximo, primeiro))::text || ' fora de ordem',
         (select count(*) from seq where tirou <> coalesce(proximo, primeiro)) = 0
  union all
  select 'Posição repetida na revelação',
         (select count(*) from (select ordem from par group by ordem having count(*) > 1) x)::text,
         (select count(*) from (select ordem from par group by ordem having count(*) > 1) x) = 0
  union all
  select 'Já escolheram o jogo', (select count(*) from par where jogo is not null)::text, true
  union all
  select 'Contador "X de Y escolheram" bate',
         (select escolheram from public.ao_edicoes join ed using (ano))::text,
         (select escolheram from public.ao_edicoes join ed using (ano))
           = (select count(*) from par where jogo is not null)
  union all
  select 'Jogo sem capa (ou capa sem jogo)',
         (select count(*) from par where (jogo is null) <> (capa is null))::text,
         (select count(*) from par where (jogo is null) <> (capa is null)) = 0
  union all
  select 'Capa escolhida que sumiu da pasta',
         (select count(*) from par
           where capa is not null
             and not exists (select 1 from storage.objects o
                              where o.name = par.capa
                                and o.bucket_id = coalesce(to_jsonb(par) ->> 'capa_pasta', 'ao-capas')))::text,
         (select count(*) from par
           where capa is not null
             and not exists (select 1 from storage.objects o
                              where o.name = par.capa
                                and o.bucket_id = coalesce(to_jsonb(par) ->> 'capa_pasta', 'ao-capas'))) = 0
  union all
  select 'Pessoas trocadas por encaixe', (select count(*) from par where troca is not null)::text, true
  union all
  select 'Trocado DEPOIS de já ter escolhido o jogo',
         (select count(*) from par
           where troca is not null and escolhido_em is not null
             and escolhido_em < troca::timestamptz)::text,
         (select count(*) from par
           where troca is not null and escolhido_em is not null
             and escolhido_em < troca::timestamptz) = 0
  union all
  select 'Pedido pendente de quem já participa',
         case when to_regclass('public.ao_pedidos') is null then 'tabela ainda não existe'
              else (xpath('/row/c/text()', query_to_xml(
                     'select count(*) as c from public.ao_pedidos p
                       join public.ao_participantes i using (ano, user_id)
                      where p.ano = (select max(ano) from public.ao_edicoes)',
                     false, true, '')))[1]::text end,
         to_regclass('public.ao_pedidos') is null
         or (xpath('/row/c/text()', query_to_xml(
               'select count(*) as c from public.ao_pedidos p
                 join public.ao_participantes i using (ano, user_id)
                where p.ano = (select max(ano) from public.ao_edicoes)',
               false, true, '')))[1]::text = '0'
)
select item as "Conferência", valor as "Resultado",
       case when ok then 'ok' else '⚠️ PROBLEMA' end as "Situação"
  from checagens;
