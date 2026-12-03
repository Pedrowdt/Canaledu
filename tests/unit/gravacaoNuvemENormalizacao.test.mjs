// Correções do relatório de arquitetura (dez/2026):
//  4.1 Erros do Supabase eram ignorados ao salvar (tela dizia "Sincronizado ✓").
//  4.6 Importador e sincronização normalizavam títulos de formas diferentes.
//      Além disso, GradeEditorCore e GradeRoteiroSyncCore delegavam um para o
//      outro: com os dois carregados no navegador, a normalização entrava em
//      recursão infinita.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import GradeEditorCore from '../../src/core/gradeEditorCore.js';
import GradeRoteiroSyncCore from '../../src/core/gradeRoteiroSyncCore.js';
import GradeImportador from '../../src/core/gradeImportador.js';

const raiz = (p) => new URL(`../../${p}`, import.meta.url);
const CLOUD_SRC = readFileSync(raiz('cloud-sync.js'), 'utf8');
const GRADE_SRC = readFileSync(raiz('grade-editor.js'), 'utf8');

// ---------------------------------------------------------------------------
// Normalização única
// ---------------------------------------------------------------------------
describe('normalização de títulos compartilhada (importador = sincronização)', () => {
  const casos = [
    ['BAR [2ª]', 'BAR'],
    ["BAR 26'", 'BAR'],
    ['BAR_2', 'BAR'],
    ['ACAO E CIA', 'ACAO CIA'],
    ['AÇÃO & CIA', 'ACAO CIA'],
    ['RPRO SCIENTIA', 'SCIENTIA'],
    ['GPRO - SCIENTIA', 'SCIENTIA'],
    ['IPRO - REPÓRTER BRASIL', 'REPORTER BRASIL'],
    ['ADOLESCENTES E O MUNDO DIGITAL - CANAL EDUCAÇÃO', 'ADOLESCENTES O MUNDO DIGITAL'],
  ];

  it.each(casos)('"%s" normaliza igual nos três módulos', (titulo, esperado) => {
    const editor = GradeEditorCore.normalizarTituloGrade(titulo);
    expect(editor).toBe(esperado);
    expect(GradeRoteiroSyncCore.normalizarTituloCatalogo(titulo)).toBe(editor);
    expect(GradeImportador.normalizarTituloCatalogo(titulo)).toBe(editor);
  });

  it('com os módulos carregados como globais (como no navegador) não entra em recursão', () => {
    const ctx = { console };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    for (const f of ['src/core/gradeEditorCore.js', 'src/core/gradeRoteiroSyncCore.js', 'src/core/gradeImportador.js']) {
      vm.runInContext(readFileSync(raiz(f), 'utf8'), ctx);
    }
    const r = vm.runInContext(`[
      GradeEditorCore.normalizarTituloGrade('BAR [2ª]'),
      GradeRoteiroSyncCore.normalizarTituloCatalogo('RPRO SCIENTIA'),
      GradeImportador.normalizarTituloCatalogo('IPRO - REPÓRTER BRASIL'),
    ]`, ctx);
    expect(Array.from(r)).toEqual(['BAR', 'SCIENTIA', 'REPORTER BRASIL']);
  });
});

// ---------------------------------------------------------------------------
// cloud-sync.js: pushToCloud
// ---------------------------------------------------------------------------
function makeLocalStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
}

function carregarCloudSync({ erroUserData = null, erroShared = null, emissoraId = 'emissora-tvbi' } = {}) {
  const chamadas = [];
  const status = { textContent: '' };
  const fakeSupabase = {
    from(table) {
      const b = {
        _op: null,
        select() { return b; },
        eq(col, val) { chamadas.push({ table, op: 'eq', col, val }); return b; },
        async maybeSingle() { return { data: null }; },
        update(payload) {
          chamadas.push({ table, op: 'update', payload });
          b._op = 'update';
          return b;
        },
        then(resolve) {
          // update(...).eq(...) é "thenable" no supabase-js
          const error = table === 'shared_data' ? erroShared : erroUserData;
          resolve({ data: null, error });
        },
        async upsert(payload, opts) {
          chamadas.push({ table, op: 'upsert', payload, opts });
          return { data: null, error: table === 'user_data' ? erroUserData : erroShared };
        },
      };
      return b;
    },
  };
  const ls = makeLocalStorage();
  const g = {
    document: { getElementById: (id) => (id === 'sync-status' ? status : { style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, textContent: '' }) },
    location: { href: '', reload() {} },
    addEventListener() {},
    removeEventListener() {},
    CanalAuth: { getClient: () => fakeSupabase, onAuthChange() {}, resolveSession: async () => null },
    RoteiroPecasBridge: { async carregarCadastro() { return { pecas: [], programas: [] }; }, mergeCadastro: (l) => l },
    localStorage: ls,
    EmissoraContext: { getEmissoraAtivaId: () => emissoraId },
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout,
    clearTimeout,
    WORKSPACE_ID: 'workspace-teste',
  };
  g.window = g;
  const body = `${CLOUD_SRC}
    function __test_setCurrentUser(u) { currentUser = u; }
    return { pushToCloud, marcarSyncPendente, haSyncPendente, __test_setCurrentUser };`;
  const factory = new Function(
    'window', 'globalThis', 'document', 'location', 'CanalAuth',
    'RoteiroPecasBridge', 'localStorage', 'console', 'setTimeout', 'clearTimeout',
    'WORKSPACE_ID', 'EmissoraContext', body
  );
  const cs = factory.call(g, g, g, g.document, g.location, g.CanalAuth, g.RoteiroPecasBridge,
    ls, g.console, setTimeout, clearTimeout, g.WORKSPACE_ID, g.EmissoraContext);
  cs.__test_setCurrentUser({ id: 'user-1', email: 'op@teste.com' });
  return { cs, chamadas, status };
}

describe('cloud-sync: falhas de gravação não passam como sucesso', () => {
  it('com emissora ativa, grava user_data via upsert (cria a linha se não existir)', async () => {
    const { cs, chamadas } = carregarCloudSync();
    cs.marcarSyncPendente();
    await cs.pushToCloud();
    const up = chamadas.find(c => c.table === 'user_data' && c.op === 'upsert');
    expect(up).toBeDefined();
    expect(up.payload.user_id).toBe('user-1');
    expect(up.payload.emissora_id).toBe('emissora-tvbi');
    expect(up.opts).toEqual({ onConflict: 'user_id,emissora_id' });
    expect(chamadas.some(c => c.table === 'user_data' && c.op === 'update')).toBe(false);
    expect(cs.haSyncPendente()).toBe(false);
  });

  it('erro do Supabase em user_data mantém a pendência e não confirma a sincronização', async () => {
    const { cs } = carregarCloudSync({ erroUserData: { message: 'new row violates row-level security policy' } });
    cs.marcarSyncPendente();
    await cs.pushToCloud();
    expect(cs.haSyncPendente()).toBe(true);
  });

  it('erro do Supabase nas regras (shared_data) também mantém a pendência', async () => {
    // shared_data.regras é só do Canal Educação (migration 026).
    const { cs } = carregarCloudSync({ erroShared: { message: 'JWT expired' }, emissoraId: '00000000-0000-0000-0000-000000000001' });
    cs.marcarSyncPendente();
    await cs.pushToCloud();
    expect(cs.haSyncPendente()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// grade-editor.js: persistirGradeNaNuvem
// ---------------------------------------------------------------------------
function extrairPersistir() {
  const ini = GRADE_SRC.indexOf('async function persistirGradeNaNuvem(');
  expect(ini).toBeGreaterThan(-1);
  let i = GRADE_SRC.indexOf('{', ini);
  let nivel = 0;
  let fim = i;
  for (; fim < GRADE_SRC.length; fim++) {
    if (GRADE_SRC[fim] === '{') nivel++;
    else if (GRADE_SRC[fim] === '}') { nivel--; if (nivel === 0) break; }
  }
  const src = GRADE_SRC.slice(ini, fim + 1);
  return new Function(`${src}; return persistirGradeNaNuvem;`)();
}

function clienteGrade(respostas) {
  const enviados = [];
  return {
    enviados,
    from() {
      return {
        async upsert(payload, opts) {
          enviados.push({ payload, opts });
          return respostas.shift() || { error: null };
        },
      };
    },
  };
}

describe('Editor de Grade: salvar só diz "Salvo e Publicado" se a nuvem aceitou', () => {
  const persistir = extrairPersistir();
  const payload = { user_id: 'u', emissora_id: 'e', grade_by_day: { 1: {} }, grade_publicada: { rotulo: 'S49' } };

  it('sucesso devolve null', async () => {
    const c = clienteGrade([{ error: null }]);
    expect(await persistir(c, payload)).toBeNull();
    expect(c.enviados[0].opts).toEqual({ onConflict: 'user_id,emissora_id' });
  });

  it('erro do Supabase é devolvido em vez de ignorado', async () => {
    const c = clienteGrade([{ error: { message: 'JWT expired' } }]);
    const erro = await persistir(c, payload);
    expect(erro).toBeInstanceOf(Error);
    expect(erro.message).toContain('JWT expired');
  });

  it('sem a coluna grade_publicada (migration 025 pendente), tenta de novo sem ela', async () => {
    const c = clienteGrade([
      { error: { code: 'PGRST204', message: "Could not find the 'grade_publicada' column of 'user_data' in the schema cache" } },
      { error: null },
    ]);
    expect(await persistir(c, payload)).toBeNull();
    expect(c.enviados).toHaveLength(2);
    expect(c.enviados[1].payload.grade_publicada).toBeUndefined();
    expect(c.enviados[1].payload.grade_by_day).toEqual({ 1: {} });
  });

  it('salvarGrade não mostra "Salvo e Publicado" quando a nuvem falha', () => {
    const trecho = GRADE_SRC.slice(GRADE_SRC.indexOf('let falhaNuvem = null;'), GRADE_SRC.indexOf("setSyncStatus('Salvo e Publicado')"));
    expect(trecho).toContain('if (falhaNuvem)');
    expect(trecho).toContain('return;');
  });

  it('sincronização manual não recarrega a grade antiga da nuvem se o salvamento falhou', () => {
    const ini = GRADE_SRC.indexOf('window.sincronizarGradeManualmente');
    const trecho = GRADE_SRC.slice(ini, GRADE_SRC.indexOf('await carregarDadosEmissora();', ini));
    expect(trecho).toMatch(/if \(isDirty\) throw new Error/);
  });
});
