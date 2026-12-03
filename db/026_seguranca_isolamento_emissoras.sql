-- =====================================================
-- 026_seguranca_isolamento_emissoras.sql
--
-- 1) fn_admin_atualizar_emissora valida cor e logo.
--    A função aceitava qualquer texto em p_cor. Uma chamada posicional
--    com os parâmetros fora de ordem gravava a URL do logo como
--    cor_primaria e transformava a cor em slug ("#059669" -> "059669").
--    Agora:
--      - p_cor precisa ser hexadecimal (#RGB ou #RRGGBB);
--      - p_logo_url precisa começar com http:// ou https://;
--      - o retorno reflete o que de fato ficou gravado na tabela.
--    Mesma assinatura: o Painel Admin (parâmetros nomeados) não muda.
--
-- 2) Regras de negócio por emissora (emissora_regras).
--    As regras do Roteiro ficavam em shared_data.regras, uma linha única
--    para todo o sistema: o ajuste feito numa emissora valia para todas.
--    O Canal Educação continua usando shared_data.regras (compatível com
--    o que já está em produção); as demais emissoras passam a gravar
--    aqui, uma linha por emissora.
--
-- 3) RLS de shared_data restrita ao Canal Educação.
--    shared_data é o espelho legado do cadastro do Canal Educação. Antes,
--    qualquer usuário autenticado lia e gravava a linha, inclusive quem
--    só tem acesso à TVBI ou à TV Gov. Agora segue a mesma regra das
--    tabelas pecas/programas (migration 013): exige vínculo ativo com o
--    Canal Educação (ou superadmin). Os triggers de espelho são
--    SECURITY DEFINER e não são afetados.
--
-- Aditiva e idempotente.
-- =====================================================

begin;

-- ── 1. Edição de emissora com validação ─────────────────────────────
create or replace function public.fn_admin_atualizar_emissora(
  p_emissora_id uuid,
  p_nome text,
  p_slug text default null,
  p_cor text default null,
  p_logo_url text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_slug text;
  v_cor  text := nullif(trim(coalesce(p_cor, '')), '');
  v_logo text := nullif(trim(coalesce(p_logo_url, '')), '');
  v_row  public.emissoras%rowtype;
begin
  if not public.fn_usuario_eh_admin_emissora(p_emissora_id) then
    raise exception 'Acesso negado: apenas administradores podem editar esta emissora.';
  end if;

  if trim(coalesce(p_nome, '')) = '' then
    raise exception 'O nome da emissora é obrigatório.';
  end if;

  if v_cor is not null and v_cor !~ '^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$' then
    raise exception 'Cor inválida: "%". Use o formato hexadecimal, por exemplo #0066cc.', v_cor;
  end if;

  if v_logo is not null and v_logo !~* '^https?://' then
    raise exception 'Endereço do logo inválido: "%". Use um link começando com https://.', v_logo;
  end if;

  if p_slug is not null and trim(p_slug) <> '' then
    v_slug := lower(trim(p_slug));
    v_slug := regexp_replace(v_slug, '[^a-z0-9_-]+', '-', 'g');
    v_slug := regexp_replace(v_slug, '^-+|-+$', '', 'g');
  else
    select slug into v_slug from public.emissoras where id = p_emissora_id;
  end if;

  if trim(coalesce(v_slug, '')) = '' then
    raise exception 'O slug da emissora não pode ser vazio.';
  end if;

  if exists (
    select 1 from public.emissoras
    where slug = v_slug and id <> p_emissora_id
  ) then
    raise exception 'O slug "%" já está em uso por outra emissora.', v_slug;
  end if;

  update public.emissoras
     set nome = trim(p_nome),
         slug = v_slug,
         cor_primaria = coalesce(v_cor, cor_primaria, '#0066cc'),
         logo_url = v_logo
   where id = p_emissora_id
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'id', v_row.id,
    'nome', v_row.nome,
    'slug', v_row.slug,
    'cor_primaria', coalesce(v_row.cor_primaria, '#0066cc'),
    'logo_url', v_row.logo_url
  );
end;
$$;

grant execute on function public.fn_admin_atualizar_emissora(uuid, text, text, text, text)
  to authenticated, service_role;

-- ── 2. Regras de negócio por emissora ───────────────────────────────
create table if not exists public.emissora_regras (
  emissora_id uuid primary key references public.emissoras(id) on delete cascade,
  regras      jsonb not null default '{}'::jsonb,
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);

alter table public.emissora_regras enable row level security;

drop policy if exists emissora_regras_select on public.emissora_regras;
create policy emissora_regras_select on public.emissora_regras
  for select to authenticated
  using (public.fn_usuario_tem_acesso_emissora(emissora_id));

drop policy if exists emissora_regras_insert on public.emissora_regras;
create policy emissora_regras_insert on public.emissora_regras
  for insert to authenticated
  with check (public.fn_usuario_tem_acesso_emissora(emissora_id));

drop policy if exists emissora_regras_update on public.emissora_regras;
create policy emissora_regras_update on public.emissora_regras
  for update to authenticated
  using (public.fn_usuario_tem_acesso_emissora(emissora_id))
  with check (public.fn_usuario_tem_acesso_emissora(emissora_id));

revoke all on public.emissora_regras from anon;
grant select, insert, update on public.emissora_regras to authenticated;
grant all on public.emissora_regras to service_role;

-- ── 3. shared_data só para quem tem acesso ao Canal Educação ────────
alter table public.shared_data enable row level security;

drop policy if exists shared_data_select on public.shared_data;
create policy shared_data_select on public.shared_data
  for select to authenticated
  using (public.fn_usuario_tem_acesso_emissora('00000000-0000-0000-0000-000000000001'::uuid));

drop policy if exists shared_data_update on public.shared_data;
create policy shared_data_update on public.shared_data
  for update to authenticated
  using (public.fn_usuario_tem_acesso_emissora('00000000-0000-0000-0000-000000000001'::uuid))
  with check (public.fn_usuario_tem_acesso_emissora('00000000-0000-0000-0000-000000000001'::uuid));

drop policy if exists shared_data_insert on public.shared_data;
create policy shared_data_insert on public.shared_data
  for insert to authenticated
  with check (public.fn_usuario_tem_acesso_emissora('00000000-0000-0000-0000-000000000001'::uuid));

revoke all on public.shared_data from anon;

commit;

notify pgrst, 'reload schema';
