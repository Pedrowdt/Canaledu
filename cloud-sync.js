
function getRoteiroStorageKey(emissoraId) {
  if (emissoraId === undefined) {
    emissoraId = (typeof EmissoraContext !== 'undefined' && EmissoraContext.getEmissoraAtivaId)
      ? EmissoraContext.getEmissoraAtivaId()
      : null;
  }
  return emissoraId ? 'roteiroApp_' + emissoraId : 'roteiroApp';
}
function getPendingSyncStorageKey(emissoraId) {
  if (emissoraId === undefined) {
    emissoraId = (typeof EmissoraContext !== 'undefined' && EmissoraContext.getEmissoraAtivaId)
      ? EmissoraContext.getEmissoraAtivaId()
      : null;
  }
  return emissoraId ? 'roteiroSyncPending_' + emissoraId : 'roteiroSyncPending';
}
window.getRoteiroStorageKey = getRoteiroStorageKey;
// =====================================================
// CLOUD SYNC — Login + sincronização em nuvem (Supabase)
// Roteiro Canal Educação
// GNU GPL v3 · Canal Educação / MEC · 2026
//
// Este arquivo:
//  1) Mostra a tela de login e autentica via Supabase Auth.
//  2) Ao logar, baixa os dados da nuvem e os grava no
//     localStorage ANTES de carregar o resto do app —
//     assim app.js/pecas_dia.js/parts-store.js funcionam
//     exatamente como já funcionavam localmente, sem
//     precisar ser reescritos.
//  3) Depois disso, intercepta as gravações no localStorage
//     e replica em segundo plano para o Supabase:
//       - banco de peças/programas/grade/regras -> tabela
//         compartilhada (shared_data), visível a toda a equipe
//       - roteiro do dia e peças do dia -> tabela por usuário
//         (user_data), isolada por login
//  4) Escuta mudanças em tempo real na tabela compartilhada
//     para refletir edições de outros usuários sem precisar
//     recarregar a página.
//
// CONFIGURAÇÃO NECESSÁRIA: veja DEPLOY.md
// =====================================================

// SUPABASE_URL, SUPABASE_ANON_KEY e WORKSPACE_ID vêm de supabase-config.js
// (carregado antes deste arquivo no index.html) — preencha-os lá, uma vez só.
const PECAS_PROGRAMAS_PAGE = 'pecas-programas.html';

const SCRIPTS_TO_LOAD = [
  'grade_base.js',
  'data.js',
  'parts-store.js',
  'pecas_dia.js',
  'app.js',
  'banco-manager.js',
];

let supabaseClient = null;

// supabase-js NÃO lança exceção quando a gravação falha (RLS, sessão
// expirada, coluna inexistente, timeout): devolve { error }. Sem checar,
// a tela mostrava "Sincronizado ✓" e a marca de pendência era apagada.
function exigirSemErro(resultado, contexto) {
  if (resultado && resultado.error) {
    const err = resultado.error;
    const e = new Error(`${contexto}: ${err.message || err.details || err.code || 'erro desconhecido'}`);
    e.supabase = err;
    throw e;
  }
  return resultado;
}

// =====================================================
// REGRAS DE NEGÓCIO POR EMISSORA
// O Canal Educação continua em shared_data.regras (compatível com a main).
// As demais emissoras usam a tabela emissora_regras (migration 026), uma
// linha por emissora. Antes, todas liam e gravavam a mesma shared_data.regras
// e o ajuste feito numa emissora valia para todas.
// =====================================================
const CANAL_EDU_ID = '00000000-0000-0000-0000-000000000001';

function emissoraAtivaIdSync() {
  return (typeof EmissoraContext !== 'undefined' && EmissoraContext.getEmissoraAtivaId)
    ? EmissoraContext.getEmissoraAtivaId() : null;
}

function ehCanalEduAtivo(emissoraId) {
  return !emissoraId || emissoraId === CANAL_EDU_ID;
}

// Mesma chave usada por getRegrasStorageKey() em app.js; repetida aqui
// porque cloud-sync também roda nas telas que não carregam app.js.
function chaveRegrasAtiva(emissoraId) {
  if (emissoraId === undefined) emissoraId = emissoraAtivaIdSync();
  return emissoraId ? `roteiroRegras_${emissoraId}` : 'roteiroRegras';
}

// Retorna o JSON cru (string) ou null quando ainda não há regras locais.
function lerRegrasLocaisRaw(emissoraId) {
  if (emissoraId === undefined) emissoraId = emissoraAtivaIdSync();
  const proprio = localStorage.getItem(chaveRegrasAtiva(emissoraId));
  if (proprio != null) return proprio;
  // Só o Canal Educação herda a chave global legada.
  return ehCanalEduAtivo(emissoraId) ? localStorage.getItem('roteiroRegras') : null;
}

function gravarRegrasLocais(regras, emissoraId) {
  if (emissoraId === undefined) emissoraId = emissoraAtivaIdSync();
  const json = JSON.stringify(regras || {});
  gravarLocal(chaveRegrasAtiva(emissoraId), json);
  // Canal Educação mantém a chave global atualizada para telas/versões antigas.
  if (ehCanalEduAtivo(emissoraId) && chaveRegrasAtiva(emissoraId) !== 'roteiroRegras') {
    gravarLocal('roteiroRegras', json);
  }
}

// Banco sem a migration 026: a tabela ainda não existe. Não é falha de
// gravação; as regras ficam só neste navegador até a migration rodar.
function tabelaRegrasAusente(err) {
  if (!err) return false;
  const code = String(err.code || '');
  return code === '42P01' || code === 'PGRST205' || code === 'PGRST202'
    || /emissora_regras/i.test(String(err.message || '')) && /does not exist|schema cache|not find/i.test(String(err.message || ''));
}
let currentUser = null;
let scriptsLoaded = false;
let _origGetItem = typeof Storage !== 'undefined' ? Storage.prototype.getItem : null;
let _origSetItem = typeof Storage !== 'undefined' ? Storage.prototype.setItem : null;
let _origRemoveItem = typeof Storage !== 'undefined' ? Storage.prototype.removeItem : null;
let _pushTimer = null;
let _pushInFlight = false; // true durante o await do pushToCloud
let _editSeq = 0; // incrementado a cada edição local; usado para saber se uma edição nova chegou durante um push já em andamento

// Chave própria (não intercetada pelo patch de localStorage.setItem) que
// marca que existe uma edição de roteiro/peças do dia gravada localmente
// mas ainda não confirmada na nuvem. Sobrevive a um reload de página —
// diferente de uma flag em memória — porque é exatamente numa troca de
// página (Roteiro -> Peças e Programas -> Roteiro) que o app perde o
// estado em memória e precisa saber, ao recarregar, se pode confiar na
// versão que acabou de vir do servidor ou se o localStorage está à frente.
// Escritas "de serviço" (marca de pendência) nunca podem derrubar o app:
// se o disco estiver cheio, a marca é apenas ignorada (a próxima poda libera espaço).
function _gravarMarca(valor) {
  try { _origSetItem.call(localStorage, getPendingSyncStorageKey(), valor); }
  catch (e) { console.warn('cloud-sync: não foi possível gravar a marca de pendência', e); }
}

function marcarSyncPendente() {
  _gravarMarca('1');
}

function marcarSyncConfirmado() {
  _gravarMarca('0');
}

function haSyncPendente() {
  return localStorage.getItem(getPendingSyncStorageKey()) === '1';
}

// =====================================================
// GRAVAÇÃO LOCAL RESILIENTE (storage-guard.js)
// Causa raiz do erro "exceeded the quota": `roteiroApp` acumula todos os
// dias já montados e nunca era podado. Toda gravação de roteiroApp /
// roteiroRegras passa por aqui: retenção de histórico, poda por cota e,
// em último caso, cópia em memória — sem lançar exceção para o app.
// =====================================================
let _guard = null;

function _diaAberto() {
  // Dia em edição na tela: nunca pode ser podado, mesmo que seja antigo.
  try {
    if (typeof state !== 'undefined' && state && state.currentDate) {
      return [window.StorageGuard.chaveDia(state.currentDate)];
    }
  } catch (_) { /* state ainda não existe (boot) */ }
  return [];
}

function _aoEventoDeStorage(tipo, detalhe) {
  console.warn('[storage-guard]', tipo, detalhe);
  if (window.CanalLog) {
    CanalLog.registrar('storage_' + tipo, detalhe, { nivel: tipo === 'fallback_memoria' ? 'error' : 'warn' });
  }
  if (tipo === 'fallback_memoria') {
    setSyncStatus('Armazenamento do navegador cheio — seus dados seguem na nuvem. Limpe os dados do site se persistir.');
  } else if (tipo === 'poda_por_cota' || tipo === 'poda_preventiva' || tipo === 'poda_retencao') {
    setSyncStatus('Histórico antigo arquivado para liberar espaço (' + detalhe.total + ' dia(s)).');
  }
}

function getGuard() {
  if (_guard) return _guard;
  const SG = window.StorageGuard;
  if (!SG) return null; // módulo ausente: cai no caminho simples (try/catch)
  _guard = SG.criar({
    storage: {
      getItem: (k) => _origGetItem.call(localStorage, k),
      setItem: (k, v) => _origSetItem.call(localStorage, k, v),
      removeItem: (k) => _origRemoveItem.call(localStorage, k),
    },
    setItemOriginal: (k, v) => _origSetItem.call(localStorage, k, v),
    getItemOriginal: (k) => _origGetItem.call(localStorage, k),
    protegidos: _diaAberto,
    onEvento: _aoEventoDeStorage,
  });
  return _guard;
}

/** Substitui `_origSetItem.call(localStorage, ...)` nas gravações de dados. Nunca lança. */
function gravarLocal(key, value) {
  const g = getGuard();
  if (g) return g.setItem(key, value);
  try { _origSetItem.call(localStorage, key, value); return { ok: true }; }
  catch (e) { console.error('cloud-sync: falha ao gravar no localStorage', e); return { ok: false, erro: e }; }
}

function setSyncStatus(msg, show = true) {
  const el = document.getElementById('cloud-sync-status');
  if (!el) return;
  el.textContent = msg;
  el.style.display = show ? 'block' : 'none';
}

function showLoginError(msg) {
  const el = document.getElementById('login-error');
  if (el) el.textContent = msg || '';
}

// =====================================================
// LOGIN
// =====================================================
async function cloudSyncLogin() {
  const email    = document.getElementById('login-email').value;
  const password = document.getElementById('login-password').value;
  const btn      = document.getElementById('login-submit');
  showLoginError('');

  btn.disabled = true;
  btn.textContent = 'Entrando...';

  try {
    // Toda a autenticação passa por CanalAuth (auth.js): validação do
    // formulário, tradução das mensagens de erro e sessão compartilhada
    // com a tela de Peças e Programas.
    const { user } = await CanalAuth.signIn(email, password);
    await onAuthenticated(user);
  } catch (e) {
    console.error('[login]', e);
    showLoginError(e.message);
    btn.disabled = false;
    btn.textContent = 'Entrar';
  }
}

function addLogoutUI(email) {
  const status = document.getElementById('cloud-sync-status');
  if (!status) return;
  status.style.display = 'block';
  status.innerHTML = '';

  const span = document.createElement('span');
  span.textContent = email + ' · ';

  const link = document.createElement('a');
  link.href = '#';
  link.textContent = 'Sair';
  link.style.color = 'inherit';
  link.onclick = async (e) => {
    e.preventDefault();
    // Encerra a sessão única (vale para as duas telas) e recarrega,
    // garantindo que nenhum dado da equipe fique em tela após o logout.
    await CanalAuth.signOut();
    location.reload();
  };

  status.appendChild(span);
  status.appendChild(link);
}

// =====================================================
// CARREGA OS SCRIPTS DO APP NA ORDEM ORIGINAL
// (só depois que os dados da nuvem já estão no localStorage)
// =====================================================
function getScriptSrcWithVersion(src) {
  const version = (typeof window !== 'undefined' && window.APP_VERSION)
    ? String(window.APP_VERSION).trim()
    : '';
  if (!version) return src;
  const sep = src.includes('?') ? '&' : '?';
  return `${src}${sep}v=${encodeURIComponent(version)}`;
}

function loadScriptsSequentially() {
  return SCRIPTS_TO_LOAD.reduce(
    (promise, src) =>
      promise.then(
        () =>
          new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = getScriptSrcWithVersion(src);
            s.onload = resolve;
            s.onerror = () => reject(new Error('Falha ao carregar ' + src));
            document.body.appendChild(s);
          })
      ),
    Promise.resolve()
  );
}

// =====================================================
// BUSCA DADOS DA NUVEM E MESCLA NO localStorage
// =====================================================
async function fetchAndMergeCloudData(user) {
  const { data: shared } = await supabaseClient
    .from('shared_data')
    .select('*')
    .eq('id', WORKSPACE_ID)
    .maybeSingle();

  // FONTE DA VERDADE do banco de peças/programas: as tabelas relacionais
  // preenchidas pela tela "Peças e Programas". A ponte cai para o espelho
  // shared_data automaticamente apenas para o Canal Educação.
  const emissoraAtivaId = (typeof EmissoraContext !== 'undefined' && EmissoraContext.getEmissoraAtivaId)
    ? EmissoraContext.getEmissoraAtivaId() : null;
  const ehCanalEdu = !emissoraAtivaId || emissoraAtivaId === '00000000-0000-0000-0000-000000000001';

  const cadastro = await RoteiroPecasBridge.carregarCadastro({
    client: supabaseClient,
    sharedRow: ehCanalEdu ? shared : null,
    workspaceId: WORKSPACE_ID,
    emissoraId: emissoraAtivaId,
  });
  console.info('[cloud-sync] cadastro carregado de:', cadastro.origem,
    '· peças:', cadastro.pecas.length, '· programas:', cadastro.programas.length);
  let userQuery = supabaseClient.from('user_data').select('*').eq('user_id', user.id);
  if (emissoraAtivaId) userQuery = userQuery.eq('emissora_id', emissoraAtivaId);
  const { data: userRow } = await userQuery.maybeSingle();


  const _chaveAtiva = typeof getRoteiroStorageKey === 'function' ? getRoteiroStorageKey() : 'roteiroApp';
  const localRaw    = JSON.parse(localStorage.getItem(_chaveAtiva) || '{}');
  const localRegras = JSON.parse(lerRegrasLocaisRaw(emissoraAtivaId) || '{}');

  const sharedEmpty  = !cadastro.pecas.length && !cadastro.programas.length;
  const localHasData = (localRaw.pecas && localRaw.pecas.length) || (localRaw.programas && localRaw.programas.length);

  const merged = {};

  if (ehCanalEdu && sharedEmpty && localHasData) {
    // Primeiro acesso apenas para Canal Educação legado: usamos os dados locais
    // como ponto de partida do banco compartilhado da equipe.
    merged.pecas           = localRaw.pecas || [];
    merged.programas       = localRaw.programas || [];
    merged.grade           = localRaw.grade || {};
    merged.gradeByDay      = localRaw.gradeByDay || {};
    merged.gradeOrder      = localRaw.gradeOrder || {};
    merged.gradeOrderByDay = localRaw.gradeOrderByDay || {};

    const rSeed = await supabaseClient.from('shared_data').upsert({
      id: WORKSPACE_ID,
      pecas: merged.pecas,
      programas: merged.programas,
      regras: localRegras,
      updated_by: user.id,
      updated_at: new Date().toISOString(),
    });
    if (rSeed && rSeed.error) console.warn('cloud-sync: falha ao semear shared_data', rSeed.error);

    gravarRegrasLocais(localRegras, emissoraAtivaId);
  } else {
    // Cadastro manda: o que veio das tabelas relacionais substitui o
    // snapshot local. Para outras emissoras, basePecas/baseProgramas é vazio para
    // nunca herdar o banco do Canal Educação nem resíduo contaminado local.
    const basePecas = ehCanalEdu ? (localRaw.pecas || []) : [];
    const baseProgramas = ehCanalEdu ? (localRaw.programas || []) : [];
    const unidoInicial = RoteiroPecasBridge.mergeCadastro(
      { pecas: basePecas, programas: baseProgramas },
      cadastro,
      null,
      { emissoraId: emissoraAtivaId }
    );
    merged.pecas           = unidoInicial.pecas;
    merged.programas       = unidoInicial.programas;

    if (ehCanalEdu) {
      gravarRegrasLocais(shared?.regras || {}, emissoraAtivaId);
    } else {
      // Outras emissoras: regras próprias em emissora_regras. Nunca herdam
      // shared_data.regras (que pertence ao Canal Educação).
      const rRegrasEm = await supabaseClient
        .from('emissora_regras')
        .select('regras')
        .eq('emissora_id', emissoraAtivaId)
        .maybeSingle();
      if (rRegrasEm && rRegrasEm.error) {
        if (!tabelaRegrasAusente(rRegrasEm.error)) {
          console.warn('cloud-sync: falha ao carregar regras da emissora', rRegrasEm.error);
        }
      } else if (rRegrasEm && rRegrasEm.data && rRegrasEm.data.regras) {
        gravarRegrasLocais(rRegrasEm.data.regras, emissoraAtivaId);
      }
    }
  }

  // Grade agora é por usuário (user_data), permitindo que operadores diferentes
  // importem semanas diferentes simultaneamente sem um sobrepor a do outro.
  // Fallback em cascata: user_data -> localStorage -> shared_data legado.
  const gradeLegadaPermitida = emissoraAtivaId === '00000000-0000-0000-0000-000000000001';
  const gradeLocalLegada = gradeLegadaPermitida && sharedEmpty && localHasData;
  const userGrade           = userRow?.grade || (gradeLocalLegada ? (localRaw.grade || {}) : (gradeLegadaPermitida ? (shared?.grade || {}) : {}));
  const userGradeByDay      = userRow?.grade_by_day || (gradeLocalLegada ? (localRaw.gradeByDay || {}) : (gradeLegadaPermitida ? (shared?.grade_by_day || {}) : {}));
  const userGradeOrder      = userRow?.grade_order || (gradeLocalLegada ? (localRaw.gradeOrder || {}) : (gradeLegadaPermitida ? (shared?.grade_order || {}) : {}));
  const userGradeOrderByDay = userRow?.grade_order_by_day || (gradeLocalLegada ? (localRaw.gradeOrderByDay || {}) : (gradeLegadaPermitida ? (shared?.grade_order_by_day || {}) : {}));

  // Aqui mora o bug relatado: "saio para Peças e Programas e quando volto,
  // sumiu o roteiro". `userRow.roteiros` é o último snapshot que CONSEGUIU
  // ser enviado — se a página anterior foi fechada/trocada antes do debounce
  // de 900ms (patchLocalStorage) terminar de enviar, a nuvem fica desatualizada
  // em relação ao que já estava salvo no localStorage. Sem essa checagem, a
  // nuvem sempre "ganhava" mesmo estando mais velha, apagando o trabalho local.
  //
  // `haSyncPendente()` é gravada de forma síncrona a cada edição (antes do
  // debounce), então sobrevive a um recarregamento de página: se ela ainda
  // estiver marcada aqui, é sinal de que o último push nunca foi confirmado
  // e o localStorage está à frente da nuvem — nesse caso o local vence.
  const localVenceRoteiro = haSyncPendente();
  merged.roteiros        = localVenceRoteiro ? (localRaw.roteiros        || userRow?.roteiros        || {}) : (userRow?.roteiros        || localRaw.roteiros        || {});
  merged.pecasDia        = localVenceRoteiro ? (localRaw.pecasDia        || userRow?.pecas_dia       || {}) : (userRow?.pecas_dia       || (ehCanalEdu ? (localRaw.pecasDia || {}) : {}) || {});
  merged.grade           = localVenceRoteiro ? (localRaw.grade           || userGrade                || {}) : (userGrade                || localRaw.grade           || {});
  merged.gradeByDay      = localVenceRoteiro ? (localRaw.gradeByDay      || userGradeByDay           || {}) : (userGradeByDay           || localRaw.gradeByDay      || {});
  merged.gradeOrder      = localVenceRoteiro ? (localRaw.gradeOrder      || userGradeOrder           || {}) : (userGradeOrder           || localRaw.gradeOrder      || {});
  merged.gradeOrderByDay = localVenceRoteiro ? (localRaw.gradeOrderByDay || userGradeOrderByDay      || {}) : (userGradeOrderByDay      || localRaw.gradeOrderByDay || {});
  merged.pecasFixas      = localRaw.pecasFixas || [];
  // Preserva metadados de identificação da semana ativa da grade (período X a Y)
  merged.gradeSemanalInfo = localRaw.gradeSemanalInfo || (merged.gradeByDay && merged.gradeByDay._info) || null;
  if (merged.gradeSemanalInfo && merged.gradeByDay && !merged.gradeByDay._info) {
    merged.gradeByDay._info = merged.gradeSemanalInfo;
  }
  // Preserva metadados de publicação da grade e versões sincronizadas por data
  merged.gradePublicadaInfo = localRaw.gradePublicadaInfo || userRow?.grade_publicada || null;
  merged._metaGradePorData  = localRaw._metaGradePorData || {};
  // Preserva caches de blocos que o Editor de Grade grava só localmente.
  // Sem isto, a regravação de `merged` abaixo apagava gradeBlocksByDay e
  // gradePublicadaBlocksByDay e o Roteiro dizia "nenhuma grade encontrada".
  merged.gradeBlocksByDay          = localRaw.gradeBlocksByDay || null;
  merged.gradePublicadaBlocksByDay = localRaw.gradePublicadaBlocksByDay || null;
  merged.gradesPorSemana           = localRaw.gradesPorSemana || {};
  merged.gradesPorSemanaMeta       = localRaw.gradesPorSemanaMeta || {};
  merged.gradesPublicadasPorSemana = localRaw.gradesPublicadasPorSemana || {};
  // Grade única da emissora (migration 027): o Roteiro enxerga a grade
  // publicada por qualquer operador da emissora, não só a deste navegador.
  if (typeof GradeCompartilhadaCore !== 'undefined' && emissoraAtivaId) {
    try {
      const semanas = await GradeCompartilhadaCore.carregarSemanas(supabaseClient, emissoraAtivaId);
      if (semanas.ok) GradeCompartilhadaCore.mesclarSemanasNoSaved(merged, semanas.linhas);
      else if (semanas.erro) console.warn('cloud-sync: falha ao carregar a grade da emissora', semanas.erro);
    } catch (err) {
      console.warn('cloud-sync: falha ao carregar a grade da emissora', err);
    }
  }
  merged.semanasCustom             = localRaw.semanasCustom || {};
  if (localRaw.semanaDataBase !== undefined)     merged.semanaDataBase     = localRaw.semanaDataBase;
  if (localRaw.semanaCustomNumero !== undefined) merged.semanaCustomNumero = localRaw.semanaCustomNumero;

  // Aplica a política de retenção ANTES de gravar: é aqui que o JSON gigante
  // vindo da nuvem (user_data.roteiros) quebrava o primeiro boot num navegador novo.
  const _chaveApp = typeof getRoteiroStorageKey === 'function' ? getRoteiroStorageKey() : 'roteiroApp';
  gravarLocal(_chaveApp, JSON.stringify(merged));
  const _ret = getGuard() && getGuard().aplicarRetencao();
  if (_ret && _ret.total) {
    // Reflete a poda em `merged` para o upsert inicial (abaixo) não reenviar o histórico descartado.
    const podado = JSON.parse(localStorage.getItem(_chaveApp) || '{}');
    merged.roteiros = podado.roteiros || {};
    merged.pecasDia = podado.pecasDia || {};
  }

  if (!userRow) {
    const emissoraUpsertId = (typeof EmissoraContext !== 'undefined' && EmissoraContext.getEmissoraAtivaId)
      ? EmissoraContext.getEmissoraAtivaId() : '00000000-0000-0000-0000-000000000001';
    const rIni = await supabaseClient.from('user_data').upsert({
      user_id: user.id,
      emissora_id: emissoraUpsertId,
      roteiros: merged.roteiros,
      pecas_dia: merged.pecasDia,
      grade: merged.grade,
      grade_by_day: merged.gradeByDay,
      grade_order: merged.gradeOrder,
      grade_order_by_day: merged.gradeOrderByDay,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id,emissora_id' });
    if (rIni && rIni.error) {
      // Não derruba o boot: os dados locais seguem valendo e ficam
      // marcados como pendentes para o próximo push tentar de novo.
      console.warn('cloud-sync: falha ao criar user_data inicial', rIni.error);
      marcarSyncPendente();
      setSyncStatus('Falha ao sincronizar: ' + (rIni.error.message || 'erro no servidor'));
    }
  } else if (localVenceRoteiro) {
    // O local venceu porque o push anterior não foi confirmado — tenta
    // enviar de novo agora, em vez de esperar a próxima edição do usuário
    // (que pode nunca vir, se ele só estiver consultando o roteiro).
    pushToCloud();
  }
}

// =====================================================
// INTERCEPTA GRAVAÇÕES NO localStorage E REPLICA NA NUVEM
// =====================================================
function patchLocalStorage() {
  // getItem/removeItem passam pelo guard para que, se o disco estiver cheio e
  // o valor tiver ido para a cópia em memória, o app continue lendo o dado mais recente.
  const g = getGuard();
  if (g) {
    localStorage.getItem = (key) => g.getItem(key);
    localStorage.removeItem = (key) => g.removeItem(key);
  }
  localStorage.setItem = function (key, value) {
    // Antes: _origSetItem.call(localStorage, key, value) lançava QuotaExceededError
    // e derrubava a edição. Agora: retenção + poda por cota + fallback, sem exceção.
    gravarLocal(key, value);
    if (key === getRoteiroStorageKey() || key === 'roteiroRegras' || key === chaveRegrasAtiva()) {
      // Marca "pendente" JÁ AQUI, antes do debounce — se a página for
      // trocada (Roteiro -> Peças e Programas) nos próximos 900ms, essa
      // marca persiste no localStorage e avisa a próxima carga da página
      // de que a nuvem pode estar desatualizada em relação a este edit.
      marcarSyncPendente();
      _editSeq++;
      clearTimeout(_pushTimer);
      _pushTimer = setTimeout(() => {
        _pushTimer = null;
        pushToCloud();
      }, 900);
    }
  };
}

// Cancela o debounce e envia agora mesmo. Usado antes de qualquer navegação
// para outra página (troca de tela ou fechamento da aba), para não perder
// uma edição feita nos últimos 900ms — a causa raiz de "sumiu o roteiro"
// ao ir para Peças e Programas e voltar.
function flushPendingSync() {
  if (_pushTimer) {
    clearTimeout(_pushTimer);
    _pushTimer = null;
  }
  if (!currentUser) return Promise.resolve();
  return pushToCloud();
}

// Há uma escrita local (grade/regras) agendada ou em andamento para a
// nuvem. Enquanto isso for verdade, uma atualização remota não pode
// substituir a grade local inteira — apagaria a mudança que este usuário
// acabou de fazer e ainda não teve chance de enviar. (peças/programas não
// precisam dessa guarda: RoteiroPecasBridge.mergeCadastro já funde com o
// que está pendente em vez de sobrescrever.)
function temAlteracoesPendentes() {
  return _pushTimer !== null || _pushInFlight;
}

async function pushToCloud() {
  if (!currentUser) return;
  // Marca em andamento ANTES do primeiro await: enquanto isso, o handler de
  // tempo real (abaixo) não pode aplicar um snapshot remoto de grade por
  // cima do que está sendo enviado agora nem do que ainda não terminou de subir.
  _pushInFlight = true;
  const seqAtStart = _editSeq; // se uma edição nova chegar durante os awaits abaixo, isso muda
  const emissoraPushId = (typeof EmissoraContext !== 'undefined' && EmissoraContext.getEmissoraAtivaId)
    ? EmissoraContext.getEmissoraAtivaId() : null;
  const app    = JSON.parse(localStorage.getItem(getRoteiroStorageKey(emissoraPushId)) || '{}');
  const regrasRaw = lerRegrasLocaisRaw(emissoraPushId);
  const regras = JSON.parse(regrasRaw || '{}');
  const pushCanalEdu = ehCanalEduAtivo(emissoraPushId);

  setSyncStatus('Sincronizando...');
  try {
    if (pushCanalEdu) {
      const rRegras = await supabaseClient
        .from('shared_data')
        .update({
          // pecas/programas NÃO vão mais daqui: o cadastro relacional
          // (tela Peças e Programas) é a fonte da verdade e chega em
          // shared_data pelo espelho no banco.
          // grade também NÃO vai mais daqui: cada usuário salva sua própria
          // grade em user_data para que operadores em semanas distintas não colidam.
          regras: regras,
          updated_by: currentUser.id,
          updated_at: new Date().toISOString(),
        })
        .eq('id', WORKSPACE_ID);
      exigirSemErro(rRegras, 'regras (shared_data)');
    } else if (regrasRaw != null) {
      // Só envia quando há regras locais desta emissora: um '{}' vazio
      // apagaria na nuvem regras que este navegador ainda não baixou.
      const rRegrasEm = await supabaseClient.from('emissora_regras').upsert({
        emissora_id: emissoraPushId,
        regras: regras,
        updated_by: currentUser.id,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'emissora_id' });
      if (rRegrasEm && rRegrasEm.error && tabelaRegrasAusente(rRegrasEm.error)) {
        console.warn('cloud-sync: tabela emissora_regras ausente (aplique a migration 026); regras mantidas só neste navegador.');
      } else {
        exigirSemErro(rRegrasEm, 'regras (emissora_regras)');
      }
    }

    const dadosUsuario = {
      roteiros: app.roteiros || {},
      pecas_dia: app.pecasDia || {},
      grade: app.grade || {},
      grade_by_day: app.gradeByDay || {},
      grade_order: app.gradeOrder || {},
      grade_order_by_day: app.gradeOrderByDay || {},
      updated_at: new Date().toISOString(),
    };
    let rUser;
    if (emissoraPushId) {
      // upsert em vez de update: se a linha desta emissora ainda não existe,
      // o update afetava zero linhas e mesmo assim "dava certo".
      rUser = await supabaseClient.from('user_data').upsert(
        Object.assign({ user_id: currentUser.id, emissora_id: emissoraPushId }, dadosUsuario),
        { onConflict: 'user_id,emissora_id' }
      );
    } else {
      rUser = await supabaseClient.from('user_data').update(dadosUsuario).eq('user_id', currentUser.id);
    }
    exigirSemErro(rUser, 'roteiro (user_data)');

    if (window.CadastroSync) await CadastroSync.flush().catch(() => {});
    if (window.CanalLog) CanalLog.registrar('roteiro_sincronizado', { grade: Object.keys(app.grade || {}).length });
    // Só marca como confirmado se NENHUMA edição nova chegou enquanto este
    // push estava em andamento (os awaits acima). Se chegou, o próprio
    // patchLocalStorage já marcou "pendente" de novo e reagendou outro
    // push — aquele, sim, vai poder confirmar quando terminar.
    if (_editSeq === seqAtStart) marcarSyncConfirmado();
    setSyncStatus('Sincronizado ✓ · ' + currentUser.email);
  } catch (e) {
    console.warn('cloud-sync: falha ao sincronizar', e);
    if (window.CanalLog) CanalLog.registrar('roteiro_sync_falhou', { mensagem: e.message || String(e) }, { nivel: 'error' });
    setSyncStatus(e && e.supabase
      ? 'Falha ao sincronizar: ' + (e.supabase.message || 'erro no servidor')
      : 'Falha ao sincronizar (verifique a internet)');
  } finally {
    _pushInFlight = false;
  }
}

// =====================================================
// TEMPO REAL — reflete edições de outros usuários no
// banco compartilhado (peças, programas, grade, regras)
// =====================================================
function setupRealtime() {
  supabaseClient
    .channel('shared_data_changes')
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'shared_data', filter: `id=eq.${WORKSPACE_ID}` },
      (payload) => {
        if (!payload.new || payload.new.updated_by === currentUser.id) return; // ignora a própria escrita
        // shared_data é o espelho do Canal Educação: não pode alimentar
        // peças, programas nem regras de outra emissora.
        if (!ehCanalEduAtivo(emissoraAtivaIdSync())) return;

        const appStorageKey = getRoteiroStorageKey();
        const app = JSON.parse(localStorage.getItem(appStorageKey) || '{}');
        // Peças/programas passam SEMPRE pela ponte: ela une o que veio da
        // nuvem com o que este usuário ainda não sincronizou. Atribuir
        // payload.new.pecas direto apagava da tela peças locais (e as do
        // outro usuário, quando o espelho JSONB estava atrasado).
        //
        // `origem: 'shared_data'` é essencial: este payload é o ESPELHO JSONB,
        // que o trigger preenche depois da escrita relacional e que também
        // chega em updates que só mexeram na grade. Ele atrasa e pode vir
        // incompleto — tratá-lo como verdade absoluta fazia a ponte remover
        // por ausência peças que existem no cadastro. Aqui ele só ACRESCENTA
        // e atualiza; nunca apaga.
        const cadastroEspelho = {
          pecas: payload.new.pecas || [],
          programas: payload.new.programas || [],
          origem: 'shared_data',
          autoritativo: false,
        };
        const unido = RoteiroPecasBridge.mergeCadastro(app, cadastroEspelho);

        app.pecas     = unido.pecas;
        app.programas = unido.programas;

        if (temAlteracoesPendentes()) {
          // Não sobrescreve a grade/regras locais: a gravação pendente
          // deste usuário vai subir em cima do que acabou de chegar (mesma
          // linha shared_data) e o próprio pushToCloud não apaga o que
          // outro usuário só precisa ver após a tela recarregar. Evita
          // apagar uma edição de grade feita há poucos instantes e ainda
          // não enviada — a mesma causa raiz que fazia peças "sumirem".
          gravarLocal(appStorageKey, JSON.stringify(app));
          if (typeof state !== 'undefined') {
            state.pecas     = app.pecas;
            state.programas = app.programas;
          }
          if (window.CanalLog) {
            CanalLog.registrar('roteiro_sync_adiado', { motivo: 'alteracao_remota_com_edicao_local_pendente' }, { nivel: 'warn' });
          }
          setSyncStatus('Atualização remota recebida — aplicando após sua edição...');
          if (typeof renderAll === 'function') renderAll();
          return;
        }

        // Grade agora é por usuário (user_data), portanto alterações em
        // shared_data vindas de outro usuário NÃO alteram a grade deste usuário.
        gravarLocal(appStorageKey, JSON.stringify(app));
        gravarRegrasLocais(payload.new.regras || {});

        if (typeof state !== 'undefined') {
          state.pecas     = app.pecas;
          state.programas = app.programas;
        }
        if (window.CanalLog) {
          CanalLog.registrar('roteiro_atualizado_por_outro_usuario', {
            por: payload.new.updated_by || null,
            pecas: app.pecas.length,
            programas: app.programas.length,
          });
        }
        if (typeof REGRAS !== 'undefined') {
          Object.assign(REGRAS, payload.new.regras || {});
        }
        if (typeof renderAll === 'function') renderAll();

        setSyncStatus('Atualizado por outro usuário ✓');
      }
    )
    .subscribe();

  // Tempo real do CADASTRO (tabelas relacionais). Sem isto, uma peça
  // cadastrada por outro usuário só apareceria no roteiro após recarregar.
  try {
    if (window.PecasRepo && typeof PecasRepo.onRemoteChange === 'function') {
      PecasRepo.onRemoteChange(async () => {
        const cadastro = await RoteiroPecasBridge.carregarCadastro({
          client: supabaseClient,
          workspaceId: WORKSPACE_ID,
        });
        const appStorageKey = getRoteiroStorageKey();
        const app = RoteiroPecasBridge.mergeCadastro(
          JSON.parse(localStorage.getItem(appStorageKey) || '{}'),
          cadastro
        );
        gravarLocal(appStorageKey, JSON.stringify(app));
        if (typeof state !== 'undefined' && RoteiroPecasBridge.aplicarNoEstado(state, cadastro)) {
          if (typeof renderAll === 'function') renderAll();
          setSyncStatus('Cadastro atualizado ✓');
        }
      });
    }
  } catch (e) {
    console.warn('cloud-sync: tempo real do cadastro indisponível', e);
  }
}

// =====================================================
// FLUXO PRINCIPAL
// =====================================================

// =====================================================
// CONTEXTO DE EMISSORA NO ROTEIRO
// =====================================================
function atualizarBrandingEmissora(emissora) {
  const nome = emissora && emissora.nome ? emissora.nome : null;
  const cor = (emissora && emissora.cor_primaria) ? emissora.cor_primaria : "#0066cc";
  const logoUrl = (emissora && emissora.logo_url) ? emissora.logo_url : null;
  const logoEl = document.getElementById("app-logo-title");
  if (logoEl) {
    if (nome) {
      let logoBadge = "";
      if (logoUrl) {
        logoBadge = `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(nome)}" style="height:22px;max-width:48px;object-fit:contain;vertical-align:middle;margin-right:6px;border-radius:3px">`;
      }
      logoEl.innerHTML = `${logoBadge}<span style="background:${escapeHtml(cor)};color:#fff;padding:2px 8px;border-radius:4px;font-size:11.5px;font-weight:700;letter-spacing:0.02em">${escapeHtml(nome.toUpperCase())}</span> <span style="font-size:11px;color:var(--muted,#888);margin-left:4px">ROTEIRO</span>`;
    } else {
      logoEl.innerHTML = "ROTEIRO<span>HUB</span>";
    }
  }
  const sel = document.getElementById("select-emissora");
  if (sel && nome) {
    sel.style.borderColor = cor;
  }
  try {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.style.setProperty("--emissora-cor-primaria", cor);
    }
  } catch (_) {}
  document.title = nome ? ("Roteiro — " + nome) : "RoteiroHub";
}

if (typeof window !== "undefined") {
  window.atualizarBrandingEmissora = atualizarBrandingEmissora;
}

function escapeHtml(str) {
  return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

async function inicializarEmissorasRoteiro() {
  if (!window.EmissoraContext || !supabaseClient || !currentUser) return;
  try {
    const emissoras = await EmissoraContext.carregarEmissoras(supabaseClient, currentUser.id);
    if (emissoras && emissoras.length > 0) {
      const ativa = EmissoraContext.resolverEmissoraAtiva(emissoras);
      const sel = document.getElementById("select-emissora");
      const wrap = document.getElementById("emissora-wrap");
      if (sel && wrap) {
        sel.innerHTML = emissoras.map(e => `
          <option value="${e.id}" ${ativa && ativa.id === e.id ? "selected" : ""}>
            ${escapeHtml(e.nome)}
          </option>
        `).join("");
        wrap.style.display = "flex";
      }
      if (ativa) {
        atualizarBrandingEmissora(ativa);
        if (typeof EmissoraContext.carregarTiposEmissora === 'function') {
          await EmissoraContext.carregarTiposEmissora(supabaseClient, ativa.id, ativa.slug || ativa.nome);
        }
        if (window.PecasRepo && typeof PecasRepo.setEmissoraId === "function") {
          PecasRepo.setEmissoraId(ativa.id);
        }
      }
            if (window.AdminPainel && supabaseClient && currentUser) {
        window.AdminPainel.init(supabaseClient, currentUser);
      }
    }
  } catch (err) {
    console.warn("cloud-sync: erro ao carregar emissoras", err);
  }
}

async function trocarEmissoraNoRoteiro(novaEmissoraId) {
  if (!novaEmissoraId) return;
  const emissoraAnteriorId = (typeof EmissoraContext !== 'undefined' && EmissoraContext.getEmissoraAtivaId)
    ? EmissoraContext.getEmissoraAtivaId() : null;
  if (emissoraAnteriorId === novaEmissoraId) return;
  // Salva e envia tudo ainda sob o ID antigo. Assim, uma troca rápida não pode
  // gravar a grade da emissora anterior na linha user_data da próxima emissora.
  if (typeof saveState === 'function') saveState();
  try { await flushPendingSync(); } catch (err) {
    console.warn('Não foi possível sincronizar antes da troca de emissora:', err);
  }
  if (window.EmissoraContext) {
    EmissoraContext.setEmissoraAtivaId(novaEmissoraId);
    const emissoras = EmissoraContext.getEmissorasCache();
    const ativa = emissoras.find(e => e.id === novaEmissoraId);
    if (ativa) {
      atualizarBrandingEmissora(ativa);
      if (typeof EmissoraContext.carregarTiposEmissora === 'function') {
        await EmissoraContext.carregarTiposEmissora(supabaseClient, ativa.id, ativa.slug || ativa.nome);
      }
    }
  }
  if (window.PecasRepo && typeof PecasRepo.setEmissoraId === "function") {
    PecasRepo.setEmissoraId(novaEmissoraId);
  }
  if (typeof toast === "function") {
    toast("Alternando para a emissora selecionada...", "info");
  }
  try {
    // Reseta estado em memória para evitar vazamento visual entre emissoras
    if (typeof state !== 'undefined' && state) {
      state.pecas = [];
      state.programas = [];
      state.pecasDia = [];
      state.roteiro = [];
    }
    await fetchAndMergeCloudData(currentUser);
    if (typeof window.reloadStateFromStorageAndRender === "function") {
      window.reloadStateFromStorageAndRender();
    } else if (typeof renderAll === "function") {
      renderAll();
    }
  } catch (err) {
    console.error("Erro ao recarregar dados da nova emissora:", err);
  }
}
  if (window.AdminPainel) {
    window.AdminPainel.atualizarBotao();
  }

window.trocarEmissoraNoRoteiro = trocarEmissoraNoRoteiro;

async function onAuthenticated(user) {
  currentUser = user;
  if (window.CanalLog) {
    CanalLog.init({ client: supabaseClient, user, tela: 'roteiro', workspaceId: WORKSPACE_ID });
    CanalLog.registrar('login', { email: user.email });
  }
  document.getElementById('login-overlay').style.display = 'none';
  addLogoutUI(user.email);
    if (window.AdminPainel && supabaseClient) {
    window.AdminPainel.init(supabaseClient, user);
  }

  document.getElementById('hub-overlay').style.display = 'flex';
}

async function cloudSyncOpenRoteiro() {
  document.getElementById('hub-overlay').style.display = 'none';

  if (scriptsLoaded) {
    // Já entramos no Roteiro antes nesta sessão — só reexibe, sem recarregar nada.
    document.querySelector('.app').style.display = '';
    document.getElementById('switch-app-link').style.display = 'inline-block';
    await inicializarEmissorasRoteiro();
    return;
  }

  setSyncStatus('Carregando dados da equipe...');
  try {
    await inicializarEmissorasRoteiro();
    await fetchAndMergeCloudData(currentUser);
    await loadScriptsSequentially();
    scriptsLoaded = true;
    document.querySelector('.app').style.display = '';
    document.getElementById('switch-app-link').style.display = 'inline-block';
    patchLocalStorage();
    if (window.CadastroSync) {
      // Fila de pendências do cadastro: sobe o que foi criado/editado no
      // Roteiro e reenvia o que ficou pendente de sessões anteriores.
      CadastroSync.init({ client: supabaseClient, user: currentUser, workspaceId: WORKSPACE_ID });
    }
    setupRealtime();
    setSyncStatus('Sincronizado ✓ · ' + currentUser.email);
  } catch (e) {
    console.error(e);
    setSyncStatus('Erro ao carregar dados. Recarregue a página.');
  }
}

function cloudSyncBackToHub(e) {
  if (e) e.preventDefault();
  document.querySelector('.app').style.display = 'none';
  document.getElementById('switch-app-link').style.display = 'none';
  document.getElementById('hub-overlay').style.display = 'flex';
}

async function cloudSyncOpenPecasProgramas() {
  try {
    setSyncStatus('Salvando antes de trocar de tela...');
    await flushPendingSync();
  } catch (e) {
    console.warn('cloud-sync: falha ao salvar antes de abrir Peças e Programas', e);
  }
  location.href = PECAS_PROGRAMAS_PAGE;
}

async function cloudSyncOpenGradeEditor() {
  try {
    setSyncStatus('Salvando antes de trocar de tela...');
    await flushPendingSync();
  } catch (e) {
    console.warn('cloud-sync: falha ao salvar antes de abrir Grade', e);
  }
  location.href = 'grade-editor.html';
}

window.cloudSyncOpenGradeEditor = cloudSyncOpenGradeEditor;
window.cloudSyncOpenPecasProgramas = cloudSyncOpenPecasProgramas;
window.cloudSyncOpenRoteiro = cloudSyncOpenRoteiro;

// Rede de segurança para navegação/fechamento fora do controle do app
// (botão voltar do navegador, fechar a aba, F5): dispara o envio em modo
// "melhor esforço" — não há garantia de terminar a tempo, mas a marca de
// pendência já gravada de forma síncrona garante que nenhum dado seja
// silenciosamente descartado na próxima vez que o Roteiro for aberto.
// =====================================================
// SINCRONIZAÇÃO MANUAL
// =====================================================
async function sincronizarManualmente() {
  if (!supabaseClient || !currentUser) {
    if (typeof toast === "function") {
      toast("Sincronização em nuvem não disponível (usuário não autenticado)", "warning");
    }
    return { ok: false, error: "Não autenticado" };
  }

  setSyncStatus("Sincronizando...");
  const btnAdmin = document.getElementById("adm-btn-sync");
  const btnTop = document.getElementById("btn-sync-topbar");
  if (btnAdmin) {
    btnAdmin.disabled = true;
    btnAdmin.textContent = "⏳ Sincronizando...";
  }
  if (btnTop) {
    btnTop.disabled = true;
    btnTop.classList.add("sync-spinning");
  }

  try {
    // 1. Envia pendências locais primeiro
    await flushPendingSync();
    if (window.CadastroSync) {
      await CadastroSync.flush().catch(() => {});
    }

    // 2. Busca dados mais recentes da nuvem e mescla com localStorage
    await fetchAndMergeCloudData(currentUser);

    // 3. Atualiza estado em memória e renderiza
    if (typeof window.reloadStateFromStorageAndRender === "function") {
      window.reloadStateFromStorageAndRender();
    } else if (typeof renderAll === "function") {
      renderAll();
    }

    const totalPecas = (typeof state !== "undefined" && Array.isArray(state.pecas)) ? state.pecas.length : 0;
    const totalProgs = (typeof state !== "undefined" && Array.isArray(state.programas)) ? state.programas.length : 0;
    const infoCount = (totalPecas || totalProgs) ? ` (${totalPecas} peças ativas, ${totalProgs} programas)` : "";

    setSyncStatus("Sincronizado ✓ · " + currentUser.email);
    if (typeof toast === "function") {
      toast("Sincronização com a nuvem concluída com sucesso!" + infoCount, "success");
    }
    return { ok: true, pecas: totalPecas, programas: totalProgs };
  } catch (err) {
    console.error("[cloud-sync] Erro na sincronização manual:", err);
    setSyncStatus("Falha ao sincronizar");
    if (typeof toast === "function") {
      toast("Falha ao sincronizar com a nuvem: " + (err.message || String(err)), "error");
    }
    return { ok: false, error: err };
  } finally {
    if (btnAdmin) {
      btnAdmin.disabled = false;
      btnAdmin.textContent = "🔄 Sincronizar agora";
    }
    if (btnTop) {
      btnTop.disabled = false;
      btnTop.classList.remove("sync-spinning");
    }
    atualizarAdminSyncInfo();
  }
}

function atualizarAdminSyncInfo() {
  const userEl = document.getElementById("adm-sync-user");
  const detEl = document.getElementById("adm-sync-detail");
  if (!userEl) return;
  if (!currentUser) {
    userEl.textContent = "Modo Local / Desconectado";
    if (detEl) detEl.textContent = "Nenhum usuário autenticado no Supabase.";
  } else {
    userEl.textContent = "Conectado: " + currentUser.email;
    const pendente = (typeof temAlteracoesPendentes === "function" && temAlteracoesPendentes()) ||
                     (typeof haSyncPendente === "function" && haSyncPendente());
    if (detEl) {
      detEl.textContent = pendente
        ? "Existem alterações locais pendentes de envio."
        : "Tudo atualizado com a nuvem.";
    }
  }
}

if (typeof window !== "undefined") {
  window.getScriptSrcWithVersion = getScriptSrcWithVersion;
  window.CloudSync = {
    getScriptSrcWithVersion,
    sincronizarManualmente,
    atualizarAdminSyncInfo,
    pushToCloud,
    flushPendingSync,
    haSyncPendente,
    temAlteracoesPendentes,
    getCurrentUser: () => currentUser,
    getClient: () => supabaseClient
  };
}

window.addEventListener('pagehide', () => {
  if (_pushTimer) flushPendingSync();
});

(function boot() {
  _origSetItem = localStorage.setItem.bind(localStorage);
  _origGetItem = localStorage.getItem.bind(localStorage);

  try {
    // Cliente Supabase singleton (auth.js). Uma única instância evita
    // sessões concorrentes entre esta tela e o cadastro.
    supabaseClient = CanalAuth.getClient();
  } catch (e) {
    showLoginError(e.message);
    return;
  }

  document.getElementById('login-password').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') cloudSyncLogin();
  });

  // Se a sessão sumir (logout em outra aba, token revogado), volta ao login
  // em vez de deixar a tela aberta com dados da equipe.
  CanalAuth.onAuthChange((event) => {
    if (event === 'SIGNED_OUT') location.reload();
  });

  // Restaura a sessão persistida (com retentativas) e entra direto.
  CanalAuth.resolveSession().then((session) => {
    if (session) onAuthenticated(session.user);
  });
})();
