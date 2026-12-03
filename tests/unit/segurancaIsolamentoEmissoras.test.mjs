// Patch "Segurança e isolamento" (dez/2026):
//  - edição de emissora: cor/logo validados (a chamada posicional trocada
//    gravava a URL do logo como cor e a cor virava slug);
//  - regras de negócio por emissora (emissora_regras), sem herdar as do
//    Canal Educação;
//  - shared_data (espelho do Canal Educação) não alimenta outras emissoras;
//  - escape de TYPE/tempo vindos de CSV antes de ir para innerHTML.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const raiz = (p) => new URL(`../../${p}`, import.meta.url);
const CLOUD_SRC = readFileSync(raiz('cloud-sync.js'), 'utf8');
const APP_SRC = readFileSync(raiz('app.js'), 'utf8');
const GRADE_SRC = readFileSync(raiz('grade-editor.js'), 'utf8');
const ADMIN_SRC = readFileSync(raiz('src/ui/admin-painel.js'), 'utf8');
const SQL_026 = readFileSync(raiz('db/026_seguranca_isolamento_emissoras.sql'), 'utf8');

const CE = '00000000-0000-0000-0000-000000000001';
const TVBI = 'emissora-tvbi';

function extrairFuncao(src, assinatura) {
  const ini = src.indexOf(assinatura);
  if (ini < 0) throw new Error('não achei ' + assinatura);
  let i = src.indexOf('{', src.indexOf(')', ini));
  let nivel = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') nivel++;
    else if (src[i] === '}') { nivel--; if (nivel === 0) break; }
  }
  return src.slice(ini, i + 1);
}

function makeLocalStorage(inicial = {}) {
  const store = new Map(Object.entries(inicial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    _store: store,
  };
}

function carregarCloudSync({ emissoraId, local = {}, erroRegras = null } = {}) {
  const chamadas = [];
  const fakeSupabase = {
    from(table) {
      const b = {
        select() { return b; },
        eq() { return b; },
        async maybeSingle() { return { data: null }; },
        update(payload) { chamadas.push({ table, op: 'update', payload }); return b; },
        then(resolve) { resolve({ data: null, error: null }); },
        async upsert(payload, opts) {
          chamadas.push({ table, op: 'upsert', payload, opts });
          return { data: null, error: table === 'emissora_regras' ? erroRegras : null };
        },
      };
      return b;
    },
  };
  const ls = makeLocalStorage(local);
  const g = {
    document: { getElementById: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, textContent: '' }) },
    location: { href: '', reload() {} },
    addEventListener() {}, removeEventListener() {},
    CanalAuth: { getClient: () => fakeSupabase, onAuthChange() {}, resolveSession: async () => null },
    RoteiroPecasBridge: { async carregarCadastro() { return { pecas: [], programas: [] }; }, mergeCadastro: (l) => l },
    localStorage: ls,
    EmissoraContext: { getEmissoraAtivaId: () => emissoraId },
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout,
    WORKSPACE_ID: 'workspace-teste',
  };
  g.window = g;
  const body = `${CLOUD_SRC}
    function __test_setCurrentUser(u) { currentUser = u; }
    return { pushToCloud, marcarSyncPendente, haSyncPendente, lerRegrasLocaisRaw, chaveRegrasAtiva, gravarRegrasLocais, __test_setCurrentUser };`;
  const factory = new Function(
    'window', 'globalThis', 'document', 'location', 'CanalAuth',
    'RoteiroPecasBridge', 'localStorage', 'console', 'setTimeout', 'clearTimeout',
    'WORKSPACE_ID', 'EmissoraContext', body
  );
  const cs = factory.call(g, g, g, g.document, g.location, g.CanalAuth, g.RoteiroPecasBridge,
    ls, g.console, setTimeout, clearTimeout, g.WORKSPACE_ID, g.EmissoraContext);
  cs.__test_setCurrentUser({ id: 'user-1', email: 'op@teste.com' });
  return { cs, chamadas, ls };
}

describe('regras de negócio por emissora (cloud-sync)', () => {
  it('Canal Educação continua gravando as regras em shared_data', async () => {
    const { cs, chamadas } = carregarCloudSync({ emissoraId: CE, local: { [`roteiroRegras_${CE}`]: '{"maxChamadas":4}' } });
    await cs.pushToCloud();
    const up = chamadas.find(c => c.table === 'shared_data' && c.op === 'update');
    expect(up.payload.regras).toEqual({ maxChamadas: 4 });
    expect(chamadas.some(c => c.table === 'emissora_regras')).toBe(false);
  });

  it('TVBI grava as próprias regras em emissora_regras e não toca shared_data', async () => {
    const { cs, chamadas } = carregarCloudSync({ emissoraId: TVBI, local: { [`roteiroRegras_${TVBI}`]: '{"maxChamadas":2}' } });
    cs.marcarSyncPendente();
    await cs.pushToCloud();
    const up = chamadas.find(c => c.table === 'emissora_regras');
    expect(up.payload).toMatchObject({ emissora_id: TVBI, regras: { maxChamadas: 2 } });
    expect(up.opts).toEqual({ onConflict: 'emissora_id' });
    expect(chamadas.some(c => c.table === 'shared_data')).toBe(false);
    expect(cs.haSyncPendente()).toBe(false);
  });

  it('TVBI sem regras locais não envia "{}" por cima das regras da nuvem', async () => {
    const { cs, chamadas } = carregarCloudSync({ emissoraId: TVBI, local: { roteiroRegras: '{"doCanalEdu":true}' } });
    await cs.pushToCloud();
    expect(chamadas.some(c => c.table === 'emissora_regras' || c.table === 'shared_data')).toBe(false);
  });

  it('TVBI não herda a chave global legada do Canal Educação; Canal Educação herda', () => {
    const tvbi = carregarCloudSync({ emissoraId: TVBI, local: { roteiroRegras: '{"x":1}' } });
    expect(tvbi.cs.lerRegrasLocaisRaw()).toBeNull();
    const ce = carregarCloudSync({ emissoraId: CE, local: { roteiroRegras: '{"x":1}' } });
    expect(ce.cs.lerRegrasLocaisRaw()).toBe('{"x":1}');
  });

  it('banco sem a migration 026 (tabela ausente) não vira falha permanente', async () => {
    const { cs } = carregarCloudSync({
      emissoraId: TVBI,
      local: { [`roteiroRegras_${TVBI}`]: '{}' },
      erroRegras: { code: 'PGRST205', message: "Could not find the table 'public.emissora_regras' in the schema cache" },
    });
    cs.marcarSyncPendente();
    await cs.pushToCloud();
    expect(cs.haSyncPendente()).toBe(false);
  });

  it('erro real (RLS) em emissora_regras mantém a pendência', async () => {
    const { cs } = carregarCloudSync({
      emissoraId: TVBI,
      local: { [`roteiroRegras_${TVBI}`]: '{}' },
      erroRegras: { code: '42501', message: 'new row violates row-level security policy for table "emissora_regras"' },
    });
    cs.marcarSyncPendente();
    await cs.pushToCloud();
    expect(cs.haSyncPendente()).toBe(true);
  });

  it('gravar regras do Canal Educação mantém a chave global atualizada', () => {
    const { cs, ls } = carregarCloudSync({ emissoraId: CE });
    cs.gravarRegrasLocais({ a: 1 });
    expect(ls.getItem(`roteiroRegras_${CE}`)).toBe('{"a":1}');
    expect(ls.getItem('roteiroRegras')).toBe('{"a":1}');
    const t = carregarCloudSync({ emissoraId: TVBI });
    t.cs.gravarRegrasLocais({ b: 2 });
    expect(t.ls.getItem('roteiroRegras')).toBeNull();
  });

  it('tempo real de shared_data é ignorado fora do Canal Educação', () => {
    const rt = extrairFuncao(CLOUD_SRC, 'function setupRealtime(');
    const idxGuard = rt.indexOf('if (!ehCanalEduAtivo(emissoraAtivaIdSync())) return;');
    expect(idxGuard).toBeGreaterThan(-1);
    expect(idxGuard).toBeLessThan(rt.indexOf('RoteiroPecasBridge.mergeCadastro'));
  });
});

describe('app.js: loadRegras não aplica regras do Canal Educação em outra emissora', () => {
  function loadRegrasCom(emissoraId, store) {
    const src = extrairFuncao(APP_SRC, 'function getRegrasStorageKey(') + '\n' + extrairFuncao(APP_SRC, 'function loadRegras(');
    const ls = makeLocalStorage(store);
    return new Function('localStorage', 'EmissoraContext', 'REGRAS_DEFAULT', `${src}; return loadRegras();`)(
      ls, { getEmissoraAtivaId: () => emissoraId }, { padrao: true });
  }
  it('TVBI sem gravação própria usa os defaults', () => {
    expect(loadRegrasCom(TVBI, { roteiroRegras: '{"doCanalEdu":1}' })).toEqual({ padrao: true });
  });
  it('Canal Educação continua herdando a chave global legada', () => {
    expect(loadRegrasCom(CE, { roteiroRegras: '{"doCanalEdu":1}' })).toEqual({ padrao: true, doCanalEdu: 1 });
  });
});

describe('escape de conteúdo importado', () => {
  const escHtml = new Function(`${extrairFuncao(APP_SRC, 'function escHtml(')}; return escHtml;`)();
  const classeTipo = new Function(`${extrairFuncao(APP_SRC, 'function classeTipo(')}; return classeTipo;`)();
  const escGrade = new Function(`${extrairFuncao(GRADE_SRC, 'function escapeHtml(')}; return escapeHtml;`)();

  it('escHtml (Roteiro) escapa aspas simples e aceita null', () => {
    expect(escHtml(`<img src=x onerror='a'>`)).toBe('&lt;img src=x onerror=&#39;a&#39;&gt;');
    expect(escHtml(null)).toBe('');
  });

  it('TYPE do CSV não injeta atributos na classe do badge', () => {
    expect(classeTipo('VH" onmouseover="alert(1)')).toBe('VHonmouseoveralert1');
    expect(classeTipo('INTERPRO')).toBe('INTERPRO');
  });

  it('nenhum badge do Roteiro interpola TYPE ou tempo sem escape', () => {
    expect(APP_SRC).not.toMatch(/badge-\$\{(item|f)\.type\}/);
    expect(APP_SRC).not.toMatch(/>\$\{(item|p|f)\.(type|tempo)\}</);
  });

  it('escapeHtml (Grade) escapa aspas simples e mantém o zero', () => {
    expect(escGrade(`a'b`)).toBe('a&#39;b');
    expect(escGrade(0)).toBe('0');
    expect(escGrade(undefined)).toBe('');
  });
});

describe('edição de emissora', () => {
  const validar = new Function(`${extrairFuncao(ADMIN_SRC, 'function validarCorELogoEmissora(')}; return validarCorELogoEmissora;`)();

  it('recusa URL no campo de cor (a troca que corrompia os dados)', () => {
    expect(validar('https://exemplo.com/logo.png', null)).toMatch(/Cor inválida/);
  });
  it('recusa logo que não seja http(s)', () => {
    expect(validar('#0066cc', 'javascript:alert(1)')).toMatch(/https:/);
  });
  it('aceita cor hexadecimal e logo https', () => {
    expect(validar('#0A0', 'https://exemplo.com/l.png')).toBeNull();
    expect(validar('#0066cc', null)).toBeNull();
  });
  it('Painel Admin chama a RPC com parâmetros nomeados', () => {
    expect(ADMIN_SRC).toMatch(/fn_admin_atualizar_emissora',\s*\{\s*p_emissora_id:/);
  });
  it('migration 026 valida cor e logo no banco', () => {
    expect(SQL_026).toMatch(/Cor inválida/);
    expect(SQL_026).toMatch(/!~\* '\^https\?:\/\/'/);
  });
});
