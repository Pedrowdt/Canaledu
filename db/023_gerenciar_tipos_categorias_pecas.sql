-- =====================================================
-- 023_gerenciar_tipos_categorias_pecas.sql
--
-- Painel "Types e Categorias" do módulo Peças e Programas.
--
-- 1. public.categorias_pecas: catálogo de categorias personalizadas
--    por emissora (as 8 categorias do enum peca_categoria continuam
--    valendo como "padrão do sistema" e não são alteradas aqui).
-- 2. RPCs restritas a admin/superadmin da emissora:
--      fn_tipo_peca_salvar / fn_tipo_peca_excluir
--      fn_categoria_peca_salvar / fn_categoria_peca_excluir
--    (public.tipos_pecas só tinha política de SELECT; a escrita passa
--    a existir somente por estas funções.)
--
-- Por que ALTER TYPE ... ADD VALUE na criação de categoria:
--   pecas.categoria é do tipo enum peca_categoria e fn_categoria_safe()
--   converte qualquer valor desconhecido em 'OUTROS'. Para a categoria
--   nova realmente persistir na peça, o valor precisa existir no enum.
--   É aditivo (não reescreve a tabela, não derruba views). Valores de
--   enum não podem ser removidos: excluir uma categoria remove só a
--   linha do catálogo; o rótulo permanece no enum, sem efeito.
-- =====================================================

-- 1) Catálogo de categorias personalizadas -------------------------------
create table if not exists public.categorias_pecas (
  id          uuid primary key default gen_random_uuid(),
  emissora_id uuid not null references public.emissoras(id) on delete cascade,
  codigo      text not null,
  nome        text not null,
  sigla       text,
  cor         text not null default '#64748b',
  ordem       int  not null default 0,
  ativo       boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint uq_emissora_categoria_codigo unique (emissora_id, codigo),
  constraint categorias_pecas_codigo_chk check (codigo ~ '^[A-Z][A-Z0-9_]{1,29}$')
);

alter table public.categorias_pecas enable row level security;

drop policy if exists categorias_pecas_select on public.categorias_pecas;
create policy categorias_pecas_select on public.categorias_pecas
  for select to authenticated
  using (public.fn_usuario_tem_acesso_emissora(emissora_id));

-- Escrita somente via RPC (security definer).
revoke all on public.categorias_pecas from public, anon;
revoke insert, update, delete on public.categorias_pecas from authenticated;
grant select on public.categorias_pecas to authenticated;
grant all on public.categorias_pecas to service_role;

-- 2) Helper de permissão (admin ou superadmin da emissora) ---------------
create or replace function public.fn_assert_admin_emissora(p_emissora_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'É preciso estar autenticado.' using errcode = '42501';
  end if;
  if p_emissora_id is null
     or not public.fn_usuario_eh_admin_emissora(p_emissora_id) then
    raise exception 'Apenas administradores da emissora podem gerenciar types e categorias.'
      using errcode = '42501';
  end if;
end;
$$;

revoke execute on function public.fn_assert_admin_emissora(uuid) from public, anon;
grant execute on function public.fn_assert_admin_emissora(uuid) to authenticated, service_role;

-- 3) Types (public.tipos_pecas) ------------------------------------------
-- p_modo: 'criar' (falha se o código já existe) | 'editar' (falha se não existe).
-- O código é a chave gravada em pecas.type/programas.type: não muda na edição.
create or replace function public.fn_tipo_peca_salvar(
  p_emissora_id      uuid,
  p_codigo           text,
  p_nome             text,
  p_sigla            text default null,
  p_cor              text default '#64748b',
  p_eh_interprograma boolean default false,
  p_ordem            int default 0,
  p_ativo            boolean default true,
  p_modo             text default 'criar'
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_codigo text := upper(btrim(coalesce(p_codigo, '')));
  v_nome   text := btrim(coalesce(p_nome, ''));
  v_sigla  text := nullif(upper(btrim(coalesce(p_sigla, ''))), '');
  v_cor    text := case when coalesce(p_cor, '') ~ '^#[0-9a-fA-F]{6}$' then p_cor else '#64748b' end;
  v_row    public.tipos_pecas%rowtype;
begin
  perform public.fn_assert_admin_emissora(p_emissora_id);

  if v_codigo !~ '^[A-Z0-9_]{2,30}$' then
    raise exception 'Código inválido: use 2 a 30 caracteres (A-Z, 0-9 e _).';
  end if;
  if v_nome = '' then
    raise exception 'Informe o nome do type.';
  end if;

  if p_modo = 'editar' then
    update public.tipos_pecas
       set nome = v_nome, sigla = v_sigla, cor = v_cor,
           eh_interprograma = coalesce(p_eh_interprograma, false),
           ordem = coalesce(p_ordem, 0), ativo = coalesce(p_ativo, true),
           updated_at = now()
     where emissora_id = p_emissora_id and codigo = v_codigo
    returning * into v_row;
    if not found then
      raise exception 'Type % não encontrado nesta emissora.', v_codigo;
    end if;
  else
    if exists (select 1 from public.tipos_pecas
                where emissora_id = p_emissora_id and codigo = v_codigo) then
      raise exception 'Já existe um type com o código % nesta emissora.', v_codigo;
    end if;
    insert into public.tipos_pecas
      (emissora_id, codigo, nome, sigla, cor, eh_interprograma, ordem, ativo)
    values
      (p_emissora_id, v_codigo, v_nome, v_sigla, v_cor,
       coalesce(p_eh_interprograma, false), coalesce(p_ordem, 0), coalesce(p_ativo, true))
    returning * into v_row;
  end if;

  return to_jsonb(v_row);
end;
$$;

-- Só exclui se nenhuma peça/programa da emissora usa o type.
create or replace function public.fn_tipo_peca_excluir(
  p_emissora_id uuid,
  p_codigo      text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_codigo text := upper(btrim(coalesce(p_codigo, '')));
  v_pecas  int;
  v_progs  int;
begin
  perform public.fn_assert_admin_emissora(p_emissora_id);

  select count(*) into v_pecas from public.pecas
   where emissora_id = p_emissora_id and type = v_codigo;
  select count(*) into v_progs from public.programas
   where emissora_id = p_emissora_id and type = v_codigo;

  if v_pecas + v_progs > 0 then
    return jsonb_build_object('ok', false, 'motivo', 'em_uso',
                              'pecas', v_pecas, 'programas', v_progs);
  end if;

  delete from public.tipos_pecas
   where emissora_id = p_emissora_id and codigo = v_codigo;

  return jsonb_build_object('ok', true, 'removido', found);
end;
$$;

-- 4) Categorias (public.categorias_pecas) --------------------------------
create or replace function public.fn_categoria_peca_salvar(
  p_emissora_id uuid,
  p_codigo      text,
  p_nome        text,
  p_sigla       text default null,
  p_cor         text default '#64748b',
  p_ordem       int default 0,
  p_ativo       boolean default true,
  p_modo        text default 'criar'
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_codigo text := upper(btrim(coalesce(p_codigo, '')));
  v_nome   text := btrim(coalesce(p_nome, ''));
  v_sigla  text := nullif(upper(btrim(coalesce(p_sigla, ''))), '');
  v_cor    text := case when coalesce(p_cor, '') ~ '^#[0-9a-fA-F]{6}$' then p_cor else '#64748b' end;
  v_row    public.categorias_pecas%rowtype;
begin
  perform public.fn_assert_admin_emissora(p_emissora_id);

  if v_codigo !~ '^[A-Z][A-Z0-9_]{1,29}$' then
    raise exception 'Código inválido: comece com letra e use 2 a 30 caracteres (A-Z, 0-9 e _).';
  end if;
  if v_nome = '' then
    raise exception 'Informe o nome da categoria.';
  end if;

  if p_modo = 'editar' then
    update public.categorias_pecas
       set nome = v_nome, sigla = v_sigla, cor = v_cor,
           ordem = coalesce(p_ordem, 0), ativo = coalesce(p_ativo, true),
           updated_at = now()
     where emissora_id = p_emissora_id and codigo = v_codigo
    returning * into v_row;
    if not found then
      raise exception 'Categoria % não encontrada nesta emissora.', v_codigo;
    end if;
  else
    -- Categorias padrão do sistema (enum original) são reservadas.
    if v_codigo in ('CHAMADA_QUENTE','RCOM','RPOL','INTGOV','MANUT','BUSSOLA','AUTO','OUTROS') then
      raise exception 'O código % é uma categoria padrão do sistema.', v_codigo;
    end if;
    if exists (select 1 from public.categorias_pecas
                where emissora_id = p_emissora_id and codigo = v_codigo) then
      raise exception 'Já existe uma categoria com o código % nesta emissora.', v_codigo;
    end if;

    -- Torna o valor aceito por pecas.categoria (aditivo; ver cabeçalho).
    execute format('alter type public.peca_categoria add value if not exists %L', v_codigo);

    insert into public.categorias_pecas
      (emissora_id, codigo, nome, sigla, cor, ordem, ativo)
    values
      (p_emissora_id, v_codigo, v_nome, v_sigla, v_cor,
       coalesce(p_ordem, 0), coalesce(p_ativo, true))
    returning * into v_row;
  end if;

  return to_jsonb(v_row);
end;
$$;

create or replace function public.fn_categoria_peca_excluir(
  p_emissora_id uuid,
  p_codigo      text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_codigo text := upper(btrim(coalesce(p_codigo, '')));
  v_pecas  int;
begin
  perform public.fn_assert_admin_emissora(p_emissora_id);

  select count(*) into v_pecas from public.pecas
   where emissora_id = p_emissora_id and categoria::text = v_codigo;

  if v_pecas > 0 then
    return jsonb_build_object('ok', false, 'motivo', 'em_uso', 'pecas', v_pecas);
  end if;

  delete from public.categorias_pecas
   where emissora_id = p_emissora_id and codigo = v_codigo;

  return jsonb_build_object('ok', true, 'removido', found);
end;
$$;

-- 5) Permissões das RPCs --------------------------------------------------
revoke execute on function public.fn_tipo_peca_salvar(uuid, text, text, text, text, boolean, int, boolean, text) from public, anon;
revoke execute on function public.fn_tipo_peca_excluir(uuid, text) from public, anon;
revoke execute on function public.fn_categoria_peca_salvar(uuid, text, text, text, text, int, boolean, text) from public, anon;
revoke execute on function public.fn_categoria_peca_excluir(uuid, text) from public, anon;

grant execute on function public.fn_tipo_peca_salvar(uuid, text, text, text, text, boolean, int, boolean, text) to authenticated, service_role;
grant execute on function public.fn_tipo_peca_excluir(uuid, text) to authenticated, service_role;
grant execute on function public.fn_categoria_peca_salvar(uuid, text, text, text, text, int, boolean, text) to authenticated, service_role;
grant execute on function public.fn_categoria_peca_excluir(uuid, text) to authenticated, service_role;

notify pgrst, 'reload schema';
