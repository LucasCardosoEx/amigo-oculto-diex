-- =====================================================================
--  VIRAR ADMIN — rode UMA vez, logo depois do SEU primeiro login no site,
--  antes de mandar o link para a galera.
--  Ele coloca como admin a única conta que existe no projeto (a sua).
--  Se já tiver mais alguém, ele para e não faz nada.
-- =====================================================================
do $$
declare n int;
begin
  select count(*) into n from auth.users;
  if n = 0 then
    raise exception 'Ninguém entrou ainda. Abra o site e entre com o Discord primeiro.';
  elsif n > 1 then
    raise exception 'Já existem % contas. Me chame que eu te passo o comando pelo seu ID.', n;
  end if;
  insert into public.admins (user_id) select id from auth.users on conflict do nothing;
end $$;

-- Confira: deve aparecer UMA linha, com o seu nick.
select a.user_id, p.nick from public.admins a left join public.perfis p on p.id = a.user_id;
