-- =====================================================
-- 025_categoria_por_emissora_e_grade_publicada.sql
--
-- 1) Categoria de peça validada por emissora.
--    pecas.categoria é o enum global peca_categoria. A migration 023
--    adiciona ao enum cada categoria criada no painel (ALTER TYPE ...
--    ADD VALUE), então uma categoria criada na TVBI passava a ser aceita
--    também em peças do Canal Educação. Este trigger só permite:
--      - as 8 categorias padrão do sistema; ou
--      - uma categoria cadastrada em categorias_pecas da MESMA emissora.
--    Categoria de outra emissora é tratada como desconhecida e vira
--    'OUTROS', o mesmo contrato de fn_categoria_safe() para valores fora
--    do enum (não derruba um lote inteiro de importação).
--    Dispara apenas no INSERT ou quando a categoria/emissora muda no
--    UPDATE, para não mexer em peças legadas que ninguém editou.
--
-- 2) Coluna user_data.grade_publicada.
--    O Editor de Grade grava esse campo ao "Salvar e Publicar", mas a
--    coluna nunca foi criada: o upsert falhava inteiro (PGRST204) e a
--    grade não chegava à nuvem. Aditivo e idempotente.
-- =====================================================

create or replace function public.tg_validar_categoria_peca_emissora()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cat text := new.categoria::text;
begin
  if v_cat is null
     or v_cat in ('CHAMADA_QUENTE','RCOM','RPOL','INTGOV','MANUT','BUSSOLA','AUTO','OUTROS') then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and old.categoria is not distinct from new.categoria
     and old.emissora_id is not distinct from new.emissora_id then
    return new;
  end if;

  -- fn_salvar_pecas usa INSERT ... ON CONFLICT: o BEFORE INSERT dispara
  -- antes do conflito. Se a peça já existe com essa mesma categoria, é uma
  -- edição de peça legada e a categoria é mantida.
  if tg_op = 'INSERT' and exists (
    select 1 from public.pecas p
     where p.emissora_id = new.emissora_id
       and p.code = new.code
       and p.categoria = new.categoria
  ) then
    return new;
  end if;

  if exists (
    select 1 from public.categorias_pecas c
     where c.emissora_id = new.emissora_id
       and c.codigo = v_cat
  ) then
    return new;
  end if;

  raise notice 'Categoria % não pertence à emissora da peça %: gravada como OUTROS.', v_cat, new.code;
  new.categoria := 'OUTROS'::public.peca_categoria;
  return new;
end;
$$;

drop trigger if exists pecas_validar_categoria_emissora on public.pecas;
create trigger pecas_validar_categoria_emissora
  before insert or update of categoria, emissora_id on public.pecas
  for each row execute function public.tg_validar_categoria_peca_emissora();

alter table public.user_data
  add column if not exists grade_publicada jsonb;

comment on column public.user_data.grade_publicada is
  'Metadados da última publicação da Grade Semanal (rótulo, período, publicado por).';

notify pgrst, 'reload schema';
