-- =====================================================================
-- 027 — Grade Semanal única por emissora
-- ---------------------------------------------------------------------
-- Antes: a grade vivia em user_data (uma por operador) e o histórico de
-- semanas e os blocos ricos (codes, tempos, episódios) só no navegador.
-- Agora:
--   • grade_semanal: uma linha por (emissora, semana), com os blocos e a
--     publicação. Todos os operadores da emissora leem e editam a mesma.
--   • grade_estado_emissora: filas de episódios e cursores da emissora.
--   • `versao` com controle otimista: quem salva envia a versão que
--     carregou; se outro operador salvou antes, o banco recusa com
--     "conflito_versao" (a tela pergunta se deve sobrescrever).
--   • RLS por vínculo (fn_usuario_tem_acesso_emissora); excluir semana
--     só para admin da emissora.
-- Aditiva e idempotente: user_data continua sendo gravado como antes.
-- =====================================================================
begin;

create table if not exists public.grade_semanal (
  emissora_id          uuid not null references public.emissoras(id) on delete cascade,
  semana_inicio        date not null,
  blocos               jsonb not null default '{}'::jsonb,
  publicada            jsonb,
  versao               bigint not null default 1,
  atualizado_por       uuid,
  atualizado_por_email text,
  atualizado_em        timestamptz not null default now(),
  primary key (emissora_id, semana_inicio)
);

create table if not exists public.grade_estado_emissora (
  emissora_id          uuid primary key references public.emissoras(id) on delete cascade,
  recorrencia          jsonb not null default '{}'::jsonb,
  atualizado_por       uuid,
  atualizado_por_email text,
  atualizado_em        timestamptz not null default now()
);

-- Autoria e data sempre do servidor; versão com controle otimista.
create or replace function public.fn_grade_semanal_versionar()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.atualizado_por := auth.uid();
  new.atualizado_em  := now();
  if tg_op = 'INSERT' then
    new.versao := 1;
  else
    if new.versao is distinct from old.versao then
      raise exception 'conflito_versao: a semana % foi alterada por outro operador (versão atual %).',
        old.semana_inicio, old.versao
        using errcode = 'P0001';
    end if;
    new.versao := old.versao + 1;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_grade_semanal_versionar on public.grade_semanal;
create trigger trg_grade_semanal_versionar
  before insert or update on public.grade_semanal
  for each row execute function public.fn_grade_semanal_versionar();

create or replace function public.fn_grade_estado_autoria()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.atualizado_por := auth.uid();
  new.atualizado_em  := now();
  return new;
end;
$$;

drop trigger if exists trg_grade_estado_autoria on public.grade_estado_emissora;
create trigger trg_grade_estado_autoria
  before insert or update on public.grade_estado_emissora
  for each row execute function public.fn_grade_estado_autoria();

-- ── RLS ─────────────────────────────────────────────────────────────
alter table public.grade_semanal enable row level security;
alter table public.grade_estado_emissora enable row level security;

drop policy if exists grade_semanal_select on public.grade_semanal;
create policy grade_semanal_select on public.grade_semanal
  for select to authenticated
  using (public.fn_usuario_tem_acesso_emissora(emissora_id));

drop policy if exists grade_semanal_insert on public.grade_semanal;
create policy grade_semanal_insert on public.grade_semanal
  for insert to authenticated
  with check (public.fn_usuario_tem_acesso_emissora(emissora_id));

drop policy if exists grade_semanal_update on public.grade_semanal;
create policy grade_semanal_update on public.grade_semanal
  for update to authenticated
  using (public.fn_usuario_tem_acesso_emissora(emissora_id))
  with check (public.fn_usuario_tem_acesso_emissora(emissora_id));

drop policy if exists grade_semanal_delete on public.grade_semanal;
create policy grade_semanal_delete on public.grade_semanal
  for delete to authenticated
  using (public.fn_usuario_eh_admin_emissora(emissora_id));

drop policy if exists grade_estado_select on public.grade_estado_emissora;
create policy grade_estado_select on public.grade_estado_emissora
  for select to authenticated
  using (public.fn_usuario_tem_acesso_emissora(emissora_id));

drop policy if exists grade_estado_insert on public.grade_estado_emissora;
create policy grade_estado_insert on public.grade_estado_emissora
  for insert to authenticated
  with check (public.fn_usuario_tem_acesso_emissora(emissora_id));

drop policy if exists grade_estado_update on public.grade_estado_emissora;
create policy grade_estado_update on public.grade_estado_emissora
  for update to authenticated
  using (public.fn_usuario_tem_acesso_emissora(emissora_id))
  with check (public.fn_usuario_tem_acesso_emissora(emissora_id));

revoke all on public.grade_semanal, public.grade_estado_emissora from anon;
grant select, insert, update, delete on public.grade_semanal to authenticated;
grant select, insert, update on public.grade_estado_emissora to authenticated;
grant all on public.grade_semanal, public.grade_estado_emissora to service_role;

commit;
