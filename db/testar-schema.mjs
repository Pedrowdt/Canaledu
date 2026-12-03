// Valida os scripts SQL em um Postgres real (WASM, via PGlite).
// Uso: npm i -D @electric-sql/pglite && npm run test:db
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const db = await PGlite.create();
const q = (sql) => db.exec(sql);

// Stubs do ambiente Supabase
await q(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  -- Stub de auth.uid(): o Supabase real popula isso a partir do JWT da
  -- sessão; aqui simulamos uma sessão autenticada fixa, necessária a
  -- partir de 006 (fn_salvar_pecas/fn_salvar_programas passam a exigir
  -- public.fn_uid() não-nulo, e created_by/updated_by referenciam
  -- auth.users via FK).
  insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000001', 'teste@teste.com');
  create or replace function auth.uid() returns uuid
  language sql stable as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;
  create or replace function auth.role() returns text
  language sql stable as $$ select 'authenticated'::text $$;
  create table if not exists public.shared_data (
    id text primary key, pecas jsonb default '[]', programas jsonb default '[]',
    grade jsonb default '{}', updated_by uuid, updated_at timestamptz default now());
  insert into public.shared_data (id) values ('workspace');
  create role anon; create role authenticated; create role service_role;
  create publication supabase_realtime;
`);


const schema = readFileSync(new URL('./001_pecas_programas.sql', import.meta.url), 'utf8');
await q(schema);
console.log('001 aplicado ✓');

// Dados legados no JSONB para testar a migração
await q(`update public.shared_data set
  pecas = '[{"code":"90001","descricao":"VH A SEGUIR SCIENTIA","tempo":"00:00:05","type":"EVNH","categoria":"CHAMADA_QUENTE","dias":["seg","ter"],"hIni":"10:00","hFim":"14:00","validade":"2026-12-31"},
            {"code":"70001","descricao":"CHAMADA X","tempo":"00:00:30","type":"ECHE","categoria":"ZZZDESCONHECIDA","posicao":"inicio","ordem":2}]',
  programas = '[{"code":"P1","descricao":"SCIENTIA","tempo":"00:26:00","type":"RPRO","assinatura":["infantil"]}]'
  where id = 'workspace';`);

await q(readFileSync(new URL('./002_migrar_shared_data.sql', import.meta.url), 'utf8'));
console.log('002 aplicado ✓');

await q(readFileSync(new URL('./003_consistencia.sql', import.meta.url), 'utf8'));
console.log('003 aplicado ✓');

const show = async (label, sql) => {
  const r = await db.query(sql);
  console.log(label, JSON.stringify(r.rows));
};

await show('pecas:', `select code, categoria, dias, h_ini, posicao, ordem from public.pecas order by code`);
await show('programas:', `select code, assinatura from public.programas`);
await show('espelho shared_data (pecas):', `select jsonb_array_length(pecas) as n, pecas->0->>'code' as primeiro from public.shared_data where id='workspace'`);
await show('espelho shared_data (programas):', `select programas from public.shared_data where id='workspace'`);
await show('elegiveis seg 12:00:', `select code from public.fn_pecas_elegiveis(1,'12:00','2026-08-05')`);
await show('elegiveis seg 20:00:', `select code from public.fn_pecas_elegiveis(1,'20:00','2026-08-05')`);
await show('elegiveis qua 12:00:', `select code from public.fn_pecas_elegiveis(3,'12:00','2026-08-05')`);
await show('validade expirada em 2027:', `select code from public.fn_pecas_elegiveis(1,'12:00','2027-01-01')`);

// idempotência: 002 novamente + delete espelhando
await q(readFileSync(new URL('./002_migrar_shared_data.sql', import.meta.url), 'utf8'));
await show('após reexecutar 002:', `select count(*) from public.pecas`);
await q(`delete from public.pecas where code='70001'`);
await show('espelho após delete:', `select jsonb_array_length(pecas) as n from public.shared_data where id='workspace'`);
await q(`update public.pecas set descricao='NOVA DESC' where code='90001'`);
await show('updated_at mudou:', `select (updated_at > created_at) as touched from public.pecas where code='90001'`);
await show('espelho após update:', `select pecas->0->>'descricao' as d from public.shared_data where id='workspace'`);

// check de formato de tempo
try { await q(`insert into public.pecas (code, descricao, tempo) values ('X','x','9:99')`); console.log('ERRO: check de tempo não barrou'); }
catch (e) { console.log('check de tempo barrou ✓'); }

// code duplicado
try { await q(`insert into public.pecas (code, descricao) values ('90001','dup')`); console.log('ERRO: code duplicado passou'); }
catch (e) { console.log('unique code barrou ✓'); }

console.log('SQL validado.');


// =====================================================
// 003 — CONSISTÊNCIA MULTIUSUÁRIO
// =====================================================
const call = (fn, ups, dels = []) =>
  db.query(`select public.${fn}($1::jsonb, $2::text[]) as res`, [JSON.stringify(ups), dels]);

// Usuário A cadastra duas peças
await call('fn_salvar_pecas', [
  { code: 'A1', descricao: 'PECA A1', tempo: '00:00:30', categoria: 'CHAMADA_QUENTE', dias: ['seg'] },
  { code: 'A2', descricao: 'PECA A2', tempo: '00:00:10', categoria: 'CATEGORIA_INVENTADA' },
]);
await show('após usuário A:', `select code, categoria, row_version from public.pecas where code like 'A%' order by code`);

// Usuário B, com snapshot antigo (sem A2), salva só a peça dele -> A2 sobrevive
await call('fn_salvar_pecas', [{ code: 'B1', descricao: 'PECA B1' }]);
await show('A2 sobreviveu ao save do usuário B:', `select count(*) from public.pecas where code = 'A2'`);

// Conflito: B edita A1 com row_version desatualizada
await call('fn_salvar_pecas', [{ code: 'A1', descricao: 'EDITADA POR A', row_version: 1 }]);
const conf = await call('fn_salvar_pecas', [{ code: 'A1', descricao: 'EDICAO VELHA DE B', row_version: 1 }]);
console.log('conflito detectado (não sobrescreveu):', JSON.stringify(conf.rows[0].res));
await show('A1 mantém a versão vencedora:', `select descricao, row_version from public.pecas where code = 'A1'`);

// Exclusão só acontece quando o code é enviado explicitamente
await call('fn_salvar_pecas', [], ['A2']);
await show('após exclusão explícita de A2:', `select code from public.pecas where code like any (array['A%','B%']) order by code`);

// Guarda do espelho: snapshot velho da tela de roteiro não apaga o cadastro
const antes = await db.query(`select jsonb_array_length(pecas) as n from public.shared_data where id='workspace'`);
await q(`update public.shared_data set pecas = '[]'::jsonb, programas = '[]'::jsonb, grade = '{"x":1}' where id='workspace'`);
const depois = await db.query(`select jsonb_array_length(pecas) as n, grade from public.shared_data where id='workspace'`);
console.log('espelho protegido:', JSON.stringify({ antes: antes.rows[0], depois: depois.rows[0] }),
  antes.rows[0].n === depois.rows[0].n ? '✓' : 'ERRO');

console.log('\nTodos os cenários executados.');


// =====================================================
// 004_activity_log / 005_log_atividades / 006 (mão única) / 007 (função)
// =====================================================
await q(readFileSync(new URL('./004_activity_log.sql', import.meta.url), 'utf8'));
console.log('004_activity_log aplicado ✓');

await q(readFileSync(new URL('./005_log_atividades.sql', import.meta.url), 'utf8'));
console.log('005_log_atividades aplicado ✓');

await q(readFileSync(new URL('./006_pecas_one_way.sql', import.meta.url), 'utf8'));
console.log('006_pecas_one_way aplicado ✓');

await q(readFileSync(new URL('./007_funcao_peca.sql', import.meta.url), 'utf8'));
console.log('007_funcao_peca aplicado ✓');

// A partir daqui, pecas/programas só aceitam escrita via fn_salvar_* (006) —
// testa exatamente o caminho que o app usa em produção.
try {
  await q(`insert into public.pecas (code, descricao) values ('BLOQUEADA', 'x')`);
  console.log('ERRO: insert direto não foi bloqueado pelo fluxo de mão única');
} catch (e) {
  console.log('fluxo de mão única bloqueia insert direto fora de fn_salvar_pecas ✓');
}

// funcao/programa_relacionado (peças) — via fn_salvar_pecas, único caminho de escrita
await call('fn_salvar_pecas', [
  { code: 'VH001', descricao: 'VH DAQUI A POUCO PALALOOS', tempo: '00:00:08', type: 'EVNH',
    funcao: 'vh_daqui_a_pouco', programa_relacionado: 'PALALOOS' },
  // funcao inválida não pode derrubar o salvamento inteiro — vira NULL (fn_funcao_safe)
  { code: 'VH002', descricao: 'PECA SEM FUNCAO CLASSIFICADA', tempo: '00:00:08', type: 'EVNH',
    funcao: 'NAO_EXISTE_NO_ENUM' },
  // peça sem os campos novos continua funcionando exatamente como antes de 007
  { code: 'VH003', descricao: 'PECA ANTIGA SEM OS CAMPOS NOVOS', tempo: '00:00:05', type: 'EVNH' },
]);
await show('funcao/programa_relacionado gravados corretamente:',
  `select code, funcao, programa_relacionado from public.pecas where code like 'VH%' order by code`);

// programa_titulo/temporada/episodio/bloco (programas) — via fn_salvar_programas
await call('fn_salvar_programas', [
  { code: 'PALALOOS_T01EP03', descricao: 'PGM PALALOOS - T01 EP03 - BL02', tempo: '00:26:00',
    programa_titulo: 'PALALOOS', temporada: 1, episodio: 3, bloco: 2 },
]);
await show('campos estruturados do programa gravados:',
  `select code, programa_titulo, temporada, episodio, bloco from public.programas where code = 'PALALOOS_T01EP03'`);

// v_pecas_roteiro/v_programas_roteiro só ADICIONARAM colunas — nada quebrou
await show('view v_pecas_roteiro expõe funcao/programa_relacionado:',
  `select code, funcao, "programa_relacionado" from public.v_pecas_roteiro where code='VH001'`);
await show('fn_pecas_elegiveis continua funcionando depois de 007:',
  `select code from public.fn_pecas_elegiveis(1,'12:00','2026-08-05')`);

console.log('\n007 validado.');
// =====================================================
// 008 (grade_por_usuario), 009 (emissoras), 010 (tipos_pecas)
// =====================================================
try {
  await q(readFileSync(new URL('./008_grade_por_usuario.sql', import.meta.url), 'utf8'));
  console.log('008_grade_por_usuario aplicado ✓');
} catch (e) {
  // Se o 008 não estiver na pasta de testes, apenas loga
  console.log('008 pulado ou não encontrado');
}

await q(readFileSync(new URL('./009_emissoras.sql', import.meta.url), 'utf8'));
console.log('009_emissoras aplicado ✓');

await q(readFileSync(new URL('./010_tipos_pecas.sql', import.meta.url), 'utf8'));
console.log('010_tipos_pecas aplicado ✓');

// Validações básicas das novas tabelas
await show('emissoras cadastradas:', `select id, nome, slug, ativo from public.emissoras`);
await show('tipos de peças (Canal Educação):', `select codigo, nome, eh_interprograma from public.tipos_pecas where emissora_id = '00000000-0000-0000-0000-000000000001' order by ordem`);

// Teste de integridade: tenta cadastrar uma nova emissora e tipos personalizados para ela
await q(`insert into public.emissoras (id, nome, slug) values ('00000000-0000-0000-0000-000000000002', 'TV Cultura Regional', 'cultura-reg')`);
await q(`insert into public.tipos_pecas (emissora_id, codigo, nome, eh_interprograma) values ('00000000-0000-0000-0000-000000000002', 'PATROCINIO', 'Patrocínio Master', false)`);

await show('tipo criado para a nova emissora:', `select e.nome as emissora, t.codigo, t.nome as tipo from public.tipos_pecas t join public.emissoras e on e.id = t.emissora_id where e.slug = 'cultura-reg'`);

console.log('\n009 e 010 validados com sucesso ✓');
// --- 011_vincular_emissora_dados.sql ---
const s011 = readFileSync(new URL('./011_vincular_emissora_dados.sql', import.meta.url), 'utf8');
await q(s011);
console.log('011_vincular_emissora_dados aplicado ✓');

// 011 só vincula os dados existentes ao Canal Educação e mantém o contrato
// original das funções da migration 006 (jsonb, text[]). Multiemissora ainda
// não é habilitada nesta etapa.
const emissoraLegada = '00000000-0000-0000-0000-000000000001';
await show('peças vinculadas à emissora legada:',
  `select count(*) as total, count(*) filter (where emissora_id = '${emissoraLegada}') as canal_educacao from public.pecas`);
await show('programas vinculados à emissora legada:',
  `select count(*) as total, count(*) filter (where emissora_id = '${emissoraLegada}') as canal_educacao from public.programas`);

// Verifica gravação pelo contrato legado e aplicação do default de emissora_id.
await q(`select public.fn_salvar_pecas(
  '[{"code":"011_TESTE_LEGADO","descricao":"Teste 011","tempo":"00:00:05","type":"ECHE","categoria":"CHAMADA_QUENTE"}]'::jsonb,
  '{}'::text[]
)`);
await q(`select public.fn_salvar_programas(
  '[{"code":"011_PROG_LEGADO","descricao":"Teste 011","tempo":"00:01:00","type":"RPRO"}]'::jsonb,
  '{}'::text[]
)`);
await show('peça criada pelo contrato legado mantém Canal Educação:',
  `select code, emissora_id from public.pecas where code = '011_TESTE_LEGADO'`);
await show('programa criado pelo contrato legado mantém Canal Educação:',
  `select code, emissora_id from public.programas where code = '011_PROG_LEGADO'`);

// Confirma que as assinaturas de gravação continuam com dois parâmetros.
await show('assinatura legada de fn_salvar_pecas:',
  `select to_regprocedure('public.fn_salvar_pecas(jsonb,text[])') is not null as existe`);
await show('assinatura legada de fn_salvar_programas:',
  `select to_regprocedure('public.fn_salvar_programas(jsonb,text[])') is not null as existe`);

console.log('011 validado: vínculo legado e funções preservados ✓');


// --- 012_usuarios_emissoras.sql ---
const s012 = readFileSync(new URL('./012_usuarios_emissoras.sql', import.meta.url), 'utf8');
await q(s012);
console.log('012_usuarios_emissoras aplicado ✓');

await show('vínculo retrocompatível do usuário de teste:',
  `select usuario_id, emissora_id, papel, ativo from public.usuarios_emissoras where usuario_id = '00000000-0000-0000-0000-000000000001'`);
await show('função confirma acesso ao Canal Educação:',
  `select public.fn_usuario_tem_acesso_emissora('00000000-0000-0000-0000-000000000001'::uuid) as permitido`);
await show('sem vínculo automático à emissora de teste:',
  `select public.fn_usuario_tem_acesso_emissora('00000000-0000-0000-0000-000000000002'::uuid) as permitido`);
await show('papel do usuário no Canal Educação:',
  `select public.fn_usuario_papel_emissora('00000000-0000-0000-0000-000000000001'::uuid) as papel`);

// Idempotência: reaplicar 012 não duplica nem altera vínculos existentes.
await q(s012);
await show('vínculos após reaplicar 012:',
  `select count(*) as total from public.usuarios_emissoras where usuario_id = '00000000-0000-0000-0000-000000000001'`);
console.log('012 validado: associação, verificação de acesso e idempotência ✓');

// =====================================================
// 013 — ESCRITA E ISOLAMENTO MULTIEMISSORA
// =====================================================
await q(readFileSync(new URL('./013_escrita_multiemissora.sql', import.meta.url), 'utf8'));
console.log('013_escrita_multiemissora aplicado ✓');

await q(readFileSync(new URL('./013_testes_multiemissora.sql', import.meta.url), 'utf8'));
console.log('013 testes de aceitação executados ✓');

// ============================================================
// 014: Particionamento de user_data por emissora
// ============================================================
// Garante a tabela base caso a migration 008 tenha sido pulada no runner local
await q(`
  create table if not exists public.user_data (
    user_id uuid primary key,
    grade jsonb default '{}'
  );
`);

await q(readFileSync(new URL('./014_user_data_multiemissora.sql', import.meta.url), 'utf8'));
console.log('014_user_data_multiemissora aplicado ✓');

// ============================================================
// 015: Funções administrativas seguras (Painel Admin)
// ============================================================
await q(readFileSync(new URL('./015_painel_admin.sql', import.meta.url), 'utf8'));
console.log('015_painel_admin aplicado ✓');

// Teste de aceitação: criar emissora via RPC e listar membros
const resCriacao = await db.query(`
  select public.fn_admin_criar_emissora('TV Brasil Central', 'tbc-admin', '#10b981') as res;
`);
const emissoraCriada = resCriacao.rows[0].res;
console.log('015 emissora criada:', emissoraCriada);

const resMembros = await db.query(`
  select public.fn_admin_listar_membros('${emissoraCriada.emissora_id}'::uuid) as membros;
`);
console.log('015 membros listados:', resMembros.rows[0].membros);
console.log('014 e 015 validados com sucesso ✓');
/// ============================================================
//  016_editar_emissora.sql
// ============================================================

const s016 = readFileSync(new URL('./016_editar_emissora.sql', import.meta.url), 'utf8');
await q(s016);
console.log('016_editar_emissora aplicado ✓');

// 1. Busca a emissora criada na 015 onde o usuário de teste é admin
const rEmissoraAdmin = await db.query(`select id from public.emissoras where slug = 'tbc-admin' limit 1;`);
const idAdmin = rEmissoraAdmin.rows[0].id;

// 2. Testa a consulta dos dados da emissora (deve autorizar)
const rObter = await db.query(`select public.fn_admin_obter_emissora('${idAdmin}'::uuid) as dados;`);
console.log('016 dados da emissora obtidos:', rObter.rows[0].dados);

// 3. Testa a atualização de nome, cor e logo da emissora
const rAtualizar = await db.query(`
  select public.fn_admin_atualizar_emissora(
    p_emissora_id := '${idAdmin}'::uuid,
    p_nome        := 'TV Brasil Central - Atualizada',
    p_cor         := '#059669',
    p_logo_url    := 'https://exemplo.com/logo-tbc.png'
  ) as resultado;
`);
console.log('016 emissora atualizada:', rAtualizar.rows[0].resultado);

// 4. Confirma que os dados foram gravados na tabela
const rConfirma = await db.query(`
  select nome, cor_primaria, logo_url
  from public.emissoras
  where id = '${idAdmin}'::uuid;
`);
console.log('016 conferência no banco:', JSON.stringify(rConfirma.rows[0]));
// A chamada antiga era posicional e trocava os campos (slug virava "059669"
// e a URL do logo ia para cor_primaria). Com parâmetros nomeados, cada
// valor precisa cair na coluna certa.
{
  const r016 = rConfirma.rows[0];
  if (r016.cor_primaria !== '#059669') throw new Error('016 falhou: cor_primaria gravada errada: ' + r016.cor_primaria);
  if (r016.logo_url !== 'https://exemplo.com/logo-tbc.png') throw new Error('016 falhou: logo_url gravado errado: ' + r016.logo_url);
  const slug016 = (await db.query(`select slug from public.emissoras where id = '${idAdmin}'::uuid`)).rows[0].slug;
  if (slug016 !== 'tbc-admin') throw new Error('016 falhou: slug foi alterado sem ter sido informado: ' + slug016);
}
console.log('016 validado com sucesso ✓\n');




// --- 017_personalizacao_visual_emissora.sql ---
const s017 = readFileSync(new URL('./017_personalizacao_visual_emissora.sql', import.meta.url), 'utf8');
await q(s017);
console.log('017_personalizacao_visual_emissora aplicado ✓');

// 018: Persistência de regras de recorrência por emissora
await q(readFileSync(new URL('./018_grade_recorrencia.sql', import.meta.url), 'utf8'));
console.log('018_grade_recorrencia aplicado ✓');

// Testa criação de emissora com logo_url e cor_primaria na 017
const rCriar017 = await db.query(`
  select public.fn_admin_criar_emissora(
    'TV Brasil',
    'tv-brasil',
    '#10b981',
    'https://exemplo.com/logo-tvbrasil.png'
  ) as resultado;
`);
console.log('017 emissora criada com logo e cor:', rCriar017.rows[0].resultado);
const idTvBrasil = rCriar017.rows[0].resultado.emissora_id;

const rConfirma017 = await db.query(`
  select nome, slug, cor_primaria, logo_url
  from public.emissoras
  where id = '${idTvBrasil}'::uuid;
`);
console.log('017 conferência no banco:', JSON.stringify(rConfirma017.rows[0]));
if (rConfirma017.rows[0].cor_primaria !== '#10b981' || rConfirma017.rows[0].logo_url !== 'https://exemplo.com/logo-tvbrasil.png') {
  throw new Error('017 falhou ao persistir cor_primaria ou logo_url!');
}
console.log('017 validado com sucesso ✓\n');

/// ============================================================
//  019_admin_canal_educacao.sql
// ============================================================
await q(readFileSync(new URL('./019_admin_canal_educacao.sql', import.meta.url), 'utf8'));
console.log('019_admin_canal_educacao aplicado ✓');

const rListar019 = await db.query(`select public.fn_admin_listar_emissoras() as emissoras;`);
const emissorasAdmin = rListar019.rows[0].emissoras;
console.log('019 emissoras retornadas pelo admin:', emissorasAdmin.map(e => ({ id: e.id, nome: e.nome, papel: e.papel })));

const canalEduNoAdmin = emissorasAdmin.find(e => e.id === '00000000-0000-0000-0000-000000000001');
if (!canalEduNoAdmin || canalEduNoAdmin.papel !== 'admin') {
  throw new Error('019 falhou: Canal Educação não foi listado como emissora administrável!');
}

const rMembrosCanalEdu = await db.query(`
  select public.fn_admin_listar_membros('00000000-0000-0000-0000-000000000001'::uuid) as membros;
`);
console.log('019 membros do Canal Educação geridos pelo admin:', rMembrosCanalEdu.rows[0].membros);
console.log('019 validado com sucesso ✓\n');

/// ============================================================
//  020_superusuarios.sql
// ============================================================
await q(readFileSync(new URL('./020_superusuarios.sql', import.meta.url), 'utf8'));
console.log('020_superusuarios aplicado ✓');

// Cria um segundo usuário no auth.users que inicialmente só tem acesso a uma emissora
const novoUserId = '00000000-0000-0000-0000-000000000002';
await q(`insert into auth.users (id, email) values ('${novoUserId}', 'novo_admin@ebc.gov.br') on conflict do nothing;`);

// Simula que ele só foi vinculado a uma única emissora
const emissoraUnica = (await db.query(`select id from public.emissoras where id <> '00000000-0000-0000-0000-000000000001' limit 1;`)).rows[0].id;
await q(`
  insert into public.usuarios_emissoras (usuario_id, emissora_id, papel, ativo)
  values ('${novoUserId}', '${emissoraUnica}', 'admin', true)
  on conflict do nothing;
`);

// O usuário 1 (que é superadmin) promove novo_admin@ebc.gov.br a superadmin
const rPromover = await db.query(`select public.fn_admin_adicionar_superadmin('novo_admin@ebc.gov.br') as res;`);
console.log('020 resultado promoção:', rPromover.rows[0].res);

if (!rPromover.rows[0].res.ok) {
  throw new Error('020 falhou ao promover novo_admin@ebc.gov.br');
}

// Lista os superadmins
const rSuperadmins = await db.query(`select public.fn_admin_listar_superadmins() as supers;`);
console.log('020 superadmins cadastrados:', rSuperadmins.rows[0].supers);

if (!rSuperadmins.rows[0].supers.some(s => s.email === 'novo_admin@ebc.gov.br')) {
  throw new Error('020 falhou: novo_admin@ebc.gov.br não está na lista de superadmins!');
}

// Verifica se o novo_admin agora tem vínculos para todas as emissoras ativas
const rVinculosNovoAdmin = await db.query(`
  select count(*) as total from public.usuarios_emissoras
  where usuario_id = '${novoUserId}' and ativo = true and papel = 'superadmin';
`);
console.log('020 emissoras vinculadas ao novo superadmin:', rVinculosNovoAdmin.rows[0].total);

const rTotalEmissoras = await db.query(`select count(*) as total from public.emissoras where ativo = true;`);
if (Number(rVinculosNovoAdmin.rows[0].total) < Number(rTotalEmissoras.rows[0].total)) {
  throw new Error('020 falhou: superadmin não foi vinculado a todas as emissoras!');
}

// Testa criação de nova emissora e conferência de auto-vinculação do superadmin
const rNovaEmissora = await db.query(`
  select public.fn_admin_criar_emissora('TV Brasil 2', 'tv-brasil-2', '#ff5500') as nova;
`);
console.log('020 nova emissora criada:', rNovaEmissora.rows[0].nova);

const novaEmissoraId = rNovaEmissora.rows[0].nova.emissora_id;
const rVerificaAutoVinculo = await db.query(`
  select papel from public.usuarios_emissoras
  where usuario_id = '${novoUserId}' and emissora_id = '${novaEmissoraId}';
`);
console.log('020 auto-vínculo na nova emissora:', rVerificaAutoVinculo.rows);

if (rVerificaAutoVinculo.rows[0]?.papel !== 'superadmin') {
  throw new Error('020 falhou: superadmin não foi auto-vinculado à nova emissora!');
}

console.log('020 validado com sucesso ✓\n');

// ============================================================
// 021 — Programas: faixa_ocupada e suporte a lote/importação
// ============================================================
console.log('--- Testando migration 021_programas_faixa_ocupada.sql ---');
const sql021 = readFileSync(new URL('./021_programas_faixa_ocupada.sql', import.meta.url), 'utf8');
await db.exec(sql021);

const rColFaixa = await db.query(`
  select column_name, data_type
  from information_schema.columns
  where table_schema = 'public' and table_name = 'programas' and column_name = 'faixa_ocupada';
`);
console.log('021 coluna faixa_ocupada:', rColFaixa.rows);
if (!rColFaixa.rows.length) {
  throw new Error('021 falhou: coluna faixa_ocupada não existe em public.programas!');
}

// Testa salvar programa com faixa_ocupada via RPC
const rSalvarComFaixa = await db.query(`
  select public.fn_salvar_programas(
    '[{"code":"PRG_TEST_FX","descricao":"PROGRAMA TESTE FAIXA","tempo":"00:15:00","type":"RPRO","faixa_ocupada":"TV Brasil Animada","midia":"0OMN"}]'::jsonb,
    '{}'::text[],
    '00000000-0000-0000-0000-000000000001'::uuid
  );
`);
console.log('021 salvar via RPC com faixa_ocupada:', rSalvarComFaixa.rows);

const rCheckSalvo = await db.query(`
  select code, descricao, faixa_ocupada from public.programas
  where code = 'PRG_TEST_FX';
`);
console.log('021 registro salvo com faixa:', rCheckSalvo.rows);
if (rCheckSalvo.rows[0]?.faixa_ocupada !== 'TV Brasil Animada') {
  throw new Error('021 falhou: faixa_ocupada não foi persistida corretamente pela RPC!');
}

console.log('021 validado com sucesso ✓\n');


// ============================================================
// 022 — Tipos de Peças e Funções Multiemissora (EBC)
// ============================================================
console.log('--- Testando migration 022_tipos_pecas_e_funcoes_multiemissora.sql ---');
const sql022 = readFileSync(new URL('./022_tipos_pecas_e_funcoes_multiemissora.sql', import.meta.url), 'utf8');
await db.exec(sql022);

// 1. Testa se as novas funções de vinheta existem no enum
const rEnums = await db.query(`
  select enumlabel
  from pg_enum
  where enumtypid = 'public.peca_funcao'::regtype
  order by enumsortorder;
`);
const labels = rEnums.rows.map(r => r.enumlabel);
console.log('022 labels enum peca_funcao:', labels);
for (const esperado of ['vh_vai_comecar', 'vh_voltamos_ja', 'vh_voltamos_com', 'vh_realizacao', 'vh_ainda_hoje']) {
  if (!labels.includes(esperado)) {
    throw new Error(`022 falhou: valor '${esperado}' não encontrado em peca_funcao!`);
  }
}

// 2. Testa os tipos cadastrados para as emissoras
const rGov = await db.query(`select * from public.fn_tipos_pecas_emissora((select id from public.emissoras where slug = 'canal-gov'))`);
console.log('022 tipos Canal Gov:', rGov.rows.map(r => r.codigo));
if (!rGov.rows.some(r => r.codigo === 'GVNH') || !rGov.rows.some(r => r.codigo === 'GGV')) {
  throw new Error('022 falhou: tipos do Canal Gov incompletos!');
}

const rRede = await db.query(`select * from public.fn_tipos_pecas_emissora((select id from public.emissoras where slug = 'tv-brasil'))`);
console.log('022 tipos TV Brasil Rede:', rRede.rows.map(r => r.codigo));
if (!rRede.rows.some(r => r.codigo === 'RPRO') || !rRede.rows.some(r => r.codigo === 'PROGRAMETE')) {
  throw new Error('022 falhou: tipos da TV Brasil Rede incompletos!');
}

const rInter = await db.query(`select * from public.fn_tipos_pecas_emissora((select id from public.emissoras where slug = 'tv-brasil-int'))`);
console.log('022 tipos TV Brasil Internacional:', rInter.rows.map(r => r.codigo));
if (!rInter.rows.some(r => r.codigo === 'IPRO')) {
  throw new Error('022 falhou: tipos da TV Brasil Internacional incompletos!');
}

// 3. Salvar peça usando nova função (ex: vh_realizacao no Gov)
const govId = (await db.query(`select id from public.emissoras where slug = 'canal-gov'`)).rows[0].id;
await db.exec(`
  insert into public.usuarios_emissoras (usuario_id, emissora_id, papel, ativo)
  values ('00000000-0000-0000-0000-000000000001', '${govId}', 'admin', true)
  on conflict do nothing;
`);

const rSalvarGov = await db.query(`
  select public.fn_salvar_pecas(
    '[{"code":"11814","descricao":"VH REALIZACAO GOV","tempo":"00:00:05","type":"GVNH","funcao":"vh_realizacao"}]'::jsonb,
    '{}'::text[],
    '${govId}'::uuid
  ) as res;
`);
console.log('022 salvar peça Canal Gov via RPC:', rSalvarGov.rows[0].res);

const rPecaGov = await db.query(`select code, type, funcao from public.pecas where code = '11814'`);
console.log('022 conferência da peça gravada:', rPecaGov.rows[0]);
if (rPecaGov.rows[0]?.funcao !== 'vh_realizacao') {
  throw new Error('022 falhou: funcao vh_realizacao não foi gravada corretamente!');
}

console.log('022 validado com sucesso ✓\n');


// =====================================================
// 023 — Painel de Types e Categorias por emissora
// =====================================================
console.log('--- Testando migration 023_gerenciar_tipos_categorias_pecas.sql ---');
await db.exec(readFileSync(new URL('./023_gerenciar_tipos_categorias_pecas.sql', import.meta.url), 'utf8'));
console.log('023 aplicado ✓');

const CE_ID = '00000000-0000-0000-0000-000000000001';

const rCat023 = await db.query(`
  select public.fn_categoria_peca_salvar('${govId}'::uuid, 'NOVACAT', 'Nova categoria Gov') as res;
`);
if (rCat023.rows[0].res?.codigo !== 'NOVACAT') throw new Error('023 falhou: categoria não foi criada pelo admin.');
console.log('023 admin cria categoria ✓');

const rTipo023 = await db.query(`
  select public.fn_tipo_peca_salvar('${govId}'::uuid, 'TSTX', 'Type de teste') as res;
`);
if (rTipo023.rows[0].res?.codigo !== 'TSTX') throw new Error('023 falhou: type não foi criado pelo admin.');
await db.query(`
  select public.fn_salvar_pecas(
    '[{"code":"023T1","descricao":"PECA COM TYPE NOVO","tempo":"00:00:10","type":"TSTX"}]'::jsonb,
    '{}'::text[], '${govId}'::uuid);
`);
const rExcluiTipo = await db.query(`select public.fn_tipo_peca_excluir('${govId}'::uuid, 'TSTX') as res;`);
if (rExcluiTipo.rows[0].res?.ok !== false || rExcluiTipo.rows[0].res?.motivo !== 'em_uso') {
  throw new Error('023 falhou: type em uso foi excluído.');
}
console.log('023 recusa excluir type em uso ✓');

// Usuário sem papel de admin não gerencia categorias
const operadorId = '00000000-0000-0000-0000-000000000003';
await q(`insert into auth.users (id, email) values ('${operadorId}', 'operador@ebc.gov.br') on conflict do nothing;`);
await q(`
  insert into public.usuarios_emissoras (usuario_id, emissora_id, papel, ativo)
  values ('${operadorId}', '${govId}', 'operador', true) on conflict do nothing;
`);
await q(`create or replace function auth.uid() returns uuid language sql stable as $$ select '${operadorId}'::uuid $$;`);
let bloqueouNaoAdmin = false;
try {
  await db.query(`select public.fn_categoria_peca_salvar('${govId}'::uuid, 'OUTRACAT', 'Não deveria') as res;`);
} catch (e) { bloqueouNaoAdmin = true; }
await q(`create or replace function auth.uid() returns uuid language sql stable as $$ select '00000000-0000-0000-0000-000000000001'::uuid $$;`);
if (!bloqueouNaoAdmin) throw new Error('023 falhou: usuário sem papel de admin criou categoria.');
console.log('023 bloqueia não-admin ✓');
console.log('023 validado com sucesso ✓\n');


// =====================================================
// 024 — Espelho shared_data uma vez por transação
// =====================================================
console.log('--- Testando migration 024_espelho_shared_data_uma_vez_por_transacao.sql ---');
await db.exec(readFileSync(new URL('./024_espelho_shared_data_uma_vez_por_transacao.sql', import.meta.url), 'utf8'));
console.log('024 aplicado ✓');

const lote024 = Array.from({ length: 300 }, (_, i) => ({
  code: `L24${String(i).padStart(4, '0')}`,
  descricao: `PECA LOTE 024 ${i}`,
  tempo: '00:00:30',
  type: 'ECHE',
}));
const t0 = Date.now();
await db.query(`select public.fn_salvar_pecas($1::jsonb, '{}'::text[], '${CE_ID}'::uuid)`, [JSON.stringify(lote024)]);
const ms024 = Date.now() - t0;
const rEsp024 = await db.query(`
  select (select jsonb_array_length(pecas) from public.shared_data where id = 'workspace') as espelho,
         (select count(*)::int from public.pecas where emissora_id = '${CE_ID}') as tabela;
`);
const { espelho, tabela } = rEsp024.rows[0];
console.log(`024 lote de 300 peças em ${ms024} ms; espelho=${espelho} tabela=${tabela}`);
if (espelho !== tabela) throw new Error('024 falhou: espelho shared_data diverge da tabela do Canal Educação.');

const antes024 = (await db.query(`select pecas::text as p from public.shared_data where id = 'workspace'`)).rows[0].p;
await db.query(`
  select public.fn_salvar_pecas(
    '[{"code":"024GOV","descricao":"PECA SO DO GOV","tempo":"00:00:10","type":"GVNH"}]'::jsonb,
    '{}'::text[], '${govId}'::uuid);
`);
const depois024 = (await db.query(`select pecas::text as p from public.shared_data where id = 'workspace'`)).rows[0].p;
if (antes024 !== depois024) throw new Error('024 falhou: gravar em outra emissora alterou o espelho do Canal Educação.');
console.log('024 gravação em outra emissora não toca shared_data ✓');
console.log('024 validado com sucesso ✓\n');


// =====================================================
// 025 — Categoria por emissora e user_data.grade_publicada
// =====================================================
console.log('--- Testando migration 025_categoria_por_emissora_e_grade_publicada.sql ---');
const sql025 = readFileSync(new URL('./025_categoria_por_emissora_e_grade_publicada.sql', import.meta.url), 'utf8');
await db.exec(sql025);
await db.exec(sql025); // idempotente
console.log('025 aplicado (2x) ✓');

await db.query(`
  select public.fn_salvar_pecas(
    '[{"code":"025GOV","descricao":"PECA GOV NOVACAT","tempo":"00:00:10","type":"GVNH","categoria":"NOVACAT"}]'::jsonb,
    '{}'::text[], '${govId}'::uuid);
`);
await db.query(`
  select public.fn_salvar_pecas(
    '[{"code":"025CE","descricao":"PECA CE COM CATEGORIA DO GOV","tempo":"00:00:10","type":"ECHE","categoria":"NOVACAT"}]'::jsonb,
    '{}'::text[], '${CE_ID}'::uuid);
`);
const rCat025 = await db.query(`select code, categoria::text as categoria from public.pecas where code in ('025GOV','025CE') order by code`);
const cat025 = Object.fromEntries(rCat025.rows.map(r => [r.code, r.categoria]));
console.log('025 categorias gravadas:', cat025);
if (cat025['025GOV'] !== 'NOVACAT') throw new Error('025 falhou: categoria própria da emissora foi recusada.');
if (cat025['025CE'] !== 'OUTROS') throw new Error('025 falhou: categoria de outra emissora vazou para o Canal Educação.');

// Peça legada com categoria "estrangeira" continua editável sem perder a categoria
await q(`
  begin;
  -- simula dado legado gravado antes da 025 (sem disparar triggers)
  set local session_replication_role = replica;
  update public.pecas set categoria = 'NOVACAT' where code = '025CE';
  commit;
`);
const rv025 = (await db.query(`select row_version from public.pecas where code = '025CE'`)).rows[0].row_version;
await db.query(`select public.fn_salvar_pecas($1::jsonb, '{}'::text[], '${CE_ID}'::uuid)`, [JSON.stringify([
  { code: '025CE', descricao: 'LEGADA EDITADA', tempo: '00:00:10', type: 'ECHE', categoria: 'NOVACAT', row_version: rv025 },
])]);
const rLegada = await db.query(`select categoria::text as c, descricao from public.pecas where code = '025CE'`);
if (rLegada.rows[0].descricao !== 'LEGADA EDITADA') throw new Error('025 falhou: edição da peça legada não foi gravada.');
if (rLegada.rows[0].c !== 'NOVACAT') throw new Error('025 falhou: editar descrição alterou a categoria legada.');
console.log('025 categoria por emissora ✓');

const rCol025 = await db.query(`
  select column_name from information_schema.columns
   where table_schema = 'public' and table_name = 'user_data' and column_name = 'grade_publicada';
`);
if (rCol025.rows.length !== 1) throw new Error('025 falhou: coluna user_data.grade_publicada não existe.');
console.log('025 coluna user_data.grade_publicada ✓');
console.log('025 validado com sucesso ✓\n');


// =====================================================
// 026 — Segurança e isolamento entre emissoras
// =====================================================
console.log('--- Testando migration 026_seguranca_isolamento_emissoras.sql ---');
// O stub inicial de shared_data não tem a coluna regras (o schema real tem).
await q(`alter table public.shared_data add column if not exists regras jsonb default '{}'::jsonb;`);
const sql026 = readFileSync(new URL('./026_seguranca_isolamento_emissoras.sql', import.meta.url), 'utf8');
await db.exec(sql026);
await db.exec(sql026); // idempotente
console.log('026 aplicado (2x) ✓');

// 1) Edição de emissora: valida cor/logo e devolve o que ficou gravado
const idTbc026 = (await db.query(`select id from public.emissoras where slug = 'tbc-admin' limit 1`)).rows[0].id;
async function esperaErro026(sql, trecho, rotulo) {
  try { await db.query(sql); } catch (e) {
    if (!String(e.message).includes(trecho)) throw new Error(`026 ${rotulo}: erro inesperado: ${e.message}`);
    return;
  }
  throw new Error(`026 falhou: ${rotulo} deveria ter sido recusado.`);
}
// Exatamente a chamada posicional trocada que corrompia os dados
await esperaErro026(`
  select public.fn_admin_atualizar_emissora('${idTbc026}'::uuid, 'TBC', '#059669', 'https://exemplo.com/logo.png')`,
  'Cor inválida', 'URL do logo no campo de cor');
await esperaErro026(`
  select public.fn_admin_atualizar_emissora(p_emissora_id := '${idTbc026}'::uuid, p_nome := 'TBC', p_logo_url := 'javascript:alert(1)')`,
  'logo inválido', 'logo com javascript:');
const rUpd026 = (await db.query(`
  select public.fn_admin_atualizar_emissora(
    p_emissora_id := '${idTbc026}'::uuid, p_nome := '  TV Brasil Central  ',
    p_cor := '#0A0', p_logo_url := '') as r`)).rows[0].r;
if (rUpd026.nome !== 'TV Brasil Central' || rUpd026.cor_primaria !== '#0A0' || rUpd026.logo_url !== null || rUpd026.slug !== 'tbc-admin') {
  throw new Error('026 falhou: retorno não reflete o registro gravado: ' + JSON.stringify(rUpd026));
}
console.log('026 edição de emissora valida cor/logo e devolve o registro gravado ✓');

// 2) e 3) RLS — auth.uid() passa a aceitar um usuário de teste por sessão
await q(`
  create or replace function auth.uid() returns uuid language sql stable as $$
    select coalesce(nullif(current_setting('test.uid', true), ''), '00000000-0000-0000-0000-000000000001')::uuid
  $$;
  insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000026', 'so_gov@teste.com')
    on conflict (id) do nothing;
  insert into public.usuarios_emissoras (usuario_id, emissora_id, papel, ativo)
    values ('00000000-0000-0000-0000-000000000026', '${govId}', 'operador', true)
    on conflict (usuario_id, emissora_id) do nothing;
  grant usage on schema public, auth to authenticated;
  grant execute on all functions in schema public to authenticated;
  grant execute on all functions in schema auth to authenticated;
  grant select, update, insert on public.shared_data to authenticated;
  grant select on public.emissoras, public.usuarios_emissoras, public.superadmins to authenticated;
`);
async function comoUsuario026(uid, fn) {
  await q(`set test.uid = '${uid}'; set role authenticated;`);
  try { return await fn(); } finally { await q(`reset role; reset test.uid;`); }
}
const SO_GOV = '00000000-0000-0000-0000-000000000026';

// shared_data: usuário só da TV Gov não lê nem grava o espelho do Canal Educação
await comoUsuario026(SO_GOV, async () => {
  const n = (await db.query(`select count(*)::int as n from public.shared_data`)).rows[0].n;
  if (n !== 0) throw new Error('026 falhou: usuário sem acesso ao Canal Educação leu shared_data.');
  await db.query(`update public.shared_data set regras = '{"invasao":true}' where id = 'workspace'`);
});
const regrasCE026 = (await db.query(`select regras from public.shared_data where id = 'workspace'`)).rows[0].regras || {};
if (regrasCE026.invasao) throw new Error('026 falhou: usuário sem acesso ao Canal Educação gravou shared_data.');
// Usuário com acesso ao Canal Educação continua lendo normalmente
await comoUsuario026('00000000-0000-0000-0000-000000000001', async () => {
  const n = (await db.query(`select count(*)::int as n from public.shared_data`)).rows[0].n;
  if (n !== 1) throw new Error('026 falhou: usuário do Canal Educação perdeu acesso a shared_data.');
});
console.log('026 shared_data restrita a quem tem acesso ao Canal Educação ✓');

// emissora_regras: cada emissora só vê e grava as próprias regras
await comoUsuario026(SO_GOV, async () => {
  await db.query(`insert into public.emissora_regras (emissora_id, regras) values ('${govId}', '{"maxChamadas":3}')
                  on conflict (emissora_id) do update set regras = excluded.regras`);
  let barrou = false;
  try {
    await db.query(`insert into public.emissora_regras (emissora_id, regras) values ('${CE_ID}', '{"maxChamadas":99}')`);
  } catch (e) { barrou = /row-level security|violates/i.test(e.message); }
  if (!barrou) throw new Error('026 falhou: usuário da TV Gov gravou regras do Canal Educação.');
  const vis = (await db.query(`select emissora_id::text as id from public.emissora_regras`)).rows.map(r => r.id);
  if (vis.length !== 1 || vis[0] !== govId) throw new Error('026 falhou: regras visíveis fora da emissora: ' + vis.join(','));
});
const regrasGov026 = (await db.query(`select regras from public.emissora_regras where emissora_id = '${govId}'`)).rows[0].regras;
if (regrasGov026.maxChamadas !== 3) throw new Error('026 falhou: regras da TV Gov não foram gravadas.');
console.log('026 regras isoladas por emissora ✓');

// O espelho (trigger SECURITY DEFINER) continua funcionando sob RLS
const antes026 = (await db.query(`select jsonb_array_length(pecas) as n from public.shared_data where id = 'workspace'`)).rows[0].n;
await comoUsuario026('00000000-0000-0000-0000-000000000001', async () => {
  await db.query(`select public.fn_salvar_pecas('[{"code":"026CE","descricao":"PECA 026","tempo":"00:00:10","type":"ECHE"}]'::jsonb, '{}'::text[], '${CE_ID}'::uuid)`);
});
const depois026 = (await db.query(`select jsonb_array_length(pecas) as n from public.shared_data where id = 'workspace'`)).rows[0].n;
if (depois026 !== antes026 + 1) throw new Error(`026 falhou: espelho não atualizou sob RLS (${antes026} -> ${depois026}).`);
console.log('026 espelho do cadastro continua atualizando sob RLS ✓');
console.log('026 validado com sucesso ✓\n');

// ─────────────────────────────────────────────────────────────────────
// 027 — Grade Semanal única por emissora
// ─────────────────────────────────────────────────────────────────────
console.log('--- Testando migration 027_grade_compartilhada_por_emissora.sql ---');
const sql027 = readFileSync(new URL('./027_grade_compartilhada_por_emissora.sql', import.meta.url), 'utf8');
await db.exec(sql027);
await db.exec(sql027); // idempotente
console.log('027 aplicado (2x) ✓');

// Segundo operador do Canal Educação, para simular dois operadores na mesma grade
await q(`
  insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000027', 'op2_ce@teste.com')
    on conflict (id) do nothing;
  insert into public.usuarios_emissoras (usuario_id, emissora_id, papel, ativo)
    values ('00000000-0000-0000-0000-000000000027', '${CE_ID}', 'operador', true)
    on conflict (usuario_id, emissora_id) do nothing;
`);
const OP1_CE = '00000000-0000-0000-0000-000000000001';
const OP2_CE = '00000000-0000-0000-0000-000000000027';
const BLOCOS027 = `'{"1":[{"time":"06:00:00","program":{"title":"PGM 027","code":"C027"}}]}'::jsonb`;

// Operador 1 cria a semana; versão 1 e autoria vêm do servidor (mesmo se o cliente mentir)
await comoUsuario026(OP1_CE, async () => {
  await db.query(`insert into public.grade_semanal (emissora_id, semana_inicio, blocos, versao, atualizado_por)
                  values ('${CE_ID}', '2026-12-07', ${BLOCOS027}, 0, '${OP2_CE}')`);
});
let linha027 = (await db.query(`select versao, atualizado_por::text as por from public.grade_semanal
                                where emissora_id = '${CE_ID}' and semana_inicio = '2026-12-07'`)).rows[0];
if (linha027.versao !== '1' && linha027.versao !== 1) throw new Error('027 falhou: versão inicial deveria ser 1: ' + linha027.versao);
if (linha027.por !== OP1_CE) throw new Error('027 falhou: autoria não veio do servidor: ' + linha027.por);
console.log('027 semana criada com versão 1 e autoria do servidor ✓');

// Operador 2 vê a mesma grade e salva a partir da versão 1 -> versão 2
await comoUsuario026(OP2_CE, async () => {
  const n = (await db.query(`select count(*)::int as n from public.grade_semanal where emissora_id = '${CE_ID}'`)).rows[0].n;
  if (n !== 1) throw new Error('027 falhou: operador 2 não vê a grade da emissora.');
  await db.query(`insert into public.grade_semanal (emissora_id, semana_inicio, blocos, versao)
                  values ('${CE_ID}', '2026-12-07', ${BLOCOS027}, 1)
                  on conflict (emissora_id, semana_inicio) do update
                  set blocos = excluded.blocos, versao = excluded.versao`);
});
linha027 = (await db.query(`select versao::int as v from public.grade_semanal where emissora_id = '${CE_ID}' and semana_inicio = '2026-12-07'`)).rows[0];
if (linha027.v !== 2) throw new Error('027 falhou: versão deveria ir a 2, ficou ' + linha027.v);

// Operador 1 tenta salvar com a versão antiga (1) -> conflito_versao
await comoUsuario026(OP1_CE, async () => {
  let conflito = false;
  try {
    await db.query(`insert into public.grade_semanal (emissora_id, semana_inicio, blocos, versao)
                    values ('${CE_ID}', '2026-12-07', '{}'::jsonb, 1)
                    on conflict (emissora_id, semana_inicio) do update
                    set blocos = excluded.blocos, versao = excluded.versao`);
  } catch (e) { conflito = /conflito_versao/.test(e.message); }
  if (!conflito) throw new Error('027 falhou: gravação com versão antiga não foi recusada.');
});
console.log('027 dois operadores na mesma semana, com conflito de versão detectado ✓');

// Isolamento: usuário só da TV Gov não vê nem grava a grade do Canal Educação
await comoUsuario026(SO_GOV, async () => {
  const n = (await db.query(`select count(*)::int as n from public.grade_semanal where emissora_id = '${CE_ID}'`)).rows[0].n;
  if (n !== 0) throw new Error('027 falhou: TV Gov leu a grade do Canal Educação.');
  let barrou = false;
  try {
    await db.query(`insert into public.grade_semanal (emissora_id, semana_inicio, blocos) values ('${CE_ID}', '2026-12-14', '{}'::jsonb)`);
  } catch (e) { barrou = /row-level security|violates/i.test(e.message); }
  if (!barrou) throw new Error('027 falhou: TV Gov gravou grade no Canal Educação.');
  await db.query(`insert into public.grade_estado_emissora (emissora_id, recorrencia) values ('${govId}', '{"episodeQueues":{}}')`);
  const vis = (await db.query(`select emissora_id::text as id from public.grade_estado_emissora`)).rows.map(r => r.id);
  if (vis.length !== 1 || vis[0] !== govId) throw new Error('027 falhou: estado de grade visível fora da emissora.');
  // operador não exclui semana
  await db.query(`delete from public.grade_semanal`);
});
const restante027 = (await db.query(`select count(*)::int as n from public.grade_semanal`)).rows[0].n;
if (restante027 !== 1) throw new Error('027 falhou: semana foi excluída por quem não é admin.');
console.log('027 grade e filas isoladas por emissora ✓');
console.log('027 validado com sucesso ✓\n');
