-- =====================================================
-- 024_espelho_shared_data_uma_vez_por_transacao.sql
--
-- Corrige "canceling statement due to statement timeout" ao salvar o
-- cadastro (evento cadastro_salvo_falhou, categoria rede_nuvem).
--
-- Causa: fn_salvar_pecas/fn_salvar_programas gravam em LOOP, um INSERT
-- por item. Os triggers de espelho (pecas_sync_shared/programas_sync_shared,
-- migração 001) eram FOR EACH STATEMENT — e cada INSERT do loop é um
-- statement. Salvar N itens reagregava TODA a tabela em JSONB e
-- atualizava shared_data N vezes (custo ~ N x total). Lotes grandes
-- (importação, "alterar em lote", ativar/desativar) estouram o
-- statement_timeout. Além disso o espelho só reflete o Canal Educação,
-- mas rodava também para gravações das demais emissoras.
--
-- Correção: o espelho passa a rodar UMA vez por transação (no commit),
-- e só quando a gravação envolve o Canal Educação. O resultado final em
-- shared_data é idêntico ao anterior. As funções fn_salvar_* e
-- fn_sync_shared_* não são alteradas.
-- =====================================================

create or replace function public.tg_sync_shared_pecas()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.emissora_id, old.emissora_id)
       is distinct from '00000000-0000-0000-0000-000000000001'::uuid then
    return null;
  end if;
  -- já espelhado nesta transação? (trigger deferido dispara 1x por linha)
  if coalesce(current_setting('app.mirror_pecas_done', true), '') = 'on' then
    return null;
  end if;
  perform set_config('app.mirror_pecas_done', 'on', true);
  perform public.fn_sync_shared_pecas();
  return null;
end $$;

create or replace function public.tg_sync_shared_programas()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.emissora_id, old.emissora_id)
       is distinct from '00000000-0000-0000-0000-000000000001'::uuid then
    return null;
  end if;
  if coalesce(current_setting('app.mirror_programas_done', true), '') = 'on' then
    return null;
  end if;
  perform set_config('app.mirror_programas_done', 'on', true);
  perform public.fn_sync_shared_programas();
  return null;
end $$;

drop trigger if exists pecas_sync_shared on public.pecas;
create constraint trigger pecas_sync_shared
  after insert or update or delete on public.pecas
  deferrable initially deferred
  for each row execute function public.tg_sync_shared_pecas();

drop trigger if exists programas_sync_shared on public.programas;
create constraint trigger programas_sync_shared
  after insert or update or delete on public.programas
  deferrable initially deferred
  for each row execute function public.tg_sync_shared_programas();

notify pgrst, 'reload schema';
