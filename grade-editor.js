// grade-editor.js — Lógica da tela de Confecção de Grade Semanal
// Particionado por emissora e sincronizado com Roteiro / Supabase

(function () {
  'use strict';

  const DOW_NAMES = {
    1: 'Segunda-feira',
    2: 'Terça-feira',
    3: 'Quarta-feira',
    4: 'Quinta-feira',
    5: 'Sexta-feira',
    6: 'Sábado',
    0: 'Domingo',
  };

  const PALETTE = [
    '#185FA5', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981',
    '#06b6d4', '#84cc16', '#ef4444', '#a855f7', '#14b8a6',
    '#f97316', '#6366f1', '#22c55e', '#e11d48', '#0ea5e9'
  ];

  let supabaseClient = null;
  let currentUser = null;
  let currentDow = 1; // 1 = Segunda
  let viewMode = 'week'; // 'day' | 'week'
  let programas = [];
  let blocksByDay = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
  let isDirty = false;

  // Persistência por emissora de regras de recorrência, filas e exceções.
  let recurrenceState = { slots: {}, episodeQueues: {}, dateExceptions: {} };

  // ── Sistema de Temas Visuais (Sincronizado com o Roteiro) ──
  const THEME_KEY = "roteiroTheme";
  const THEMES = ["day", "night", "sunset", "cozy", "hicontrast", "destaque"];

  window.setTheme = function (themeName) {
    if (!THEMES.includes(themeName)) themeName = "day";
    const body = document.body;
    if (!body) return;
    THEMES.forEach(t => body.classList.remove("theme-" + t));
    if (themeName !== "day") body.classList.add("theme-" + themeName);
    try { localStorage.setItem(THEME_KEY, themeName); } catch (_) {}
    const sel = document.getElementById("theme-selector");
    if (sel && sel.value !== themeName) sel.value = themeName;
  };

  window.loadTheme = function () {
    let saved = "day";
    try { saved = localStorage.getItem(THEME_KEY) || "day"; } catch (_) { saved = "day"; }
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", () => window.setTheme(saved), { once: true });
    } else {
      window.setTheme(saved);
    }
  };
  window.loadTheme();

  let slotConfigContext = null;
  let exceptionContext = null;
  const RECURRENCE_STORAGE_KEY = 'gradeRecorrencia';

  const colorCache = {};
  let colorIdx = 0;
  function getProgColor(title) {
    if (!title) return '#ccc';
    const base = title.replace(/\s*\[\d+ª\]$/, '').trim().toUpperCase();
    if (!colorCache[base]) {
      colorCache[base] = PALETTE[colorIdx++ % PALETTE.length];
    }
    return colorCache[base];
  }

  function getStorageKey() {
    const emissoraId = window.EmissoraContext ? window.EmissoraContext.getEmissoraAtivaId() : null;
    return emissoraId ? `roteiroApp_${emissoraId}` : 'roteiroApp';
  }

  function timeToSec(t) {
    if (window.GradeEditorCore && typeof window.GradeEditorCore.timeToSec === "function") {
      return window.GradeEditorCore.timeToSec(t);
    }
    const T = (typeof globalThis !== 'undefined' && globalThis.TempoCore) || null;
    if (T && typeof T.horarioParaSeg === 'function') return T.horarioParaSeg(t);
    // Reserva idêntica a src/core/tempoCore.js#horarioParaSeg (ver tempoCoreUnico.test.mjs).
    if (t === null || t === undefined || t === '') return 0;
    const parts = String(t).trim().split(/[:;]/).slice(0, 3).map(p => Number(p) || 0);
    if (parts.length < 2) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return parts[0] * 3600 + parts[1] * 60;
  }

  function secToTime(s) {
    if (window.GradeEditorCore && typeof window.GradeEditorCore.secToTime === "function") {
      return window.GradeEditorCore.secToTime(s);
    }
    if (!Number.isFinite(s)) s = 0;
    s = Math.max(0, Math.floor(s));
    const total = s % 86400;
    const h = String(Math.floor(total / 3600)).padStart(2, "0");
    const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
    const sec = String(total % 60).padStart(2, "0");
    return `${h}:${m}:${sec}`;
  }

  window.timeToSec = timeToSec;
  window.secToTime = secToTime;

  function showToast(msg, type = 'info') {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = msg;
    toast.className = type;
    toast.style.display = 'block';
    setTimeout(() => { toast.style.display = 'none'; }, 3000);
  }

  function setSyncStatus(msg) {
    const el = document.getElementById('sync-status');
    if (el) el.textContent = msg;
  }

  function setGateMessage(msg) {
    const el = document.getElementById('gate-msg');
    if (el) el.textContent = msg;
  }

  function isCascadeEnabled() {
    const chk = document.getElementById('toggle-cascade');
    return chk ? chk.checked : true;
  }

  /* ══════════════════════════════════════════════════════════
     INICIALIZAÇÃO & AUTENTICAÇÃO
     ══════════════════════════════════════════════════════════ */
  async function boot() {
    try {
      if (window.CanalAuth) {
        supabaseClient = window.CanalAuth.getClient();
      }
    } catch (e) {
      console.warn('Falha ao iniciar cliente Supabase:', e);
    }

    if (window.CanalAuth) {
      window.CanalAuth.rememberReturnTo('grade-editor.html');
      window.CanalAuth.onAuthChange((event) => {
        if (event === 'SIGNED_OUT') location.reload();
      });
    }

    // Tenta obter sessão do usuário
    let session = null;
    if (window.CanalAuth && typeof window.CanalAuth.resolveSession === 'function') {
      session = await window.CanalAuth.resolveSession();
    }

    if (!session && supabaseClient) {
      const { data } = await supabaseClient.auth.getSession();
      session = data?.session;
    }

    if (session && session.user) {
      startApp(session.user);
    } else {
      // Exibe gate de login inline
      document.getElementById('gate-msg').style.display = 'none';
      document.getElementById('gate-login').style.display = 'block';
      setupGateLogin();
    }
  }

  function setupGateLogin() {
    const btn = document.getElementById('gate-submit');
    const emailInput = document.getElementById('gate-email');
    const passInput = document.getElementById('gate-password');
    const errEl = document.getElementById('gate-error');

    async function doLogin() {
      errEl.textContent = '';
      btn.disabled = true;
      btn.textContent = 'Entrando...';
      try {
        if (window.CanalAuth) {
          const user = await window.CanalAuth.signIn(emailInput.value, passInput.value);
          startApp(user);
        } else if (supabaseClient) {
          const { data, error } = await supabaseClient.auth.signInWithPassword({
            email: emailInput.value.trim(),
            password: passInput.value,
          });
          if (error) throw error;
          startApp(data.user);
        }
      } catch (err) {
        errEl.textContent = err.message || 'Falha no login';
        btn.disabled = false;
        btn.textContent = 'Entrar';
      }
    }

    btn.onclick = doLogin;
    passInput.onkeydown = (e) => { if (e.key === 'Enter') doLogin(); };
  }

  async function startApp(user) {
    currentUser = user;
    const gate = document.getElementById('gate');
    if (gate) gate.style.display = 'none';

    const userEmailEl = document.getElementById('user-email');
    if (userEmailEl) userEmailEl.textContent = user.email || '';

    const btnLogout = document.getElementById('btn-logout');
    if (btnLogout) {
      btnLogout.onclick = async () => {
        if (window.CanalAuth) await window.CanalAuth.signOut('index.html');
        else if (supabaseClient) await supabaseClient.auth.signOut();
        location.href = 'index.html';
      };
    }

    // Carrega emissoras
    if (window.EmissoraContext && supabaseClient) {
      try {
        const emissoras = await window.EmissoraContext.carregarEmissoras(supabaseClient, user.id);
        if (emissoras && emissoras.length > 0) {
          const ativa = window.EmissoraContext.resolverEmissoraAtiva(emissoras);
          popularSeletorEmissoras(emissoras, ativa?.id);
          atualizarBranding(ativa);
        }
      } catch (e) {
        console.warn('Erro ao carregar emissoras:', e);
      }
    }

    // Atualiza botão de admin se tiver papel admin
    if (window.AdminPainel) {
      const linkAdmin = document.getElementById('admin-nav-link');
      if (linkAdmin) linkAdmin.style.display = 'inline-block';
    }

    // Carrega dados da emissora ativa
    await carregarDadosEmissora();

    // Restaura estado retrátil do acervo lateral
    try {
      if (localStorage.getItem('grade_sidebar_collapsed') === '1') {
        const sb = document.getElementById('sidebar-acervo');
        if (sb) {
          sb.classList.add('collapsed');
          const strip = sb.querySelector('.sidebar-collapsed-strip');
          if (strip) strip.style.display = 'flex';
          const tbBtn = document.getElementById('btn-toggle-acervo-toolbar');
          if (tbBtn) tbBtn.textContent = '📂 Abrir Acervo';
          const sbBtn = document.getElementById('btn-toggle-sidebar');
          if (sbBtn) sbBtn.textContent = '▶';
        }
      }
    } catch (_) {}

    // Atalho de teclado Ctrl+S / Cmd+S para salvar
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (typeof window.salvarGrade === 'function') window.salvarGrade();
      }
    });
  }

  function popularSeletorEmissoras(emissoras, ativaId) {
    const wrap = document.getElementById('emissora-wrap');
    const sel = document.getElementById('select-emissora');
    if (!wrap || !sel) return;
    sel.innerHTML = emissoras.map(e => `<option value="${e.id}" ${e.id === ativaId ? 'selected' : ''}>${escapeHtml(e.nome)}</option>`).join('');
    wrap.style.display = emissoras.length > 1 ? 'flex' : 'none';
    sel.onchange = (e) => {
      if (typeof window.trocarEmissoraGrade === 'function') {
        window.trocarEmissoraGrade(e.target.value);
      }
    };
  }

  function atualizarBranding(emissora) {
    const titleEl = document.getElementById('page-brand-title');
    if (!titleEl) return;
    if (emissora && emissora.nome) {
      const cor = emissora.cor_primaria || "#0066cc";
      const logoUrl = emissora.logo_url || null;
      let logoHtml = "";
      if (logoUrl) {
        logoHtml = `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(emissora.nome)}" style="height:20px;max-width:40px;object-fit:contain;vertical-align:middle;margin-right:6px;border-radius:3px">`;
      }
      titleEl.innerHTML = `${logoHtml}<span style="background:${escapeHtml(cor)};color:#fff;padding:2px 7px;border-radius:4px;font-size:10.5px;font-weight:700;letter-spacing:0.03em">${escapeHtml(emissora.nome.toUpperCase())}</span> <span style="color:#94a3b8;font-weight:400;margin-left:4px">· CONFECÇÃO DE GRADE</span>`;
      document.title = `Confecção de Grade — ${emissora.nome}`;
    } else {
      titleEl.innerHTML = '<span>CONFECÇÃO DE GRADE</span>';
      document.title = 'Confecção de Grade · RoteiroHub';
    }
    const sel = document.getElementById("select-emissora");
    if (sel && emissora && emissora.cor_primaria) {
      sel.style.borderColor = emissora.cor_primaria;
    }
  }

  if (typeof window !== "undefined") {
    window.atualizarBrandingGrade = atualizarBranding;
  }

  /* ══════════════════════════════════════════════════════════
     CARREGAMENTO E SINCRONIZAÇÃO DE DADOS
     ══════════════════════════════════════════════════════════ */
  async function carregarDadosEmissora() {
    setSyncStatus('Carregando dados...');
    const storageKey = getStorageKey();
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
    const recurrenceStorageKey = getRecurrenceStorageKey();
    recurrenceState = { slots: {}, episodeQueues: {}, dateExceptions: {}, ...(saved[RECURRENCE_STORAGE_KEY] || {}) };
    try {
      const recurrenceLocal = JSON.parse(localStorage.getItem(recurrenceStorageKey) || '{}');
      recurrenceState = { ...recurrenceState, ...recurrenceLocal };
    } catch (err) { console.warn('Falha ao carregar regras de recorrência:', err); }

    // 1. Carrega acervo de programas
    programas = [];
    if (window.PecasRepo && typeof window.PecasRepo.loadAll === 'function') {
      try {
        if (window.EmissoraContext) {
          window.PecasRepo.setEmissoraId(window.EmissoraContext.getEmissoraAtivaId());
        }
        const repoData = await window.PecasRepo.loadAll();
        if (Array.isArray(repoData.programas)) {
          programas = repoData.programas;
        }
      } catch (e) {
        console.warn('Falha ao buscar programas no PecasRepo:', e);
      }
    }

    // Fallback: junta com programas salvos localmente
    if (Array.isArray(saved.programas)) {
      const existingCodes = new Set(programas.map(p => (p.code || p.title || p.nome || '').toUpperCase()));
      saved.programas.forEach(sp => {
        const key = (sp.code || sp.title || sp.nome || '').toUpperCase();
        if (key && !existingCodes.has(key)) {
          existingCodes.add(key);
          programas.push(sp);
        }
      });
    }

    // 2. Isolamento estrito de emissora: SÓ o Canal Educação pode usar dados de GRADE_BASE.
    // Qualquer outra emissora (ex: TV Brasil) NUNCA herda dados do Canal Educação.
    const emissoraId = window.EmissoraContext ? window.EmissoraContext.getEmissoraAtivaId() : null;
    const isCanalEdu = !emissoraId || emissoraId === '00000000-0000-0000-0000-000000000001';

    if (supabaseClient && currentUser && emissoraId) {
      try {
        const { data: userRow } = await supabaseClient
          .from('user_data')
          .select('grade_by_day, grade_order_by_day, grade_recorrencia, updated_at')
          .eq('user_id', currentUser.id)
          .eq('emissora_id', emissoraId)
          .maybeSingle();
        if (userRow) {
          if (userRow.grade_recorrencia && typeof userRow.grade_recorrencia === 'object') {
            recurrenceState = { slots: {}, episodeQueues: {}, dateExceptions: {}, ...userRow.grade_recorrencia };
            localStorage.setItem(recurrenceStorageKey, JSON.stringify(recurrenceState));
          }
          if (userRow.grade_by_day && Object.keys(userRow.grade_by_day).length > 0) {
            saved.gradeByDay = userRow.grade_by_day;
            // Preserva o cache expandido de gradeBlocksByDay salvo localmente para manter códigos,
            // tempos e episódios sincronizados da importação recente.
            if (!saved.gradeBlocksByDay || typeof saved.gradeBlocksByDay !== 'object') {
              saved.gradeBlocksByDay = null;
            }
          }
          if (userRow.grade_order_by_day && Object.keys(userRow.grade_order_by_day).length > 0) {
            saved.gradeOrderByDay = userRow.grade_order_by_day;
          }
        }
      } catch (err) {
        console.warn('Falha ao buscar grade remota no Supabase:', err);
      }
    }

    // Grade única da emissora (migration 027): semanas e filas compartilhadas
    // entre todos os operadores. Sem a migration, segue só com o que há acima.
    await carregarGradeCompartilhada(saved, emissoraId);

    blocksByDay = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };

    if (isCanalEdu && programas.length === 0 && typeof GRADE_BASE !== 'undefined') {
      const found = new Set();
      Object.values(GRADE_BASE.gradeOrderByDay || {}).forEach(arr => {
        arr.forEach(title => {
          const clean = title.replace(/\s*\[\d+ª\]$/, '').trim();
          if (!found.has(clean.toUpperCase())) {
            found.add(clean.toUpperCase());
            programas.push({
              title: clean,
              code: '',
              tempo: '00:30:00',
              categoria: 'Geral',
            });
          }
        });
      });
    }

    const chaveInicial = obterChaveSemanaAtual(saved);
    if (!saved.gradesPorSemana) saved.gradesPorSemana = {};

    if (semanaTemGradeSalva(saved.gradesPorSemana[chaveInicial])) {
      blocksByDay = JSON.parse(JSON.stringify(saved.gradesPorSemana[chaveInicial]));
    } else if (Object.keys(saved.gradesPorSemana).length > 0) {
      // Quando abrir uma semana que ainda não foi criada, ela deve iniciar limpa!
      for (let dow = 0; dow <= 6; dow++) {
        blocksByDay[dow] = window.GradeEditorCore.generateBaseSlots(6, 30);
      }
    } else {
      for (let dow = 0; dow <= 6; dow++) {
        if (saved.gradeBlocksByDay && Array.isArray(saved.gradeBlocksByDay[dow]) && saved.gradeBlocksByDay[dow].length > 0) {
          blocksByDay[dow] = saved.gradeBlocksByDay[dow];
        } else if (saved.gradeByDay && saved.gradeByDay[dow] && Object.keys(saved.gradeByDay[dow]).length > 0) {
          const order = (saved.gradeOrderByDay && saved.gradeOrderByDay[dow]) || [];
          blocksByDay[dow] = window.GradeEditorCore.gradeToBlocks(saved.gradeByDay[dow], order, programas);
        } else if (isCanalEdu && typeof GRADE_BASE !== 'undefined' && GRADE_BASE.gradeByDay && GRADE_BASE.gradeByDay[dow]) {
          const order = GRADE_BASE.gradeOrderByDay ? GRADE_BASE.gradeOrderByDay[dow] : [];
          blocksByDay[dow] = window.GradeEditorCore.gradeToBlocks(GRADE_BASE.gradeByDay[dow], order, programas);
        } else {
          blocksByDay[dow] = window.GradeEditorCore.generateBaseSlots(6, 30);
        }
      }
      if (semanaTemGradeSalva(blocksByDay)) {
        saved.gradesPorSemana[chaveInicial] = JSON.parse(JSON.stringify(blocksByDay));
        try { localStorage.setItem(storageKey, JSON.stringify(saved)); } catch (_) {}
      }
    }

    // Resolve episódios herdados ao abrir a grade, sem alterar slots bloqueados.
    aplicarHerancaNaGradeUI();
    renderAcervo();
    atualizarBadgesDias();
    atualizarRotulosSemanaGrade();
    renderActiveView();
    setSyncStatus('Pronto');
  }


  function gradeCompartilhadaCore() {
    return (typeof window !== 'undefined' && window.GradeCompartilhadaCore) || null;
  }

  async function carregarGradeCompartilhada(saved, emissoraId) {
    const Core = gradeCompartilhadaCore();
    if (!Core || !supabaseClient || !currentUser || !emissoraId) return;
    try {
      const semanas = await Core.carregarSemanas(supabaseClient, emissoraId);
      if (semanas.ok) {
        const resumo = Core.mesclarSemanasNoSaved(saved, semanas.linhas);
        if (resumo.mantidasLocais.length) {
          showToast(`Semana(s) ${resumo.mantidasLocais.join(', ')} com alterações ainda não enviadas à nuvem foram mantidas neste navegador. Salve para publicá-las.`, 'warning');
        }
      } else if (semanas.erro) {
        console.warn('Falha ao carregar a grade compartilhada da emissora:', semanas.erro);
      }
      const estado = await Core.carregarEstado(supabaseClient, emissoraId);
      if (estado.ok && estado.recorrencia && typeof estado.recorrencia === 'object') {
        recurrenceState = { slots: {}, episodeQueues: {}, dateExceptions: {}, ...estado.recorrencia };
        localStorage.setItem(getRecurrenceStorageKey(), JSON.stringify(recurrenceState));
      } else if (estado.erro) {
        console.warn('Falha ao carregar as filas compartilhadas da emissora:', estado.erro);
      }
      localStorage.setItem(getStorageKey(), JSON.stringify(saved));
    } catch (err) {
      console.warn('Falha ao carregar a grade compartilhada da emissora:', err);
    }
  }

  // Grava a semana ativa e as filas na grade única da emissora.
  // Devolve null (ok ou banco sem a migration 027) ou um Error.
  async function persistirGradeCompartilhada(saved, emissoraId, gradeBlocksByDay, publicacaoInfo) {
    const Core = gradeCompartilhadaCore();
    if (!Core || !supabaseClient || !currentUser || !emissoraId) return null;
    const chave = obterChaveSemanaAtual(saved);
    if (!chave || chave === 'default') return null;
    if (!saved.gradesPorSemanaMeta) saved.gradesPorSemanaMeta = {};
    const meta = saved.gradesPorSemanaMeta[chave] || {};
    meta.pendente = true;
    saved.gradesPorSemanaMeta[chave] = meta;
    const email = currentUser.email || null;

    let r = await Core.salvarSemana(supabaseClient, {
      emissoraId, semanaInicio: chave, blocos: gradeBlocksByDay,
      publicada: publicacaoInfo || null, versaoBase: meta.versao || 0, email,
    });
    if (r.conflito) {
      const quem = r.conflito.atualizadoPorEmail || 'outro operador';
      const quando = r.conflito.atualizadoEm ? new Date(r.conflito.atualizadoEm).toLocaleString('pt-BR') : 'há pouco';
      const sobrescrever = confirm(`Esta semana foi alterada por ${quem} em ${quando}, depois que você a abriu.\n\nOK = substituir pela SUA versão\nCancelar = manter a versão dele (clique em Sincronizar para carregá-la)`);
      if (!sobrescrever) {
        return new Error(`a semana foi alterada por ${quem}; sua versão ficou só neste navegador`);
      }
      r = await Core.salvarSemana(supabaseClient, {
        emissoraId, semanaInicio: chave, blocos: gradeBlocksByDay,
        publicada: publicacaoInfo || null, versaoBase: r.conflito.versao || 0, email,
      });
    }
    if (r.indisponivel) return null;
    if (!r.ok) return r.erro || new Error(r.conflito ? 'a semana mudou de novo durante a gravação' : 'falha ao gravar a grade da emissora');

    saved.gradesPorSemanaMeta[chave] = {
      versao: r.versao, atualizadoEm: r.atualizadoEm || new Date().toISOString(),
      atualizadoPorEmail: email, pendente: false,
    };
    if (!saved.gradesPublicadasPorSemana) saved.gradesPublicadasPorSemana = {};
    if (publicacaoInfo) saved.gradesPublicadasPorSemana[chave] = { info: publicacaoInfo, blocks: gradeBlocksByDay };

    const est = await Core.salvarEstado(supabaseClient, emissoraId, recurrenceState, email);
    if (!est.ok && !est.indisponivel) return est.erro || new Error('falha ao gravar as filas da emissora');
    return null;
  }

  window.sincronizarGradeManualmente = async function () {
    if (!supabaseClient || !currentUser) {
      showToast('Sincronização não disponível (usuário não autenticado)', 'error');
      return { ok: false, error: 'Não autenticado' };
    }

    const btnSync = document.getElementById('btn-sync-grade');
    const icon = btnSync ? btnSync.querySelector('.sync-icon') : null;
    if (btnSync) btnSync.disabled = true;
    if (icon) icon.classList.add('sync-spinning');
    setSyncStatus('Sincronizando...');

    try {
      if (isDirty && typeof window.salvarGrade === 'function') {
        await window.salvarGrade();
        // salvarGrade mantém isDirty=true quando a nuvem recusou a gravação.
        // Recarregar agora traria a grade antiga da nuvem por cima da local.
        if (isDirty) throw new Error('a grade não foi enviada à nuvem; nada foi recarregado');
      }
      await carregarDadosEmissora();
      setSyncStatus('Sincronizado ✓');
      showToast(`Grade e acervo (${programas.length} programas) sincronizados com sucesso!`, 'success');
      return { ok: true, programas: programas.length };
    } catch (err) {
      console.error('[grade-editor] Erro na sincronização manual:', err);
      setSyncStatus('Falha ao sincronizar');
      showToast('Falha ao sincronizar com a nuvem: ' + (err.message || String(err)), 'error');
      return { ok: false, error: err };
    } finally {
      if (btnSync) btnSync.disabled = false;
      if (icon) icon.classList.remove('sync-spinning');
    }
  };

  window.trocarEmissoraGrade = async function (novaId) {
    if (isDirty) {
      if (!confirm('Você tem alterações não salvas nesta grade. Deseja salvar antes de trocar de emissora?')) {
        // descarta
      } else {
        if (typeof window.salvarGrade === 'function') await window.salvarGrade();
        else if (typeof window.salvarGrade === 'function') await window.salvarGrade();
      }
    }

    if (window.EmissoraContext) {
      window.EmissoraContext.setEmissoraAtivaId(novaId);
      const emissoras = window.EmissoraContext.getEmissorasCache();
      const ativa = emissoras.find(e => e.id === novaId);
      atualizarBranding(ativa);
    }

    const sel = document.getElementById('select-emissora');
    if (sel && sel.value !== novaId) {
      sel.value = novaId;
    }

    isDirty = false;
    await carregarDadosEmissora();
    showToast('Emissora alterada com sucesso.', 'success');
  };

  /* ══════════════════════════════════════════════════════════
     RENDERIZAÇÃO
     ══════════════════════════════════════════════════════════ */
  function renderAcervo() {
    const container = document.getElementById('program-list-container');
    const countEl = document.getElementById('acervo-count');
    if (!container) return;

    // Popula select e datalist de faixas únicas existentes no acervo
    const faixasUnicas = [...new Set(programas.map(p => (p.faixaOcupada || p.faixa_ocupada || '').trim()).filter(Boolean))].sort();
    const filterFaixaSelect = document.getElementById('filter-faixa-acervo');
    if (filterFaixaSelect && filterFaixaSelect.options.length <= 1) {
      const curVal = filterFaixaSelect.value;
      const optionsHtml = ['<option value="">Todas as Faixas</option>'].concat(
        faixasUnicas.map(fx => `<option value="${escapeHtml(fx)}" ${fx === curVal ? 'selected' : ''}>🎪 ${escapeHtml(fx)}</option>`)
      );
      filterFaixaSelect.innerHTML = optionsHtml.join('');
    }
    const datalistFaixas = document.getElementById('datalist-faixas-catalogo');
    if (datalistFaixas) {
      datalistFaixas.innerHTML = faixasUnicas.map(fx => `<option value="${escapeHtml(fx)}"></option>`).join('');
    }

    const selectedFaixa = (document.getElementById('filter-faixa-acervo')?.value || '').trim();
    const term = (document.getElementById('search-programas')?.value || '').toLowerCase().trim();
    const filtered = programas.filter(p => {
      const fx = (p.faixaOcupada || p.faixa_ocupada || '').trim();
      if (selectedFaixa && fx !== selectedFaixa) return false;
      const t = (p.title || p.nome || p.descricao || '').toLowerCase();
      const c = (p.code || '').toLowerCase();
      return !term || t.includes(term) || c.includes(term) || fx.toLowerCase().includes(term);
    });

    if (countEl) countEl.textContent = filtered.length;

    if (filtered.length === 0) {
      container.innerHTML = `<div style="text-align:center;padding:20px;color:#888;font-size:12px">Nenhum programa encontrado.</div>`;
      return;
    }

    container.innerHTML = filtered.map((p, idx) => {
      const title = p.title || p.nome || p.descricao || 'SEM TÍTULO';
      const dur = p.tempo || '00:30:00';
      const code = p.code ? `<span class="tag-duration">${escapeHtml(p.code)}</span>` : '';
      const cat = p.categoria ? `<span style="font-size:10px;color:#888">• ${escapeHtml(p.categoria)}</span>` : '';
      const fxTag = (p.faixaOcupada || p.faixa_ocupada)
        ? `<span class="tag-duration" style="background:#fdf2f8;color:#831843;border:1px solid #f472b6;font-weight:600" title="Faixa Ocupada">🎪 ${escapeHtml(p.faixaOcupada || p.faixa_ocupada)}</span>`
        : '';

      return `
        <div class="program-card" draggable="true" data-idx="${idx}"
             ondragstart="onProgDragStart(event, ${idx})">
          <span class="drag-handle" title="Arrastar para um slot da grade">⠿</span>
          <div class="prog-info">
            <div class="prog-title" title="${escapeHtml(title)}">${escapeHtml(title)}</div>
            <div class="prog-meta" style="display:flex;align-items:center;gap:4px;flex-wrap:wrap">
              <span class="tag-duration">⏱ ${escapeHtml(dur)}</span>
              ${code}
              ${cat}
              ${fxTag}
            </div>
          </div>
          <button type="button" class="btn-quick-add" onclick="quickAddToNextSlot(${idx})" title="Adicionar no primeiro slot livre">+</button>
        </div>
      `;
    }).join('');
  }

  function renderActiveView() {
    atualizarBadgeExcecoes();
    if (viewMode === 'week') {
      document.getElementById('timeline-view').style.display = 'none';
      document.getElementById('week-matrix-view').style.display = 'flex';
      renderWeekMatrix();
    } else {
      document.getElementById('timeline-view').style.display = 'flex';
      document.getElementById('week-matrix-view').style.display = 'none';
      renderTimeline();
    }
  }

  function renderTimeline() {
    const container = document.getElementById('slots-container');
    const dayTitleEl = document.getElementById('active-day-title');
    const statsEl = document.getElementById('timeline-stats');
    if (!container) return;

    if (dayTitleEl) dayTitleEl.textContent = DOW_NAMES[currentDow] || 'Grade do Dia';

    const blocks = blocksByDay[currentDow] || [];
    let filledCount = 0;
    blocks.forEach(b => { if (b.program && b.program.title) filledCount++; });

    if (statsEl) {
      statsEl.textContent = `${blocks.length} blocos · ${filledCount} preenchidos · ${blocks.length - filledCount} livres`;
    }

    verificarAlertas(blocks);

    container.innerHTML = blocks.map((b, idx) => {
      const hasProg = b.program && b.program.title;
      const classif = obterClassificacaoSlot(currentDow, idx);
      const color = classif ? classif.cor : (hasProg ? getProgColor(b.program.title) : '#ccc');
      const isEmptyClass = hasProg ? '' : 'is-empty';
      const cardAccentStyle = (hasProg && classif && classif.id === 'tv_brasil_aovivo') ? 'border-color:#ca8a04;background:#fefce8' : '';

      let contentHtml = '';
      if (hasProg) {
        contentHtml = `
          <div class="slot-color-bar" style="background:${color};width:6px"></div>
          <span class="drag-handle" draggable="true" ondragstart="onSlotDragStart(event, ${idx})" title="Arrastar para trocar de horário" style="font-size:16px;cursor:grab">⠿</span>
          <div class="slot-details">
            <div class="slot-title" title="${escapeHtml(b.program.title)}">${escapeHtml(b.program.title)}</div>
            <div class="slot-meta" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              ${b.program.code ? `<span>Cód: <strong>${escapeHtml(b.program.code)}</strong></span>` : ''}
              ${b.program.tempo ? `<span title="Duração oficial do programa no acervo" style="color:#0369a1;font-family:var(--mono);font-size:10.5px">⏱ ${escapeHtml(b.program.tempo)}</span>` : ''}
              ${b.program.categoria ? `<span>• ${escapeHtml(b.program.categoria)}</span>` : ''}
              ${renderClassificacaoBadge(currentDow, idx)}
              ${renderRecurrenceBadge(currentDow, idx)}
              ${renderFaixaBadge(currentDow, idx)}
            </div>
          </div>
        `;
      } else {
        contentHtml = `
          <div class="slot-color-bar" style="background:#e0e0dc"></div>
          <div class="slot-empty-prompt">
            <span>➕ Slot Livre (${b.duration})</span> — Solte um programa aqui
          </div>
        `;
      }

      return `
        <div class="timeline-slot ${isEmptyClass}" id="slot-${idx}" data-slot-idx="${idx}"
             ondragover="onSlotDragOver(event, ${idx})"
             ondragleave="onSlotDragLeave(event, ${idx})"
             ondrop="onSlotDrop(event, ${idx})">

          <!-- Horário -->
          <div class="slot-time">
            <div class="slot-time-range">${b.time} ➔ ${b.endTime}</div>
            <div class="slot-duration-tag">Duração: ${b.duration}</div>
          </div>

          <!-- Conteúdo -->
          <div class="slot-content">
            ${contentHtml}
          </div>

          <!-- Controles de Duração -->
          <div class="slot-controls">
            ${hasProg ? `<div style="display:flex;align-items:center;gap:5px;margin-right:4px">${renderRecurrenceBadge(currentDow, idx)}<button type="button" class="btn-slot-gear" onclick="abrirConfigSlot(${currentDow}, ${idx})" title="Configurar inédito ou reprise vinculada">⚙</button></div>` : ''}
            <div class="duration-stepper" title="Ajustar tempo deste bloco">
              <button type="button" class="step-btn" onclick="ajustarTempoSlot(${idx}, -15)">-15m</button>
              <button type="button" class="step-btn" onclick="ajustarTempoSlot(${idx}, -5)">-5m</button>
              <input type="text" class="step-input" value="${b.duration}"
                     onchange="definirTempoSlot(${idx}, this.value)"
                     title="Editar duração exata (HH:MM:SS)">
              <button type="button" class="step-btn" onclick="ajustarTempoSlot(${idx}, 5)">+5m</button>
              <button type="button" class="step-btn" onclick="ajustarTempoSlot(${idx}, 15)">+15m</button>
              <button type="button" class="step-btn" onclick="ajustarTempoSlot(${idx}, 30)">+30m</button>
            </div>

            ${hasProg ? `
              <button type="button" class="btn-slot-clear" onclick="limparSlot(${idx})" title="Remover programa deste slot">×</button>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  let subViewSemana = 'columns'; // 'columns' | 'table'

  window.sincronizarCascadeToggle = function (val) {
    const chkTimeline = document.getElementById('toggle-cascade');
    if (chkTimeline) chkTimeline.checked = val;
  };

  window.toggleSubViewSemana = function () {
    subViewSemana = subViewSemana === 'columns' ? 'table' : 'columns';
    const btn = document.getElementById('btn-toggle-subview');
    if (btn) btn.textContent = subViewSemana === 'columns' ? 'Modo Tabela' : 'Modo Colunas';
    renderWeekMatrix();
  };

  function renderWeekMatrix() {
    const colsContainer = document.getElementById('week-columns-container');
    const tableContainer = document.getElementById('matrix-grid-container');
    if (!colsContainer) return;

    if (subViewSemana === 'table') {
      colsContainer.style.display = 'none';
      if (tableContainer) {
        tableContainer.style.display = 'grid';
        renderWeekTableConsolidated(tableContainer);
      }
      return;
    }

    colsContainer.style.display = 'grid';
    if (tableContainer) tableContainer.style.display = 'none';

    const days = [1, 2, 3, 4, 5, 6, 0];
    const columnsHtml = days.map(d => {
      const blocks = blocksByDay[d] || [];
      const filledCount = blocks.filter(b => b.program && b.program.title).length;

      const slotsHtml = blocks.map((b, idx) => {
        const hasProg = b.program && b.program.title;
        const color = hasProg ? getProgColor(b.program.title) : '#ccc';
        const isEmptyClass = hasProg ? '' : 'is-empty';

        return `
          <div class="week-slot-card ${isEmptyClass}" id="wslot-${d}-${idx}"
               draggable="${hasProg ? 'true' : 'false'}"
               data-dow="${d}" data-idx="${idx}"
               ondragstart="onWeekSlotDragStart(event, ${d}, ${idx})"
               ondragover="onWeekSlotDragOver(event, ${d}, ${idx})"
               ondragleave="onWeekSlotDragLeave(event, ${d}, ${idx})"
               ondrop="onWeekSlotDrop(event, ${d}, ${idx})">

            <div class="week-slot-time-row">
              <span class="week-slot-time">${b.time.substring(0,5)} ➔ ${b.endTime.substring(0,5)}</span>
              <span class="week-slot-dur">${b.duration.substring(0,5)}</span>
            </div>

            ${hasProg ? `
              <div style="display:flex;align-items:center;gap:6px">
                <div style="width:4px;height:24px;border-radius:2px;background:${color};flex-shrink:0"></div>
                <div style="flex:1;min-width:0">
                  <div class="week-slot-title" title="${escapeHtml(b.program.title)}">${escapeHtml(b.program.title)}</div>
                  <div style="display:flex;align-items:center;gap:6px;font-size:9px;color:#64748b;font-family:var(--mono)">
                    ${b.program.code ? `<span>${escapeHtml(b.program.code)}</span>` : ''}
                    ${b.program.tempo ? `<span title="Duração no acervo" style="color:#0369a1">⏱ ${escapeHtml(b.program.tempo)}</span>` : ''}
                  </div>
                  <div style="font-size:9.5px;color:#0369a1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${(b.episodio || recurrenceState.slots[getSlotKey(d, idx)]?.episodio)?.titulo ? `📺 ${escapeHtml((b.episodio || recurrenceState.slots[getSlotKey(d, idx)]?.episodio).titulo)}` : ''}</div>
                  <div style="display:flex;align-items:center;gap:4px;margin-top:2px">${renderRecurrenceBadge(d, idx)}<button type="button" class="btn-slot-gear" onclick="abrirConfigSlot(${d}, ${idx})" title="Configurar inédito ou reprise vinculada">⚙</button></div>
                </div>
              </div>
            ` : `
              <div style="font-size:10px;color:#94a3b8;font-style:italic;padding:4px 0">
                ➕ Livre (${b.duration.substring(0,5)})
              </div>
            `}

            <div class="week-slot-actions">
              <div class="week-time-stepper" title="Ajustar tempo deste bloco">
                <button type="button" class="week-step-btn" onclick="ajustarTempoSlotSemana(${d}, ${idx}, -15)" title="Diminuir 15m">-15m</button>
                <button type="button" class="week-step-btn" onclick="ajustarTempoSlotSemana(${d}, ${idx}, 15)" title="Aumentar 15m">+15m</button>
              </div>

              <div style="display:flex;align-items:center;gap:4px">
                <button type="button" class="week-step-btn" onclick="window.goToDayAndSlot(${d}, ${idx})" title="Abrir em tela cheia do dia" style="font-size:9px">🔍</button>
                ${hasProg ? `
                  <button type="button" class="week-btn-clear" onclick="limparSlotSemana(${d}, ${idx})" title="Remover programa">×</button>
                ` : ''}
              </div>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="week-day-col" id="week-col-${d}">
          <div class="week-day-header">
            <div class="week-day-title">
              <span>${DOW_NAMES[d]}</span>
              <span class="week-day-badge">${filledCount}</span>
            </div>
            <button type="button" class="btn-outline" style="padding:1px 6px;font-size:10px" onclick="adicionarBlocoSemana(${d})" title="Adicionar novo bloco ao final">+ Bloco</button>
          </div>
          <div class="week-day-slots">
            ${slotsHtml}
          </div>
        </div>
      `;
    }).join('');

    colsContainer.innerHTML = columnsHtml;
  }

  function renderWeekTableConsolidated(container) {
    const tableData = window.GradeEditorCore.buildWeeklyTable(blocksByDay, { intervalMinutes: 15 });
    const headersHtml = tableData.headers.map(h => `<div class="matrix-header">${escapeHtml(h)}</div>`).join('');

    const rowsHtml = tableData.rows.map(row => {
      const timeCell = `<div class="matrix-time-col">${escapeHtml(row[0])}</div>`;
      const dayCells = row.slice(1).map((val, dIdx) => {
        const d = tableData.days[dIdx];
        if (val) {
          const isContinuation = val.startsWith('↳');
          const cleanTitle = val.replace(/^↳\s*/, '').replace(/\s*\([\d:]+\)$/, '');
          const classif = window.GradeRecorrenciaCore ? window.GradeRecorrenciaCore.detectarClassificacao({ title: cleanTitle }) : null;
          const color = classif ? classif.cor : getProgColor(cleanTitle);
          const cellBg = (classif && classif.id === 'tv_brasil_aovivo') ? 'background:#fefce8;' : '';
          return `
            <div class="matrix-cell ${isContinuation ? 'continuation' : ''}" style="border-left: 4px solid ${color}; ${cellBg}"
                 onclick="window.switchDay(${d})" title="${escapeHtml(val)}">
              <div class="cell-title">${escapeHtml(val)}</div>
            </div>
          `;
        }
        return `<div class="matrix-cell" style="background:#fafafa;color:#cbd5e1" onclick="window.switchDay(${d})"><span style="font-size:10px;font-style:italic">Livre</span></div>`;
      }).join('');
      return timeCell + dayCells;
    }).join('');

    container.innerHTML = headersHtml + rowsHtml;
  }

  /* ══════════════════════════════════════════════════════════
     AÇÕES ESPECÍFICAS DA VISUALIZAÇÃO SEMANAL
     ══════════════════════════════════════════════════════════ */
  window.ajustarTempoSlotSemana = function (dow, slotIdx, deltaMin) {
    const blocks = blocksByDay[dow] || [];
    const cur = blocks[slotIdx];
    if (!cur) return;
    const curSec = cur.durationSec || window.GradeEditorCore.timeToSec(cur.duration);
    const newSec = Math.max(60, curSec + deltaMin * 60);

    blocksByDay[dow] = window.GradeEditorCore.adjustBlockDuration(
      blocks, slotIdx, newSec, { cascade: isCascadeEnabled() }
    );
    isDirty = true;
    renderWeekMatrix();
    atualizarBadgesDias();
    showToast(`${DOW_NAMES[dow]}: duração ajustada para ${window.GradeEditorCore.secToTime(newSec)}`);
  };

  window.limparSlotSemana = function (dow, slotIdx) {
    const blocks = blocksByDay[dow] || [];
    blocksByDay[dow] = window.GradeEditorCore.removeProgramFromSlot(blocks, slotIdx);
    isDirty = true;
    renderWeekMatrix();
    atualizarBadgesDias();
  };

  window.adicionarBlocoSemana = function (dow) {
    const blocks = blocksByDay[dow] || [];
    const last = blocks[blocks.length - 1];
    const startTime = last ? last.endTime : '06:00:00';
    const durSec = 1800; // 30 min
    const endTime = window.GradeEditorCore.secToTime(window.GradeEditorCore.timeToSec(startTime) + durSec);

    blocks.push({
      id: `slot_${blocks.length}_${startTime.replace(/:/g, '')}`,
      index: blocks.length,
      time: startTime,
      duration: '00:30:00',
      durationSec: durSec,
      endTime: endTime,
      program: null,
    });

    blocksByDay[dow] = blocks;
    isDirty = true;
    renderWeekMatrix();
    atualizarBadgesDias();
    showToast(`Novo bloco adicionado em ${DOW_NAMES[dow]} às ${startTime}`);
  };

  /* ══════════════════════════════════════════════════════════
     DRAG AND DROP NA VISUALIZAÇÃO SEMANAL
     ══════════════════════════════════════════════════════════ */
  window.onWeekSlotDragStart = function (e, dow, slotIdx) {
    dragSource = { type: 'week-slot', dow, slotIndex: slotIdx };
    e.dataTransfer.setData('application/json', JSON.stringify(dragSource));
    e.dataTransfer.effectAllowed = 'move';
  };

  window.onWeekSlotDragOver = function (e, dow, slotIdx) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const el = document.getElementById(`wslot-${dow}-${slotIdx}`);
    if (el) el.classList.add('drag-over');
  };

  window.onWeekSlotDragLeave = function (e, dow, slotIdx) {
    const el = document.getElementById(`wslot-${dow}-${slotIdx}`);
    if (el) el.classList.remove('drag-over');
  };

  window.onWeekSlotDrop = function (e, targetDow, targetSlotIdx) {
    e.preventDefault();
    const el = document.getElementById(`wslot-${targetDow}-${targetSlotIdx}`);
    if (el) el.classList.remove('drag-over');

    let payload = null;
    try {
      const raw = e.dataTransfer.getData('application/json');
      if (raw) payload = JSON.parse(raw);
    } catch (_) {}

    if (!payload && dragSource) payload = dragSource;
    if (!payload) return;

    if (payload.type === 'acervo') {
      // Soltou programa do acervo lateral na semana toda
      const blocks = blocksByDay[targetDow] || [];
      blocksByDay[targetDow] = window.GradeEditorCore.assignProgramToSlot(
        blocks, targetSlotIdx, payload.data, { cascade: isCascadeEnabled(), adoptDuration: true }
      );
      isDirty = true;
      renderWeekMatrix();
      atualizarBadgesDias();
      showToast(`"${payload.data.title || payload.data.nome}" colocado em ${DOW_NAMES[targetDow]} às ${blocksByDay[targetDow][targetSlotIdx].time}`, 'success');
    } else if (payload.type === 'week-slot' || payload.type === 'slot') {
      const fromDow = payload.dow !== undefined ? payload.dow : currentDow;
      const fromSlotIdx = payload.slotIndex;

      if (fromDow === targetDow && fromSlotIdx === targetSlotIdx) return;

      blocksByDay = window.GradeEditorCore.moveOrSwapSlot(
        blocksByDay, fromDow, fromSlotIdx, targetDow, targetSlotIdx
      );
      isDirty = true;
      renderWeekMatrix();
      atualizarBadgesDias();
      showToast(`Programa movido com sucesso para ${DOW_NAMES[targetDow]}.`, 'success');
    }

    dragSource = null;
  };

  /* ══════════════════════════════════════════════════════════
     EXPORTAÇÃO OFICIAL DA GRADE EM PDF
     ══════════════════════════════════════════════════════════ */
  function hexToRgb(hex) {
    if (!hex || typeof hex !== 'string') return [24, 95, 165];
    const clean = hex.replace('#', '').trim();
    if (clean.length === 3) {
      const r = parseInt(clean[0] + clean[0], 16);
      const g = parseInt(clean[1] + clean[1], 16);
      const b = parseInt(clean[2] + clean[2], 16);
      return [isNaN(r) ? 24 : r, isNaN(g) ? 95 : g, isNaN(b) ? 165 : b];
    }
    if (clean.length >= 6) {
      const r = parseInt(clean.substring(0, 2), 16);
      const g = parseInt(clean.substring(2, 4), 16);
      const b = parseInt(clean.substring(4, 6), 16);
      return [isNaN(r) ? 24 : r, isNaN(g) ? 95 : g, isNaN(b) ? 165 : b];
    }
    return [24, 95, 165];
  }

  window.exportarGradePDF = function () {
    const emissoras = window.EmissoraContext ? window.EmissoraContext.getEmissorasCache() : [];
    const ativaId = window.EmissoraContext ? window.EmissoraContext.getEmissoraAtivaId() : null;
    const ativa = emissoras.find(e => e.id === ativaId);
    const nomeEmissora = (ativa?.nome || 'Canal Educação').toUpperCase();
    const slugEmissora = (ativa?.slug || 'emissora').toLowerCase();
    const corPrimariaRgb = hexToRgb(ativa?.cor_primaria || '#185FA5');

    // Se jsPDF estiver disponível via CDN
    const hasJsPdf = typeof window.jspdf !== 'undefined' && typeof window.jspdf.jsPDF !== 'undefined';

    if (!hasJsPdf) {
      showToast('Abrindo diálogo de impressão / Salvar como PDF...', 'info');
      window.print();
      return;
    }

    try {
      showToast('Gerando PDF oficial da grade semanal...', 'info');
      const { jsPDF } = window.jspdf;
      const doc = new jsPDF({
        orientation: 'landscape',
        unit: 'mm',
        format: 'a4',
      });

      const dataHoje = new Date().toLocaleDateString('pt-BR');
      const horaHoje = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const resumoSemana = typeof obterResumoSemanaAtiva === 'function' ? obterResumoSemanaAtiva() : null;
      const labelSemana = resumoSemana?.labelSemana || ('Semana ' + (resumoSemana?.numeroSemana || ''));
      const datasSemana = (resumoSemana?.inicioFormatado && resumoSemana?.fimFormatado)
        ? `${resumoSemana.inicioFormatado} a ${resumoSemana.fimFormatado}`
        : '';

      // Calcula resumo executivo consolidado para o cabeçalho
      const resumoExecutivo = window.GradeEditorCore?.calcularResumoExecutivoGrade
        ? window.GradeEditorCore.calcularResumoExecutivoGrade(blocksByDay, { recurrenceState })
        : null;

      // 1. Faixa Superior / Banner Oficial com Branding da Emissora
      doc.setFillColor(...corPrimariaRgb);
      doc.rect(8, 6, 281, 14, 'F');

      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.text(`${nomeEmissora} — GRADE SEMANAL DE PROGRAMAÇÃO`, 12, 15);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      const textoSub = `${labelSemana}${datasSemana ? ' (' + datasSemana + ')' : ''} · Emitido em ${dataHoje} às ${horaHoje}`;
      doc.text(textoSub, 285 - doc.getTextWidth(textoSub), 15);

      // 2. Barra de Legenda e Resumo Executivo
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.rect(8, 21.5, 281, 6, 'FD');

      doc.setFontSize(6.2);
      doc.setTextColor(51, 65, 85);
      doc.setFont('helvetica', 'bold');
      doc.text('LEGENDA:', 11, 25.5);
      doc.setFont('helvetica', 'normal');
      doc.text('[INÉDITO] Estreia   ·   [REP] Reprise vinculada   ·   🎪 Faixa Temática   ·   📺 Episódio atribuído   ·   ↳ Continuação', 25, 25.5);

      if (resumoExecutivo) {
        const statsText = `${resumoExecutivo.totalSlots} blocos (${resumoExecutivo.horasProgramadas}h) · ${resumoExecutivo.totalIneditos} inéditos · ${resumoExecutivo.totalReprises} reprises (${resumoExecutivo.taxaVinculoReprises}% vinculadas) · ${resumoExecutivo.totalComEpisodio} com ep.`;
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        doc.text(statsText, 285 - doc.getTextWidth(statsText), 25.5);
      }

      // 3. Tabela de Programação com Autotable (dimensões calibradas para A4 Paisagem)
      const tableData = window.GradeEditorCore.buildWeeklyTable(blocksByDay, {
        intervalMinutes: 15,
        incluirMetadados: true,
        recurrenceState: recurrenceState
      });

      doc.autoTable({
        head: [tableData.headers],
        body: tableData.rows,
        startY: 29,
        margin: { left: 8, right: 8, top: 16, bottom: 10 },
        showHead: 'everyPage',
        styles: {
          fontSize: 5.6,
          cellPadding: 0.9,
          font: 'helvetica',
          overflow: 'linebreak',
          lineColor: [226, 232, 240],
          lineWidth: 0.1,
          valign: 'top',
        },
        headStyles: {
          fillColor: [30, 41, 59],
          textColor: [255, 255, 255],
          fontStyle: 'bold',
          halign: 'center',
          fontSize: 6.8,
        },
        columnStyles: {
          0: { cellWidth: 16, halign: 'center', fontStyle: 'bold', fillColor: [248, 250, 252] },
          1: { cellWidth: 37.8 },
          2: { cellWidth: 37.8 },
          3: { cellWidth: 37.8 },
          4: { cellWidth: 37.8 },
          5: { cellWidth: 37.8 },
          6: { cellWidth: 37.8 },
          7: { cellWidth: 37.8 },
        },
        alternateRowStyles: {
          fillColor: [253, 254, 255],
        },
        didParseCell: function (data) {
          if (data.section === 'body' && data.column.index > 0) {
            const text = String(data.cell.raw || '');
            if (text.includes('[INÉDITO]')) {
              data.cell.styles.fillColor = [240, 253, 244];
              data.cell.styles.textColor = [22, 101, 52];
              data.cell.styles.fontStyle = 'bold';
            } else if (text.includes('[REP')) {
              data.cell.styles.fillColor = [245, 243, 255];
              data.cell.styles.textColor = [107, 33, 168];
            } else if (text.startsWith('↳')) {
              data.cell.styles.textColor = [148, 163, 184];
              data.cell.fontSize = 5.0;
            }
          }
        },
        didDrawPage: function (data) {
          if (data.pageNumber > 1) {
            doc.setFillColor(...corPrimariaRgb);
            doc.rect(8, 4, 281, 7, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(8);
            doc.text(`${nomeEmissora} — GRADE SEMANAL (${labelSemana})`, 11, 8.8);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(6.5);
            const miniData = `Emitido em ${dataHoje} às ${horaHoje}`;
            doc.text(miniData, 285 - doc.getTextWidth(miniData), 8.8);
          }
        },
      });

      // 4. Numeração e Rodapé Oficial Preciso em Todas as Páginas
      const totalPages = doc.internal.getNumberOfPages();
      for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        doc.setFontSize(6.2);
        doc.setTextColor(100, 116, 139);
        doc.text(
          `Sistema RoteiroHub White-Label · ${nomeEmissora} · Grade Oficial de Programação`,
          8,
          205
        );
        const pagTexto = `Página ${i} de ${totalPages} · Emitido em ${dataHoje} ${horaHoje}`;
        doc.text(pagTexto, 289 - doc.getTextWidth(pagTexto), 205);
      }

      const filename = `GRADE_SEMANAL_${slugEmissora.toUpperCase()}_${dataHoje.replace(/\//g, '-')}.pdf`;
      doc.save(filename);
      showToast(`PDF da grade exportado com sucesso: ${filename}`, 'success');
    } catch (err) {
      console.error('Falha ao exportar PDF via jsPDF:', err);
      window.print();
    }
  };

  function verificarAlertas(blocks) {
    const alertBox = document.getElementById('timeline-alert');
    const alertText = document.getElementById('timeline-alert-text');
    if (!alertBox || !alertText) return;

    const issues = window.GradeEditorCore.detectGapsAndOverlaps(blocks);
    if (issues.length > 0) {
      const overlaps = issues.filter(i => i.type === 'overlap').length;
      const gaps = issues.filter(i => i.type === 'gap').length;
      let msg = `⚠️ Atenção: `;
      if (overlaps > 0) msg += `${overlaps} sobreposição(ões) de horário detectada(s). `;
      if (gaps > 0) msg += `${gaps} intervalo(s) vago(s) (buracos) entre programas.`;
      alertText.textContent = msg;
      alertBox.style.display = 'flex';
    } else {
      alertBox.style.display = 'none';
    }
  }



  function gradeTemProgramas(grade) {
    if (!grade || typeof grade !== 'object') return false;
    for (let dow = 0; dow <= 6; dow++) {
      const slots = grade[dow] || [];
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (slot && slot.program && (slot.program.title || slot.program.nome || slot.program.code)) {
          return true;
        }
      }
    }
    return false;
  }

  // Semana guardada existe? Checa os 7 dias (antes só a segunda-feira).
  function semanaTemGradeSalva(semana) {
    if (window.GradeEditorCore && typeof window.GradeEditorCore.semanaTemGradeSalva === 'function') {
      return window.GradeEditorCore.semanaTemGradeSalva(semana);
    }
    if (!semana || typeof semana !== 'object') return false;
    for (let dow = 0; dow <= 6; dow++) {
      if (Array.isArray(semana[dow]) && semana[dow].length > 0) return true;
    }
    return false;
  }


  function obterResumoSemanaAtiva(savedContext) {
    const utils = (typeof window !== "undefined" && window.SemanaUtils) ? window.SemanaUtils : ((typeof SemanaUtils !== "undefined") ? SemanaUtils : null);
    if (!utils) return null;
    const storageKey = getStorageKey();
    const saved = savedContext || JSON.parse(localStorage.getItem(storageKey) || "{}");
    const dataRef = saved.semanaDataBase || saved.gradeSemanalInfo?.dataInicio || new Date();
    const customNum = saved.semanaCustomNumero || saved.gradeSemanalInfo?.numeroSemana || null;
    return utils.obterResumoSemana(dataRef, 0, customNum);
  }

  function obterChaveSemanaAtual(savedContext) {
    const resumo = obterResumoSemanaAtiva(savedContext);
    return resumo ? (resumo.dataInicio || "default") : "default";
  }

  function salvarSemanaAtualEmStorage(saved) {
    if (!saved) return;
    if (!saved.gradesPorSemana) saved.gradesPorSemana = {};
    const chave = obterChaveSemanaAtual(saved);
    saved.gradesPorSemana[chave] = JSON.parse(JSON.stringify(blocksByDay));
  }

  function carregarSemanaEmStorage(saved) {
    if (!saved) return;
    if (!saved.gradesPorSemana) saved.gradesPorSemana = {};
    const chave = obterChaveSemanaAtual(saved);
    if (semanaTemGradeSalva(saved.gradesPorSemana[chave])) {
      blocksByDay = JSON.parse(JSON.stringify(saved.gradesPorSemana[chave]));
    } else {
      // Quando mudar de semana e ainda não houver grade definida, ela aparece limpa!
      blocksByDay = {
        0: window.GradeEditorCore.generateBaseSlots(6, 30),
        1: window.GradeEditorCore.generateBaseSlots(6, 30),
        2: window.GradeEditorCore.generateBaseSlots(6, 30),
        3: window.GradeEditorCore.generateBaseSlots(6, 30),
        4: window.GradeEditorCore.generateBaseSlots(6, 30),
        5: window.GradeEditorCore.generateBaseSlots(6, 30),
        6: window.GradeEditorCore.generateBaseSlots(6, 30)
      };
    }
  }

  function atualizarRotulosSemanaGrade() {
    const resumo = obterResumoSemanaAtiva();
    if (!resumo) return;

    const badge = document.getElementById("badge-grade-semana-info");
    if (badge) {
      badge.textContent = resumo.rotuloCompleto;
    }

    const inputCalendario = document.getElementById("input-semana-calendario");
    if (inputCalendario && resumo.dataInicio) {
      inputCalendario.value = resumo.dataInicio;
    }

    const utils = (typeof window !== "undefined" && window.SemanaUtils) ? window.SemanaUtils : ((typeof SemanaUtils !== "undefined") ? SemanaUtils : null);
    if (!utils) return;

    const dows = [
      { dow: 1, id: "badge-seg", nome: "Segunda", data: resumo.datas[0] },
      { dow: 2, id: "badge-ter", nome: "Terça", data: resumo.datas[1] },
      { dow: 3, id: "badge-qua", nome: "Quarta", data: resumo.datas[2] },
      { dow: 4, id: "badge-qui", nome: "Quinta", data: resumo.datas[3] },
      { dow: 5, id: "badge-sex", nome: "Sexta", data: resumo.datas[4] },
      { dow: 6, id: "badge-sab", nome: "Sábado", data: resumo.datas[5] },
      { dow: 0, id: "badge-dom", nome: "Domingo", data: resumo.datas[6] }
    ];

    dows.forEach(item => {
      const tab = document.querySelector(`.day-tab[data-dow="${item.dow}"]`);
      if (tab) {
        const badgeSpan = document.getElementById(item.id);
        const count = badgeSpan ? badgeSpan.textContent : "0";
        const dataFormatada = utils.formatarDiaMes(item.data);
        tab.innerHTML = `${escapeHtml(item.nome)} <span style="font-size:10.5px;opacity:0.85">(${dataFormatada})</span> <span class="badge" id="${item.id}">${count}</span>`;
      }
    });
  }

  window.selecionarSemanaPorData = function (dataValor) {
    if (!dataValor) return;
    const utils = (typeof window !== "undefined" && window.SemanaUtils) ? window.SemanaUtils : ((typeof SemanaUtils !== "undefined") ? SemanaUtils : null);
    if (!utils) return;

    const storageKey = getStorageKey();
    const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");

    // Salva a semana atual antes de trocar
    salvarSemanaAtualEmStorage(saved);

    const resumo = utils.obterResumoSemana(dataValor, 0, null);
    saved.semanaDataBase = resumo.dataInicio;
    saved.semanaCustomNumero = resumo.numeroSemana;
    if (saved.gradeSemanalInfo) {
      saved.gradeSemanalInfo.numeroSemana = resumo.numeroSemana;
      saved.gradeSemanalInfo.dataInicio = resumo.dataInicio;
      saved.gradeSemanalInfo.dataFim = resumo.dataFim;
      saved.gradeSemanalInfo.descricao = resumo.rotuloCompleto;
    }

    // Carrega a nova semana ou deixa limpa se ainda não existir
    carregarSemanaEmStorage(saved);
    localStorage.setItem(storageKey, JSON.stringify(saved));

    aplicarHerancaNaGradeUI();
    atualizarRotulosSemanaGrade();
    renderActiveView();
    atualizarBadgesDias();

    if (typeof showToast === 'function') {
      showToast(`Semana selecionada: ${resumo.rotuloCompleto}`, "info");
    }
  };

  window.navegarSemana = function (deltaSemanas) {
    const utils = (typeof window !== "undefined" && window.SemanaUtils) ? window.SemanaUtils : ((typeof SemanaUtils !== "undefined") ? SemanaUtils : null);
    if (!utils) return;

    const storageKey = getStorageKey();
    const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");

    let dataBase;
    if (deltaSemanas === 0) {
      dataBase = new Date();
    } else {
      const resumoAtual = obterResumoSemanaAtiva(saved);
      const dt = (resumoAtual && resumoAtual.segunda) ? new Date(resumoAtual.segunda) : new Date();
      dt.setDate(dt.getDate() + deltaSemanas * 7);
      dataBase = dt;
    }

    // Salva a semana atual antes de trocar
    salvarSemanaAtualEmStorage(saved);

    const resumo = utils.obterResumoSemana(dataBase, 0, null);
    saved.semanaDataBase = resumo.dataInicio;
    saved.semanaCustomNumero = resumo.numeroSemana;
    if (saved.gradeSemanalInfo) {
      saved.gradeSemanalInfo.numeroSemana = resumo.numeroSemana;
      saved.gradeSemanalInfo.dataInicio = resumo.dataInicio;
      saved.gradeSemanalInfo.dataFim = resumo.dataFim;
      saved.gradeSemanalInfo.descricao = resumo.rotuloCompleto;
    }

    // Carrega a nova semana ou deixa limpa se ainda não existir
    carregarSemanaEmStorage(saved);
    localStorage.setItem(storageKey, JSON.stringify(saved));

    aplicarHerancaNaGradeUI();
    atualizarRotulosSemanaGrade();
    renderActiveView();
    atualizarBadgesDias();

    if (typeof showToast === 'function') {
      showToast(`Navegado para: ${resumo.rotuloCompleto}`, "info");
    }
  };


  window.gerarGradeSemanaAtualDaAnterior = function () {
    const utils = (typeof window !== "undefined" && window.SemanaUtils) ? window.SemanaUtils : ((typeof SemanaUtils !== "undefined") ? SemanaUtils : null);
    if (!utils) {
      showToast("SemanaUtils não disponível", "error");
      return;
    }
    const storageKey = getStorageKey();
    const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
    const resumoAtual = obterResumoSemanaAtiva(saved);
    if (!resumoAtual || !resumoAtual.dataInicio) {
      showToast("Semana atual não identificada", "error");
      return;
    }

    // Calcula data da semana anterior (-7 dias)
    const dt = new Date(resumoAtual.dataInicio + "T12:00:00Z");
    dt.setUTCDate(dt.getUTCDate() - 7);
    const resumoAnterior = utils.obterResumoSemana(dt, 0, null);
    const chaveAnterior = resumoAnterior.dataInicio;

    const gradeSemanaAnterior = (saved.gradesPorSemana && saved.gradesPorSemana[chaveAnterior])
      ? saved.gradesPorSemana[chaveAnterior]
      : null;

    if (!gradeSemanaAnterior || !gradeTemProgramas(gradeSemanaAnterior)) {
      showToast(`Não há grade anterior disponível (${resumoAnterior.rotuloCompleto}) para gerar a semana atual.`, "warning");
      return;
    }

    const core = (typeof window !== "undefined" && window.GradeRecorrenciaCore) ? window.GradeRecorrenciaCore : ((typeof GradeRecorrenciaCore !== "undefined") ? GradeRecorrenciaCore : null);
    if (!core || typeof core.gerarGradeSemanaComBaseAnterior !== "function") {
      showToast("Motor de geração semanal não disponível", "error");
      return;
    }

    const resultado = core.gerarGradeSemanaComBaseAnterior({
      gradeSemanaAnterior,
      episodeQueues: recurrenceState.episodeQueues || {},
      cursoresIniciais: recurrenceState.cursores || {},
      recurrenceSlots: recurrenceState.slots || {}
    });

    blocksByDay = resultado.gradeNovaPorDia;
    if (resultado.cursoresAtualizados) {
      recurrenceState.cursores = resultado.cursoresAtualizados;
      persistirEstadoRecorrencia();
    }

    const chaveAtual = obterChaveSemanaAtual();
    if (!saved.gradesPorSemana) saved.gradesPorSemana = {};
    saved.gradesPorSemana[chaveAtual] = blocksByDay;
    saved.gradeBlocksByDay = blocksByDay;
    localStorage.setItem(storageKey, JSON.stringify(saved));
    isDirty = true;

    aplicarHerancaNaGradeUI();
    renderActiveView();
    atualizarBadgesDias();

    showToast(
      `Grade gerada com base na semana anterior (${resumoAnterior.rotuloCompleto})! ${resultado.resumo.totalSlots} horários, ${resultado.resumo.ineditosAvancados} inéditos avançados na fila, ${resultado.resumo.reprisesVinculadas} reprises vinculadas.`,
      "success"
    );
  };

  window.ajustarNumeroSemanaGrade = function () {
    const storageKey = getStorageKey();
    const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
    const resumo = obterResumoSemanaAtiva();
    const atual = resumo ? resumo.numeroSemana : 46;
    const resp = prompt(
      `Número oficial desta semana:\n(Ex: digite 45 para EBC / TV Brasil ou 46 para calendário geral)`,
      atual
    );
    if (resp === null) return;
    const num = parseInt(resp.trim(), 10);
    if (num >= 1 && num <= 53) {
      saved.semanaCustomNumero = num;
      if (saved.gradeSemanalInfo) {
        saved.gradeSemanalInfo.numeroSemana = num;
        saved.gradeSemanalInfo.descricao = `Semana ${num} (${resumo.periodoFormatado})`;
      }
      localStorage.setItem(storageKey, JSON.stringify(saved));
      atualizarRotulosSemanaGrade();
      if (typeof showToast === 'function') {
        showToast(`Semana ajustada para Semana ${num}!`, "success");
      }
    }
  };

  function atualizarBadgesDias() {
    [0, 1, 2, 3, 4, 5, 6].forEach(d => {
      const badgeId = { 1: 'badge-seg', 2: 'badge-ter', 3: 'badge-qua', 4: 'badge-qui', 5: 'badge-sex', 6: 'badge-sab', 0: 'badge-dom' }[d];
      const el = document.getElementById(badgeId);
      if (el) {
        const blocks = blocksByDay[d] || [];
        const count = blocks.filter(b => b.program && b.program.title).length;
        el.textContent = count;
      }
    });
  }

  /* ══════════════════════════════════════════════════════════
     AÇÕES DO USUÁRIO & MANIPULAÇÃO DA GRADE
     ══════════════════════════════════════════════════════════ */
  window.switchDay = function (dow) {
    currentDow = Number(dow);
    viewMode = 'day';
    document.querySelectorAll('#day-tabs-container .day-tab').forEach(tab => {
      tab.classList.toggle('active', tab.getAttribute('data-dow') === String(dow));
    });
    renderActiveView();
  };

  window.switchViewMode = function (mode) {
    viewMode = mode;
    document.querySelectorAll('#day-tabs-container .day-tab').forEach(tab => {
      tab.classList.toggle('active', tab.getAttribute('data-dow') === mode);
    });
    renderActiveView();
  };

  window.toggleSidebarAcervo = function () {
    const sb = document.getElementById('sidebar-acervo');
    if (!sb) return;
    sb.classList.toggle('collapsed');
    const isCollapsed = sb.classList.contains('collapsed');
    const strip = sb.querySelector('.sidebar-collapsed-strip');
    if (strip) strip.style.display = isCollapsed ? 'flex' : 'none';
    const tbBtn = document.getElementById('btn-toggle-acervo-toolbar');
    if (tbBtn) tbBtn.textContent = isCollapsed ? '📂 Abrir Acervo' : '◀ Recolher Acervo';
    const sbBtn = document.getElementById('btn-toggle-sidebar');
    if (sbBtn) sbBtn.textContent = isCollapsed ? '▶' : '◀';
    try { localStorage.setItem('grade_sidebar_collapsed', isCollapsed ? '1' : '0'); } catch (_) {}
  };

  window.goToDayAndSlot = function (dow, slotIdx) {
    window.switchDay(dow);
    setTimeout(() => {
      const el = document.getElementById(`slot-${slotIdx}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('drag-over');
        setTimeout(() => el.classList.remove('drag-over'), 800);
      }
    }, 100);
  };

  window.filtrarProgramas = function () {
    renderAcervo();
  };

  window.quickAddToNextSlot = function (progIdx) {
    const p = programas[progIdx];
    if (!p) return;
    const blocks = blocksByDay[currentDow] || [];
    // Encontra o primeiro slot livre
    let emptyIdx = blocks.findIndex(b => !b.program || !b.program.title);
    if (emptyIdx === -1) emptyIdx = blocks.length - 1;

    blocksByDay[currentDow] = window.GradeEditorCore.assignProgramToSlot(
      blocks, emptyIdx, p, { cascade: isCascadeEnabled(), adoptDuration: true }
    );
    const progFaixa = (p.faixaOcupada || p.faixa_ocupada || '').trim();
    if (progFaixa) {
      const slotKey = getSlotKey(currentDow, emptyIdx);
      if (!recurrenceState.slots[slotKey]) recurrenceState.slots[slotKey] = { tipoExibicao: 'inedito' };
      recurrenceState.slots[slotKey].faixaNome = progFaixa;
      recurrenceState.slots[slotKey].subprogramaDe = progFaixa;
    }
    isDirty = true;
    renderTimeline();
    atualizarBadgesDias();
    showToast(`"${p.title || p.nome}" adicionado às ${blocksByDay[currentDow][emptyIdx].time}`);
  };

  window.ajustarTempoSlot = function (slotIdx, deltaMin) {
    const blocks = blocksByDay[currentDow] || [];
    const cur = blocks[slotIdx];
    if (!cur) return;
    const curSec = cur.durationSec || window.GradeEditorCore.timeToSec(cur.duration);
    const newSec = Math.max(60, curSec + deltaMin * 60);

    blocksByDay[currentDow] = window.GradeEditorCore.adjustBlockDuration(
      blocks, slotIdx, newSec, { cascade: isCascadeEnabled() }
    );
    isDirty = true;
    renderTimeline();
    showToast(`Duração alterada para ${window.GradeEditorCore.secToTime(newSec)}`);
  };

  window.definirTempoSlot = function (slotIdx, valStr) {
    const blocks = blocksByDay[currentDow] || [];
    const newSec = window.GradeEditorCore.timeToSec(valStr);
    if (!newSec || newSec < 60) {
      renderTimeline(); // restaura
      return;
    }
    blocksByDay[currentDow] = window.GradeEditorCore.adjustBlockDuration(
      blocks, slotIdx, newSec, { cascade: isCascadeEnabled() }
    );
    isDirty = true;
    renderTimeline();
  };

  window.limparSlot = function (slotIdx) {
    const blocks = blocksByDay[currentDow] || [];
    blocksByDay[currentDow] = window.GradeEditorCore.removeProgramFromSlot(blocks, slotIdx);
    isDirty = true;
    renderTimeline();
    atualizarBadgesDias();
  };

  window.compactarGrade = function () {
    const blocks = blocksByDay[currentDow] || [];
    const filled = blocks.filter(b => b.program && b.program.title);
    if (filled.length === 0) {
      showToast('Não há programas para compactar neste dia.');
      return;
    }
    // Reorganiza a partir das 06:00:00 sem espaços vazios
    let curSec = 6 * 3600;
    const reordered = [];
    filled.forEach((b, i) => {
      const durSec = b.durationSec || window.GradeEditorCore.timeToSec(b.duration) || 1800;
      const startTime = window.GradeEditorCore.secToTime(curSec);
      const endTime = window.GradeEditorCore.secToTime(curSec + durSec);
      reordered.push({
        ...b,
        index: i,
        time: startTime,
        duration: window.GradeEditorCore.secToTime(durSec),
        durationSec: durSec,
        endTime: endTime,
      });
      curSec += durSec;
    });

    // Se faltar para completar 48 slots, preenche o restante
    const base = window.GradeEditorCore.generateBaseSlots(6, 30);
    while (reordered.length < 48) {
      const i = reordered.length;
      const startTime = window.GradeEditorCore.secToTime(curSec);
      const durSec = 1800;
      reordered.push({
        id: `slot_${i}_${startTime.replace(/:/g, '')}`,
        index: i,
        time: startTime,
        duration: '00:30:00',
        durationSec: durSec,
        endTime: window.GradeEditorCore.secToTime(curSec + durSec),
        program: null,
      });
      curSec += durSec;
    }

    blocksByDay[currentDow] = reordered;
    isDirty = true;
    renderTimeline();
    showToast('Grade compactada com sucesso!', 'success');
  };

  window.abrirModalLimparGrade = function () {
    const modal = document.getElementById('modal-limpar-grade');
    const labelDia = document.getElementById('modal-limpar-dia-nome');
    const labelSemana = document.getElementById('modal-limpar-semana-nome');
    if (labelDia) {
      labelDia.textContent = `Limpar apenas ${DOW_NAMES[currentDow]}`;
    }
    if (labelSemana) {
      const resumoSemana = (typeof obterResumoSemanaAtiva === 'function') ? obterResumoSemanaAtiva() : null;
      labelSemana.textContent = resumoSemana?.rotuloCompleto ? `Limpar SEMANA TODA (${resumoSemana.rotuloCompleto})` : 'Limpar a SEMANA TODA (Segunda a Domingo)';
    }
    if (modal) modal.style.display = 'flex';
  };

  window.fecharModalLimparGrade = function () {
    const modal = document.getElementById('modal-limpar-grade');
    if (modal) modal.style.display = 'none';
  };

  window.limparDiaAtual = function (ignorarConfirm = false) {
    if (!ignorarConfirm && !confirm(`Tem certeza que deseja limpar todos os programas de ${DOW_NAMES[currentDow]}?`)) return;
    if (window.GradeEditorCore && typeof window.GradeEditorCore.limparDia === 'function') {
      blocksByDay = window.GradeEditorCore.limparDia(blocksByDay, currentDow);
    } else {
      blocksByDay[currentDow] = window.GradeEditorCore.generateBaseSlots(6, 30);
    }
    if (recurrenceState && recurrenceState.slots) {
      Object.keys(recurrenceState.slots).forEach(k => {
        if (k.startsWith(`${currentDow}:`)) {
          delete recurrenceState.slots[k];
        }
      });
    }
    isDirty = true;
    atualizarBadgesDias();
    if (typeof aplicarHerancaNaGradeUI === 'function') aplicarHerancaNaGradeUI();
    renderActiveView();
    if (typeof renderAuditoriaGrade === 'function') renderAuditoriaGrade();
    window.fecharModalLimparGrade();
    showToast(`Programação de ${DOW_NAMES[currentDow]} limpa.`);
  };

  window.limparSemanaToda = function (ignorarConfirm = false) {
    const resumoSemana = (typeof obterResumoSemanaAtiva === 'function') ? obterResumoSemanaAtiva() : null;
    const nomeSemana = resumoSemana?.rotuloCompleto || 'Semana Ativa';
    if (!ignorarConfirm && !confirm(`ATENÇÃO: Deseja realmente LIMPAR TODA A GRADE DA SEMANA?\n\n(${nomeSemana})\n\nTodos os programas de Segunda a Domingo serão removidos e os slots ficarão vazios.`)) {
      return;
    }
    if (window.GradeEditorCore && typeof window.GradeEditorCore.limparSemana === 'function') {
      blocksByDay = window.GradeEditorCore.limparSemana(blocksByDay);
    } else {
      for (let dow = 0; dow <= 6; dow++) {
        blocksByDay[dow] = window.GradeEditorCore.generateBaseSlots(6, 30);
      }
    }
    if (recurrenceState && recurrenceState.slots) {
      recurrenceState.slots = {};
    }
    isDirty = true;
    atualizarBadgesDias();
    if (typeof aplicarHerancaNaGradeUI === 'function') aplicarHerancaNaGradeUI();
    renderActiveView();
    if (typeof renderAuditoriaGrade === 'function') renderAuditoriaGrade();
    window.fecharModalLimparGrade();
    showToast(`Grade completa da ${nomeSemana} foi limpa com sucesso.`, 'info');
  };

  window.resolverConflitos = function () {
    window.compactarGrade();
  };

  /* ══════════════════════════════════════════════════════════
     DRAG AND DROP NATIVO (HTML5)
     ══════════════════════════════════════════════════════════ */
  let dragSource = null; // { type: 'acervo', data } | { type: 'slot', slotIndex }

  window.onProgDragStart = function (e, progIdx) {
    const p = programas[progIdx];
    if (!p) return;
    dragSource = { type: 'acervo', data: p };
    e.dataTransfer.setData('application/json', JSON.stringify({ type: 'acervo', data: p }));
    e.dataTransfer.effectAllowed = 'copyMove';
  };

  window.onSlotDragStart = function (e, slotIdx) {
    dragSource = { type: 'slot', slotIndex: slotIdx };
    e.dataTransfer.setData('application/json', JSON.stringify({ type: 'slot', slotIndex: slotIdx }));
    e.dataTransfer.effectAllowed = 'move';
  };

  window.onSlotDragOver = function (e, slotIdx) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const el = document.getElementById(`slot-${slotIdx}`);
    if (el) el.classList.add('drag-over');
  };

  window.onSlotDragLeave = function (e, slotIdx) {
    const el = document.getElementById(`slot-${slotIdx}`);
    if (el) el.classList.remove('drag-over');
  };

  window.onSlotDrop = function (e, targetIdx) {
    e.preventDefault();
    const el = document.getElementById(`slot-${targetIdx}`);
    if (el) el.classList.remove('drag-over');

    let payload = null;
    try {
      const raw = e.dataTransfer.getData('application/json');
      if (raw) payload = JSON.parse(raw);
    } catch (_) {}

    if (!payload && dragSource) payload = dragSource;
    if (!payload) return;

    const blocks = blocksByDay[currentDow] || [];

    if (payload.type === 'acervo') {
      blocksByDay[currentDow] = window.GradeEditorCore.assignProgramToSlot(
        blocks, targetIdx, payload.data, { cascade: isCascadeEnabled(), adoptDuration: true }
      );
      const progFaixa = (payload.data.faixaOcupada || payload.data.faixa_ocupada || '').trim();
      if (progFaixa) {
        const slotKey = getSlotKey(currentDow, targetIdx);
        if (!recurrenceState.slots[slotKey]) recurrenceState.slots[slotKey] = { tipoExibicao: 'inedito' };
        recurrenceState.slots[slotKey].faixaNome = progFaixa;
        recurrenceState.slots[slotKey].subprogramaDe = progFaixa;
      }
      isDirty = true;
      renderTimeline();
      atualizarBadgesDias();
      showToast(`"${payload.data.title || payload.data.nome}" colocado às ${blocksByDay[currentDow][targetIdx].time}`);
    } else if (payload.type === 'slot') {
      const fromIdx = payload.slotIndex;
      if (fromIdx === targetIdx) return;

      // Troca ou move
      const sourceSlot = blocks[fromIdx];
      const targetSlot = blocks[targetIdx];

      const tempProg = sourceSlot.program;
      sourceSlot.program = targetSlot.program;
      targetSlot.program = tempProg;

      isDirty = true;
      renderTimeline();
      atualizarBadgesDias();
      showToast(`Programas movidos entre ${sourceSlot.time} e ${targetSlot.time}`);
    }

    dragSource = null;
  };

  /* ══════════════════════════════════════════════════════════
     MODAL: COPIAR DIA
     ══════════════════════════════════════════════════════════ */
  window.openCopyDayModal = function () {
    const modal = document.getElementById('modal-copy-day');
    const nameEl = document.getElementById('copy-source-day-name');
    if (!modal) return;
    if (nameEl) nameEl.textContent = DOW_NAMES[currentDow];
    // Desmarca todos
    document.querySelectorAll('input[name="copy-dest"]').forEach(chk => {
      chk.checked = false;
      chk.disabled = (Number(chk.value) === currentDow);
    });
    modal.style.display = 'flex';
  };

  window.closeCopyDayModal = function () {
    const modal = document.getElementById('modal-copy-day');
    if (modal) modal.style.display = 'none';
  };

  window.selecionarDiasUteis = function () {
    document.querySelectorAll('input[name="copy-dest"]').forEach(chk => {
      const v = Number(chk.value);
      chk.checked = (v >= 1 && v <= 5 && v !== currentDow);
    });
  };

  window.selecionarFimDeSemana = function () {
    document.querySelectorAll('input[name="copy-dest"]').forEach(chk => {
      const v = Number(chk.value);
      chk.checked = ((v === 6 || v === 0) && v !== currentDow);
    });
  };

  window.confirmarCopiaDia = function () {
    const targets = [];
    document.querySelectorAll('input[name="copy-dest"]:checked').forEach(chk => {
      targets.push(Number(chk.value));
    });

    if (targets.length === 0) {
      alert('Selecione pelo menos um dia de destino.');
      return;
    }

    const sourceBlocks = blocksByDay[currentDow] || [];
    targets.forEach(destDow => {
      blocksByDay[destDow] = sourceBlocks.map(b => ({
        ...b,
        id: `slot_${b.index}_${b.time.replace(/:/g, '')}`,
        program: b.program ? { ...b.program } : null,
      }));
    });

    isDirty = true;
    if (typeof window.closeCopyDayModal === 'function') window.closeCopyDayModal();
    atualizarBadgesDias();
    showToast(`Programação copiada para ${targets.length} dia(s).`, 'success');
  };

  /* ══════════════════════════════════════════════════════════
     MODAL: NOVO PROGRAMA RÁPIDO
     ══════════════════════════════════════════════════════════ */
  window.abrirNovoProgramaRapido = function () {
    const m = document.getElementById('modal-quick-prog');
    if (m) m.style.display = 'flex';
    document.getElementById('quick-prog-title')?.focus();
  };

  window.closeQuickProgModal = function () {
    const m = document.getElementById('modal-quick-prog');
    if (m) m.style.display = 'none';
  };

  window.salvarNovoProgramaRapido = function () {
    const title = document.getElementById('quick-prog-title')?.value.trim();
    const code = document.getElementById('quick-prog-code')?.value.trim();
    const dur = document.getElementById('quick-prog-dur')?.value.trim() || '00:30:00';

    if (!title) {
      alert('Informe o título do programa.');
      return;
    }

    const novo = {
      title,
      code,
      tempo: dur,
      categoria: 'Geral',
    };
    programas.unshift(novo);
    if (typeof window.closeQuickProgModal === 'function') window.closeQuickProgModal();
    renderAcervo();
    showToast(`Programa "${title}" adicionado ao acervo.`, 'success');
  };

  /* ══════════════════════════════════════════════════════════
     CONFIGURAÇÃO DE RECORRÊNCIA, FILAS E EXCEÇÕES PONTUAIS
     ══════════════════════════════════════════════════════════ */
  function getRecurrenceStorageKey() {
    const emissoraId = window.EmissoraContext ? window.EmissoraContext.getEmissoraAtivaId() : null;
    const userId = currentUser?.id || 'sem-usuario';
    return `gradeRecorrencia_${userId}_${emissoraId || 'sem-emissora'}`;
  }

  function getSlotKey(dow, idx) {
    const block = blocksByDay[dow]?.[idx];
    return block ? `${dow}|${block.time}` : `${dow}|${idx}`;
  }

  function getProgramKey(program) {
    if (!program) return '';
    return String(program.code || program.id || program.title || program.nome || '').trim();
  }

  function formatDayName(dow) {
    return DOW_NAMES[dow] || `Dia ${dow}`;
  }

  function renderRecurrenceBadge(dow, idx) {
    const block = blocksByDay[dow]?.[idx];
    if (!block?.program) return '';
    const rule = recurrenceState.slots[getSlotKey(dow, idx)] || { tipoExibicao: 'fixo' };
    if (rule.tipoExibicao === 'reprise') {
      const origin = rule.origemReprise || {};
      return `<span class="badge-recurrence badge-reprise" title="Reprise de ${escapeHtml(formatDayName(origin.diaSemana))} às ${escapeHtml(origin.horario || '')}">↺ Reprise</span>`;
    }
    if (rule.tipoExibicao === 'inedito') {
      return `<span class="badge-recurrence badge-inedito" title="Exibição inédita: avança a fila">★ Inédito</span>`;
    }
    return `<span class="badge-recurrence" style="background:#f1f5f9;color:#475569;border-color:#cbd5e1" title="Horário fixo: não avança fila de episódios">● Fixo</span>`;
  }

  function obterClassificacaoSlot(dow, idx) {
    const block = blocksByDay[dow]?.[idx];
    if (!block?.program) return null;
    const rule = recurrenceState.slots[getSlotKey(dow, idx)] || {};
    const slotInfo = {
      ...block,
      classificacao: rule.classificacao || block.classificacao || block.program.classificacao,
      tipoExibicao: rule.tipoExibicao || block.tipoExibicao || 'fixo'
    };
    if (window.GradeRecorrenciaCore && window.GradeRecorrenciaCore.detectarClassificacao) {
      return window.GradeRecorrenciaCore.detectarClassificacao(slotInfo);
    }
    return null;
  }

  function renderClassificacaoBadge(dow, idx) {
    const classif = obterClassificacaoSlot(dow, idx);
    if (!classif) return '';
    return `<span class="badge-recurrence" style="background:${classif.bgBadge};color:${classif.corTexto};border-color:${classif.borderBadge};font-weight:600" title="Classificação Oficial: ${escapeHtml(classif.label)}">${escapeHtml(classif.label)}</span>`;
  }

  function renderFaixaBadge(dow, idx) {
    const block = blocksByDay[dow]?.[idx];
    if (!block?.program) return '';
    const rule = recurrenceState.slots[getSlotKey(dow, idx)] || {};
    const isFaixa = rule.isFaixa || block.isFaixa || block.program.isFaixa || /ANIMADA|FAIXA/i.test(block.program.title || '');
    if (isFaixa) {
      const subs = rule.subprogramas || block.subprogramas || block.program.subprogramas || [];
      return `<button type="button" onclick="event.stopPropagation();abrirGerenciadorFaixa(${dow}, ${idx})" class="badge-recurrence" style="background:#fdf2f8;color:#831843;border-color:#f472b6;cursor:pointer;font-weight:700">🎪 Faixa Composta (${subs.length})</button> <button type="button" onclick="event.stopPropagation();desmembrarFaixaEmSlots(${dow}, ${idx})" class="badge-recurrence" style="background:#ecfdf5;color:#065f46;border-color:#10b981;cursor:pointer;font-weight:700">⚡ Desmembrar</button>`;
    }
    const faixaNome = (rule.faixaNome || block.faixaNome || block.program.faixaNome || block.program.faixaOcupada || rule.subprogramaDe || '').trim();
    if (faixaNome) return `<span class="badge-recurrence" style="background:#fdf2f8;color:#831843;border-color:#f472b6">🎪 ${escapeHtml(faixaNome)}</span> <button type="button" onclick="event.stopPropagation();reagruparFaixa(${dow}, ${idx})" class="badge-recurrence" style="background:#fefce8;color:#854d0e;border-color:#eab308;cursor:pointer;font-weight:700">🔗 Reagrupar</button>`;
    return '';
  }

  function atualizarBadgeExcecoes() {
    const count = Object.values(recurrenceState.dateExceptions || {}).reduce((sum, day) => sum + Object.keys(day || {}).length, 0);
    const badge = document.getElementById('badge-excecoes-count');
    if (badge) badge.textContent = String(count);
  }

  function renderListarExcecoes() {
    const container = document.getElementById('lista-excecoes-cards');
    const count = document.getElementById('modal-excecoes-count');
    if (!container) return;
    const items = [];
    Object.entries(recurrenceState.dateExceptions || {}).forEach(([data, horarios]) => {
      Object.entries(horarios || {}).forEach(([horario, exc]) => items.push({ data, horario, ...exc }));
    });
    items.sort((a,b) => `${a.data} ${a.horario}`.localeCompare(`${b.data} ${b.horario}`));
    if (count) count.textContent = String(items.length);
    atualizarBadgeExcecoes();
    if (!items.length) {
      container.innerHTML = '<div style="padding:18px;text-align:center;color:#64748b;font-size:12px">Nenhuma exceção cadastrada para esta emissora.</div>';
      return;
    }
    container.innerHTML = items.map(item => {
      const label = item.tipoExcecao === 'cancelar_slot' ? 'Horário cancelado' : item.tipoExcecao === 'substituir_programa' ? `Programa: ${item.programaNome || 'Especial'}` : `Episódio: ${item.episodioTitulo || 'Especial'}`;
      return `<div style="border:1px solid #e2e8f0;border-left:4px solid #8b5cf6;border-radius:6px;padding:9px 11px;background:#fff;display:flex;justify-content:space-between;gap:12px;align-items:center">
        <div><div style="font-weight:700;font-size:12px">${escapeHtml(item.data)} · ${escapeHtml(item.horario)}</div><div style="font-size:11px;color:#475569;margin-top:3px">${escapeHtml(label)}</div>${item.motivo ? `<div style="font-size:10px;color:#64748b;margin-top:2px">${escapeHtml(item.motivo)}</div>` : ''}</div>
        <button type="button" class="btn-outline" style="padding:3px 8px;color:#b91c1c" onclick="removerExcecaoData('${escapeHtml(item.data)}','${escapeHtml(item.horario)}')">Remover</button>
      </div>`;
    }).join('');
  }

  window.abrirModalExcecoes = function (data='', horario='') {
    const modal = document.getElementById('modal-excecoes-data');
    if (!modal) return;
    const inputData = document.getElementById('excecao-input-data');
    const inputHora = document.getElementById('excecao-input-hora');
    if (inputData) { const now = new Date(); const localDate = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`; inputData.value = data || localDate; }
    if (inputHora) inputHora.value = horario || '08:00:00';
    exceptionContext = data || horario ? { data, horario } : null;
    if (typeof window.atualizarCamposTipoExcecao === 'function') window.atualizarCamposTipoExcecao();
    renderListarExcecoes();
    window.switchModalExcecaoTab('nova');
    modal.style.display = 'flex';
  };

  window.closeModalExcecoes = function () {
    const modal = document.getElementById('modal-excecoes-data');
    if (modal) modal.style.display = 'none';
  };

  window.switchModalExcecaoTab = function (tab) {
    const isNova = tab === 'nova';
    const novo = document.getElementById('panel-nova-excecao');
    const lista = document.getElementById('panel-lista-excecoes');
    const btnNova = document.getElementById('tab-btn-nova-excecao');
    const btnLista = document.getElementById('tab-btn-lista-excecoes');
    if (novo) novo.style.display = isNova ? 'flex' : 'none';
    if (lista) lista.style.display = isNova ? 'none' : 'block';
    if (btnNova) btnNova.classList.toggle('active', isNova);
    if (btnLista) btnLista.classList.toggle('active', !isNova);
  };

  window.atualizarCamposTipoExcecao = function () {
    const tipo = document.getElementById('excecao-select-tipo')?.value;
    const ep = document.getElementById('campo-excecao-episodio');
    const prog = document.getElementById('campo-excecao-programa');
    if (ep) ep.style.display = tipo === 'substituir_episodio' ? 'block' : 'none';
    if (prog) prog.style.display = tipo === 'substituir_programa' ? 'block' : 'none';
  };

  window.salvarNovaExcecao = function () {
    const data = document.getElementById('excecao-input-data')?.value;
    const horario = document.getElementById('excecao-input-hora')?.value.trim();
    const tipoExcecao = document.getElementById('excecao-select-tipo')?.value;
    const episodioTitulo = document.getElementById('excecao-input-ep-titulo')?.value.trim();
    const programaNome = document.getElementById('excecao-input-prog-nome')?.value.trim();
    const motivo = document.getElementById('excecao-input-motivo')?.value.trim();
    const avancarFila = !!document.getElementById('excecao-input-avancar-fila')?.checked;
    if (!data || !horario || !/^\d{2}:\d{2}(:\d{2})?$/.test(horario)) {
      alert('Informe uma data e um horário válido (HH:MM ou HH:MM:SS).');
      return;
    }
    if (tipoExcecao === 'substituir_episodio' && !episodioTitulo) {
      alert('Informe o título do episódio substituto.');
      return;
    }
    if (tipoExcecao === 'substituir_programa' && !programaNome) {
      alert('Informe o nome do programa substituto.');
      return;
    }
    const horarioNormalizado = horario.length === 5 ? `${horario}:00` : horario;
    try {
      recurrenceState.dateExceptions = window.GradeRecorrenciaCore.cadastrarExcecao(recurrenceState.dateExceptions, {
        data, horario: horarioNormalizado, tipoExcecao,
        episodioTitulo, programaNome, motivo, avancarFila
      });
      persistirEstadoRecorrencia();
      renderListarExcecoes();
      renderActiveView();
      showToast('Exceção salva somente para essa data.', 'success');
      document.getElementById('excecao-input-ep-titulo').value = '';
      document.getElementById('excecao-input-prog-nome').value = '';
      document.getElementById('excecao-input-motivo').value = '';
    } catch (err) {
      console.error(err);
      showToast('Não foi possível salvar a exceção.', 'error');
    }
  };

  window.removerExcecaoData = function (data, horario) {
    if (!confirm(`Remover a exceção de ${data} às ${horario}? A regra semanal voltará a valer nessa data.`)) return;
    recurrenceState.dateExceptions = window.GradeRecorrenciaCore.removerExcecao(recurrenceState.dateExceptions, data, horario);
    persistirEstadoRecorrencia();
    renderListarExcecoes();
    renderActiveView();
    showToast('Exceção removida; a regra semanal foi restaurada.', 'success');
  };

  window.abrirExcecaoParaSlotAtual = function () {
    const modal = document.getElementById('modal-config-slot');
    if (!slotConfigContext) return;
    const block = blocksByDay[slotConfigContext.dow]?.[slotConfigContext.idx];
    if (modal) modal.style.display = 'none';
    window.abrirModalExcecoes('', block?.time || '08:00:00');
  };

  // Converte a matriz visual para o formato puro aceito pelo motor de herança.
  function obterGradeHerancaUI() {
    const grade = {};
    [0,1,2,3,4,5,6].forEach(d => {
      grade[d] = (blocksByDay[d] || []).map((block, idx) => {
        const rule = recurrenceState.slots[getSlotKey(d, idx)] || {};
        const prog = block.program || {};
        return {
          id: `slot-${d}-${idx}`, diaSemana: Number(d), horario: block.time,
          tipoExibicao: rule.tipoExibicao || 'fixo', programaId: getProgramKey(prog),
          programaNome: prog.title || prog.nome || '', episodio: block.episodio || rule.episodio || null,
          origemReprise: rule.origemReprise || block.origemReprise || null,
          mestreSlotId: rule.mestreSlotId || block.mestreSlotId || null,
          bloquearHeranca: !!(rule.bloquearHeranca || block.bloquearHeranca),
          classificacao: rule.classificacao || block.classificacao || null,
          faixaOcupada: rule.faixaNome || block.faixaNome || prog.faixaOcupada || null
        };
      });
    });
    return grade;
  }

  function aplicarHerancaNaGradeUI() {
    if (!window.GradeRecorrenciaCore?.propagarHerancaGradeSemana) return obterGradeHerancaUI();
    const grade = window.GradeRecorrenciaCore.propagarHerancaGradeSemana(obterGradeHerancaUI());
    [0,1,2,3,4,5,6].forEach(d => {
      (grade[d] || []).forEach((slot, idx) => {
        const block = blocksByDay[d]?.[idx];
        if (!block) return;
        if (slot.episodio) block.episodio = slot.episodio;
        block.mestreSlotId = slot.mestreSlotId || block.mestreSlotId;
        const rule = recurrenceState.slots[getSlotKey(d, idx)];
        if (rule) {
          if (slot.episodio) rule.episodio = slot.episodio;
          if (slot.mestreSlotId) rule.mestreSlotId = slot.mestreSlotId;
          if (slot.origemReprise) rule.origemReprise = slot.origemReprise;
        }
      });
    });
    return grade;
  }

  function lerEpisodioDoFormulario() {
    const titulo = (document.getElementById('slot-ep-titulo')?.value || '').trim();
    const codigo = (document.getElementById('slot-ep-codigo')?.value || '').trim();
    const temporada = document.getElementById('slot-ep-temporada')?.value;
    const numero = document.getElementById('slot-ep-numero')?.value;
    const duracao = (document.getElementById('slot-ep-duracao')?.value || '').trim();
    const blocos = [...document.querySelectorAll('#container-blocos-episodio .linha-bloco-episodio')].map((row, i) => ({
      bloco: i + 1,
      duracao: (row.querySelector('.input-bloco-duracao')?.value || '').trim(),
      code: (row.querySelector('.input-bloco-codigo')?.value || '').trim()
    })).filter(b => b.duracao);
    if (!titulo && !codigo && !blocos.length) return null;
    const episodio = { titulo: titulo || 'Episódio', codigo: codigo || null,
      temporada: temporada ? Number(temporada) : null, episodioNumero: numero ? Number(numero) : null,
      duracaoTotal: duracao || null, blocos };
    return window.GradeRecorrenciaCore?.normalizarEpisodio
      ? window.GradeRecorrenciaCore.normalizarEpisodio(episodio) : episodio;
  }

  window.adicionarBlocoEpisodioSlot = function (dados = {}) {
    const container = document.getElementById('container-blocos-episodio');
    if (!container) return;
    const n = container.children.length + 1;
    const row = document.createElement('div');
    row.className = 'linha-bloco-episodio';
    row.style.cssText = 'display:grid;grid-template-columns:36px 110px 1fr auto;gap:5px;align-items:center';
    const label = document.createElement('strong'); label.textContent = `B${n}`;
    const duration = document.createElement('input'); duration.className = 'search-input input-bloco-duracao'; duration.placeholder = '00:13:00'; duration.value = dados.duracao || '';
    const code = document.createElement('input'); code.className = 'search-input input-bloco-codigo'; code.placeholder = 'Código do bloco'; code.value = dados.code || '';
    [duration, code].forEach(el => { el.style.cssText = 'background:#fff;padding:2px 6px;font-size:11px'; });
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn-outline'; remove.textContent = '×'; remove.title = 'Remover bloco';
    remove.onclick = () => row.remove();
    row.append(label, duration, code, remove); container.appendChild(row);
  };

  window.limparEpisodioSlotAtual = function () {
    ['slot-ep-titulo','slot-ep-codigo','slot-ep-temporada','slot-ep-numero','slot-ep-duracao'].forEach(id => { const el=document.getElementById(id); if(el) el.value=''; });
    const container=document.getElementById('container-blocos-episodio'); if(container) container.innerHTML='';
  };

  window.atualizarPreviewRepriseOrigem = function () {
    const val=document.getElementById('select-origem-reprise')?.value || '';
    const preview=document.getElementById('reprise-origem-preview');
    const text=document.getElementById('reprise-preview-texto');
    if(!preview || !text) return;
    const [d,h]=val.split('|');
    const idx=(blocksByDay[Number(d)]||[]).findIndex(b=>b.time===h);
    const b=idx >= 0 ? blocksByDay[Number(d)][idx] : null;
    const ep=b?.episodio || (idx >= 0 ? recurrenceState.slots[getSlotKey(Number(d),idx)]?.episodio : null);
    preview.style.display=val.includes('|') ? 'block' : 'none';
    text.textContent=ep?.titulo ? `Episódio do inédito: ${ep.titulo}${ep.codigo ? ` · ${ep.codigo}` : ''}` : 'O horário inédito ainda não tem episódio cadastrado; a reprise acompanhará quando for preenchido.';
  };

  window.abrirModalAuditoriaGrade = function () {
    renderAuditoriaGrade(); const modal=document.getElementById('modal-auditoria-grade'); if(modal) modal.style.display='flex';
  };
  window.closeModalAuditoriaGrade = function () { const modal=document.getElementById('modal-auditoria-grade'); if(modal) modal.style.display='none'; };

  function renderAuditoriaGrade() {
    const container=document.getElementById('auditoria-conteudo'); if(!container) return;
    const core=window.GradeRecorrenciaCore;
    if(!core?.validarConsistenciaReprises) { container.textContent='Auditoria indisponível.'; return; }
    const rel=core.validarConsistenciaReprises(obterGradeHerancaUI());
    const s=rel.estatisticas;
    const cards=[['Slots',s.totalSlots],['Inéditos',`${s.ineditosComEpisodio}/${s.totalIneditos} com episódio`],['Reprises',`${s.reprisesVinculadas}/${s.totalReprises} vinculadas`],['Fixos',s.totalFixos]];
    const summary=document.createElement('div'); summary.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px';
    cards.forEach(([name,value])=>{const card=document.createElement('div');card.style.cssText='padding:10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;text-align:center';const strong=document.createElement('strong');strong.textContent=String(value);const small=document.createElement('div');small.textContent=name;card.append(strong,small);summary.appendChild(card);});
    container.replaceChildren(summary);
    const issues=[...(rel.erros||[]).map(x=>({...x,severidade:'erro'})),...(rel.alertas||[]).map(x=>({...x,severidade:'aviso'}))];
    if(!issues.length){const ok=document.createElement('div');ok.style.cssText='padding:12px;background:#ecfdf5;color:#065f46;border:1px solid #10b981;border-radius:6px';ok.textContent='Nenhum conflito de vínculo ou cronologia foi encontrado.';container.appendChild(ok);return;}
    issues.forEach(issue=>{const row=document.createElement('div');row.style.cssText=`padding:10px;border-radius:6px;background:${issue.severidade==='erro'?'#fff1f2':'#fefce8'};color:${issue.severidade==='erro'?'#9f1239':'#854d0e'}`;row.textContent=issue.mensagem;container.appendChild(row);});
  }

  window.executarPropagacaoHerancaManual = function () {
    aplicarHerancaNaGradeUI(); persistirEstadoRecorrencia(); renderActiveView(); renderAuditoriaGrade();
    showToast('Heranças de episódios atualizadas na semana.', 'success');
  };

  window.abrirConfigSlot = function (dow, idx) {
    const block = blocksByDay[dow]?.[idx];
    if (!block?.program) {
      showToast('Adicione um programa ao horário antes de configurar a recorrência.');
      return;
    }
    slotConfigContext = { dow: Number(dow), idx: Number(idx) };
    const key = getSlotKey(dow, idx);
    const rule = recurrenceState.slots[key] || { tipoExibicao: 'fixo' };
    document.getElementById('config-slot-title').textContent = `Recorrência · ${formatDayName(dow)} ${block.time}`;
    document.getElementById('config-slot-desc').textContent = `${block.program.title || block.program.nome} · configuração da regra semanal deste horário.`;
    document.querySelectorAll('input[name="slot-tipo-exibicao"]').forEach(r => { r.checked = r.value === rule.tipoExibicao; });
    popularOrigensReprise(dow, idx, rule.origemReprise);
    window.toggleConfigRepriseSection();

    // Carrega classificação oficial
    const classifVal = rule.classificacao || block.classificacao || block.program.classificacao || 'auto';
    document.querySelectorAll('input[name="slot-classificacao"]').forEach(r => {
      r.checked = r.value === classifVal;
    });

    // Carrega estado de faixa composta
    // Popula campo de Faixa Ocupada
    const inputFaixa = document.getElementById('slot-faixa-nome-input');
    if (inputFaixa) {
      inputFaixa.value = rule.faixaNome || block.faixaNome || block.program?.faixaNome || block.program?.faixaOcupada || rule.subprogramaDe || '';
    }

    const isFaixaVal = !!(rule.isFaixa || block.isFaixa || block.program.isFaixa);
    const chkFaixa = document.getElementById('slot-is-faixa');
    if (chkFaixa) chkFaixa.checked = isFaixaVal;
    const subs = rule.subprogramas || block.subprogramas || block.program.subprogramas || [];
    const statusFaixa = document.getElementById('config-faixa-status-texto');
    if (statusFaixa) statusFaixa.textContent = `${subs.length} atrações cadastradas nesta faixa.`;
    window.toggleConfigFaixaSection();

    const epAtual = block.episodio || rule.episodio || null;
    const epFields = { 'slot-ep-titulo': epAtual?.titulo || '', 'slot-ep-codigo': epAtual?.codigo || '',
      'slot-ep-temporada': epAtual?.temporada ?? '', 'slot-ep-numero': epAtual?.episodioNumero ?? '',
      'slot-ep-duracao': epAtual?.duracaoTotal || '' };
    Object.entries(epFields).forEach(([id,value])=>{const el=document.getElementById(id);if(el)el.value=value;});
    const blocksContainer=document.getElementById('container-blocos-episodio');
    if(blocksContainer){blocksContainer.innerHTML='';(epAtual?.blocos||[]).forEach(b=>window.adicionarBlocoEpisodioSlot(b));}
    const lock=document.getElementById('slot-bloquear-heranca');if(lock)lock.checked=!!rule.bloquearHeranca;
    window.atualizarPreviewRepriseOrigem();

    document.getElementById('modal-config-slot').style.display = 'flex';
  };

  window.toggleConfigFaixaSection = function () {
    const isFaixa = document.getElementById('slot-is-faixa')?.checked || false;
    const section = document.getElementById('section-config-faixa');
    if (section) section.style.display = isFaixa ? 'block' : 'none';
  };

  function popularOrigensReprise(targetDow, targetIdx, selected) {
    const select = document.getElementById('select-origem-reprise');
    if (!select) return;
    const options = [];
    [1,2,3,4,5,6,0].forEach(dow => {
      (blocksByDay[dow] || []).forEach((block, idx) => {
        if (!block.program || !block.program.title) return;
        if (dow === targetDow && idx === targetIdx) return;
        // A origem pode ser qualquer horário inédito do mesmo programa; controles permitem escolher a origem explicitamente.
        const rule = recurrenceState.slots[getSlotKey(dow, idx)] || { tipoExibicao: 'fixo' };
        if (rule.tipoExibicao !== 'inedito') return;
        const sameProgram = getProgramKey(block.program) === getProgramKey(blocksByDay[targetDow]?.[targetIdx]?.program);
        if (!sameProgram) return;
        const value = `${dow}|${block.time}`;
        const label = `${formatDayName(dow)} · ${block.time} · ${block.program.title}`;
        options.push(`<option value="${escapeHtml(value)}" ${selected && Number(selected.diaSemana) === dow && selected.horario === block.time ? 'selected' : ''}>${escapeHtml(label)}</option>`);
      });
    });
    select.innerHTML = options.length ? options.join('') : '<option value="">Nenhum horário inédito do mesmo programa encontrado</option>';
  }

  window.toggleConfigRepriseSection = function () {
    const type = document.querySelector('input[name="slot-tipo-exibicao"]:checked')?.value;
    const section = document.getElementById('section-origem-reprise');
    if (section) section.style.display = type === 'reprise' ? 'block' : 'none';
  };

  window.closeConfigSlotModal = function () {
    const modal = document.getElementById('modal-config-slot');
    if (modal) modal.style.display = 'none';
    slotConfigContext = null;
  };

  window.salvarConfigSlot = function () {
    if (!slotConfigContext) return;
    const { dow, idx } = slotConfigContext;
    const block=blocksByDay[dow]?.[idx];
    const tipoExibicao=document.querySelector('input[name="slot-tipo-exibicao"]:checked')?.value || 'inedito';
    let origemReprise=null, mestreSlotId=null;
    if(tipoExibicao==='reprise'){
      const value=document.getElementById('select-origem-reprise')?.value || '';
      if(!value.includes('|')){alert('Não há horário inédito disponível do mesmo programa para vincular. Configure primeiro um horário inédito desse programa.');return;}
      const [dia,horario]=value.split('|'); origemReprise={diaSemana:Number(dia),horario};
      const mestreIdx=(blocksByDay[Number(dia)]||[]).findIndex(b=>b.time===horario);
      if(mestreIdx>=0)mestreSlotId=`slot-${Number(dia)}-${mestreIdx}`;
    }
    const faixaInput=(document.getElementById('slot-faixa-nome-input')?.value||'').trim();
    const bloquearHeranca=tipoExibicao==='reprise' && !!document.getElementById('slot-bloquear-heranca')?.checked;
    const episodio=lerEpisodioDoFormulario();
    const key=getSlotKey(dow,idx);
    const rule={...(recurrenceState.slots[key]||{}),tipoExibicao,origemReprise,mestreSlotId,bloquearHeranca,
      programaId:getProgramKey(block?.program),faixaNome:faixaInput||undefined,subprogramaDe:faixaInput||undefined,
      episodio:(tipoExibicao==='reprise'&&!bloquearHeranca)?null:episodio};
    recurrenceState.slots[key]=rule;
    if(block){
      block.tipoExibicao=tipoExibicao;block.origemReprise=origemReprise;block.mestreSlotId=mestreSlotId;
      block.bloquearHeranca=bloquearHeranca;block.episodio=rule.episodio;block.faixaNome=faixaInput||undefined;
      if(block.program){block.program.faixaNome=faixaInput||'';block.program.faixaOcupada=faixaInput||'';}
    }
    aplicarHerancaNaGradeUI();
    persistirEstadoRecorrencia(); window.closeConfigSlotModal(); renderActiveView();
    showToast(tipoExibicao==='reprise'?(bloquearHeranca?'Reprise salva como episódio exclusivo.':'Reprise vinculada ao horário inédito.'):(episodio?'Episódio salvo e heranças atualizadas.':'Configuração do horário salva.'),'success');
  };

  window.abrirModalFilasEpisodios = function () {
    const select = document.getElementById('select-programa-fila');
    if (!select) return;
    const queuePrograms = programas.filter(p => p && (p.title || p.nome));
    select.innerHTML = queuePrograms.map((p, i) => `<option value="${i}">${escapeHtml(p.title || p.nome)}</option>`).join('');
    select._programList = queuePrograms;
    if (!queuePrograms.length) {
      showToast('Não há programas no acervo para configurar filas.');
      return;
    }
    window.carregarFilaProgramaSelecionado();
    document.getElementById('modal-filas-episodios').style.display = 'flex';
  };

  window.closeModalFilasEpisodios = function () {
    const modal = document.getElementById('modal-filas-episodios');
    if (modal) modal.style.display = 'none';
  };

  function programaFilaSelecionado() {
    const select = document.getElementById('select-programa-fila');
    return select?._programList?.[Number(select.value)] || null;
  }

  let _episodiosAcervoCache = [];

  window.carregarFilaProgramaSelecionado = function () {
    const program = programaFilaSelecionado();
    if (!program) return;
    const key = getProgramKey(program);
    const items = recurrenceState.episodeQueues[key] || [];

    const containerFila = document.getElementById("container-episodios-fila");
    const contagemFilaEl = document.getElementById("contagem-eps-fila");
    if (contagemFilaEl) contagemFilaEl.textContent = String(items.length);

    if (containerFila) {
      if (!items.length) {
        containerFila.innerHTML = '<div style="padding:12px;text-align:center;color:var(--text-muted);font-size:11.5px">Fila sequencial vazia. Adicione episódios do acervo acima ou cadastre uma exceção.</div>';
      } else {
        containerFila.innerHTML = items.map((ep, idx) => `
          <div style="display:grid;grid-template-columns:28px 1fr auto;gap:8px;align-items:center;padding:5px 8px;border-bottom:1px solid var(--border);border-radius:4px;background:var(--bg-card);margin-bottom:3px">
            <strong style="color:var(--text-muted);font-size:11px">${idx + 1}.</strong>
            <div>
              <div style="font-size:11.5px;font-weight:600;color:var(--text)">${escapeHtml(ep.titulo)}</div>
              <div style="font-size:10px;color:var(--text-muted)">
                <span style="font-family:var(--mono);font-weight:600;color:var(--primary)">${escapeHtml(ep.codigo || "S/ CÓD")}</span> · <span>${escapeHtml(ep.duracao || "00:26:00")}</span>
                ${ep.temporada != null ? ` · T${String(ep.temporada).padStart(2,"0")}` : ""}${ep.episodioNumero != null ? ` EP${String(ep.episodioNumero).padStart(2,"0")}` : ""}
              </div>
            </div>
            <div style="display:flex;gap:3px">
              <button type="button" class="btn-outline" style="padding:2px 6px;font-size:10.5px" onclick="moverEpisodioFila(${idx},-1)" ${idx===0?"disabled":""}>↑</button>
              <button type="button" class="btn-outline" style="padding:2px 6px;font-size:10.5px" onclick="moverEpisodioFila(${idx},1)" ${idx===items.length-1?"disabled":""}>↓</button>
              <button type="button" class="btn-outline" style="padding:2px 6px;font-size:10.5px;color:#b91c1c" onclick="removerEpisodioFila(${idx})">×</button>
            </div>
          </div>
        `).join("");
      }
    }

    // Extrai e filtra episódios disponíveis no acervo da emissora
    const core = (typeof window !== "undefined" && window.GradeRecorrenciaCore) ? window.GradeRecorrenciaCore : ((typeof GradeRecorrenciaCore !== "undefined") ? GradeRecorrenciaCore : null);
    _episodiosAcervoCache = (core && typeof core.extrairEpisodiosDoAcervo === "function")
      ? core.extrairEpisodiosDoAcervo(program, programas)
      : [];

    renderEpisodiosAcervoDisponiveis();
  };

  function renderEpisodiosAcervoDisponiveis(filtroTexto = "") {
    const program = programaFilaSelecionado();
    const key = getProgramKey(program);
    const filaAtual = recurrenceState.episodeQueues[key] || [];
    const codigosNaFila = new Set(filaAtual.map(ep => String(ep.codigo || ep.id || ep.titulo).trim().toUpperCase()));

    let filtrados = _episodiosAcervoCache.filter(ep => {
      if (!filtroTexto) return true;
      const ft = filtroTexto.toLowerCase();
      return ep.titulo.toLowerCase().includes(ft) || ep.codigo.toLowerCase().includes(ft);
    });

    const contagemAcervoEl = document.getElementById("contagem-eps-acervo");
    const naoAdicionados = _episodiosAcervoCache.filter(ep => !codigosNaFila.has(String(ep.codigo || ep.id || ep.titulo).trim().toUpperCase()));
    if (contagemAcervoEl) contagemAcervoEl.textContent = String(naoAdicionados.length);

    const container = document.getElementById("container-eps-acervo-disponiveis");
    if (!container) return;

    if (!_episodiosAcervoCache.length) {
      container.innerHTML = '<div style="padding:10px;text-align:center;color:var(--text-muted);font-size:11px">Nenhum episódio cadastrado com este prefixo/título no acervo. Use o cadastro manual abaixo se necessário.</div>';
      return;
    }

    if (!filtrados.length) {
      container.innerHTML = '<div style="padding:10px;text-align:center;color:var(--text-muted);font-size:11px">Nenhum episódio corresponde ao filtro de busca.</div>';
      return;
    }

    container.innerHTML = filtrados.map((ep, idx) => {
      const jaNaFila = codigosNaFila.has(String(ep.codigo || ep.id || ep.titulo).trim().toUpperCase());
      return `
        <div style="display:grid;grid-template-columns:1fr auto;gap:6px;align-items:center;padding:5px 8px;border-bottom:1px solid var(--border);background:${jaNaFila ? "var(--bg)" : "var(--bg-card)"};opacity:${jaNaFila ? "0.6" : "1"}">
          <div>
            <div style="font-size:11px;font-weight:600;color:var(--text)">${escapeHtml(ep.titulo)}</div>
            <div style="font-size:10px;color:var(--text-muted)">
              <strong style="color:var(--primary);font-family:var(--mono)">${escapeHtml(ep.codigo || "S/ CÓD")}</strong> · ${escapeHtml(ep.duracao || "00:26:00")}
              ${jaNaFila ? '<span style="color:#059669;font-weight:600;margin-left:6px">✓ na fila</span>' : ""}
            </div>
          </div>
          <button type="button" class="${jaNaFila ? "btn-outline" : "btn-primary"}" style="padding:3px 8px;font-size:10.5px" onclick="adicionarEpisodioAcervoAFila(${idx})" ${jaNaFila ? "disabled" : ""}>
            ${jaNaFila ? "Adicionado" : "+ Adicionar"}
          </button>
        </div>
      `;
    }).join("");
  }

  window.filtrarEpisodiosAcervoUI = function (texto) {
    renderEpisodiosAcervoDisponiveis(texto);
  };

  window.adicionarEpisodioAcervoAFila = function (indexNoCache) {
    const ep = _episodiosAcervoCache[indexNoCache];
    if (!ep) return;
    const program = programaFilaSelecionado();
    if (!program) return;
    const key = getProgramKey(program);
    const fila = recurrenceState.episodeQueues[key] || [];

    recurrenceState.episodeQueues[key] = [...fila, {
      id: ep.id || ep.codigo || `ep-${Date.now()}`,
      codigo: ep.codigo,
      titulo: ep.titulo,
      duracao: ep.duracao,
      temporada: ep.temporada,
      episodioNumero: ep.episodioNumero,
      ordem: fila.length + 1
    }];

    persistirEstadoRecorrencia();
    window.carregarFilaProgramaSelecionado();
    showToast(`Episódio "${ep.titulo}" adicionado à fila!`, "success");
  };

  window.importarTodosEpisodiosDoAcervoParaFila = function () {
    const program = programaFilaSelecionado();
    if (!program) return;
    const key = getProgramKey(program);
    const fila = recurrenceState.episodeQueues[key] || [];
    const codigosNaFila = new Set(fila.map(ep => String(ep.codigo || ep.id || ep.titulo).trim().toUpperCase()));

    const paraAdicionar = _episodiosAcervoCache.filter(ep => !codigosNaFila.has(String(ep.codigo || ep.id || ep.titulo).trim().toUpperCase()));
    if (!paraAdicionar.length) {
      showToast("Todos os episódios do acervo já estão na fila.", "info");
      return;
    }

    recurrenceState.episodeQueues[key] = [
      ...fila,
      ...paraAdicionar.map((ep, i) => ({
        id: ep.id || ep.codigo || `ep-${Date.now()}-${i}`,
        codigo: ep.codigo,
        titulo: ep.titulo,
        duracao: ep.duracao,
        temporada: ep.temporada,
        episodioNumero: ep.episodioNumero,
        ordem: fila.length + i + 1
      }))
    ];

    persistirEstadoRecorrencia();
    window.carregarFilaProgramaSelecionado();
    showToast(`${paraAdicionar.length} episódios importados do acervo para a fila!`, "success");
  };

  window.limparFilaProgramaAtual = function () {
    const program = programaFilaSelecionado();
    if (!program) return;
    if (!confirm(`Deseja limpar a fila de "${program.title || program.nome}"?`)) return;
    const key = getProgramKey(program);
    recurrenceState.episodeQueues[key] = [];
    persistirEstadoRecorrencia();
    window.carregarFilaProgramaSelecionado();
    showToast("Fila limpa com sucesso.", "info");
  };

  window.adicionarEpisodioAFila = function () {
    const program = programaFilaSelecionado();
    if (!program) return;
    const titleEl = document.getElementById('novo-ep-titulo');
    const codeEl = document.getElementById('novo-ep-codigo');
    const durEl = document.getElementById('novo-ep-duracao');
    const titulo = titleEl?.value.trim();
    if (!titulo) { alert('Informe o título do episódio.'); return; }
    const key = getProgramKey(program);
    recurrenceState.episodeQueues[key] = window.GradeRecorrenciaCore.adicionarEpisodioFila(recurrenceState.episodeQueues[key] || [], {
      id: codeEl?.value.trim() || `episode-${Date.now()}`,
      codigo: codeEl?.value.trim(), titulo, duracao: durEl?.value.trim(), ordem: (recurrenceState.episodeQueues[key] || []).length + 1
    });
    if (titleEl) titleEl.value = '';
    if (codeEl) codeEl.value = '';
    persistirEstadoRecorrencia();
    window.carregarFilaProgramaSelecionado();
    showToast('Episódio adicionado à fila.', 'success');
  };

  window.moverEpisodioFila = function (idx, delta) {
    const program = programaFilaSelecionado();
    const key = getProgramKey(program);
    const list = [...(recurrenceState.episodeQueues[key] || [])];
    const next = idx + delta;
    if (next < 0 || next >= list.length) return;
    [list[idx], list[next]] = [list[next], list[idx]];
    recurrenceState.episodeQueues[key] = list.map((ep, i) => ({ ...ep, ordem: i + 1 }));
    persistirEstadoRecorrencia();
    window.carregarFilaProgramaSelecionado();
  };

  window.removerEpisodioFila = function (idx) {
    const program = programaFilaSelecionado();
    const key = getProgramKey(program);
    recurrenceState.episodeQueues[key] = (recurrenceState.episodeQueues[key] || []).filter((_, i) => i !== idx).map((ep, i) => ({ ...ep, ordem: i + 1 }));
    persistirEstadoRecorrencia();
    window.carregarFilaProgramaSelecionado();
  };

  function persistirEstadoRecorrencia() {
    try {
      localStorage.setItem(getRecurrenceStorageKey(), JSON.stringify(recurrenceState));
      isDirty = true;
      atualizarBadgeExcecoes();
    } catch (err) {
      console.error('Falha ao persistir recorrência local:', err);
      showToast('Falha ao salvar localmente as regras de recorrência.', 'error');
    }
  }

  /* ══════════════════════════════════════════════════════════
     SALVAMENTO & PUBLICAÇÃO
     ══════════════════════════════════════════════════════════ */
  window.salvarGrade = async function () {
    setSyncStatus('Salvando grade...');

    const storageKey = getStorageKey();
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');

    const gradeByDay = saved.gradeByDay || {};
    const gradeOrderByDay = saved.gradeOrderByDay || {};
    salvarSemanaAtualEmStorage(saved);
    const gradeBlocksByDay = {};

    for (let dow = 0; dow <= 6; dow++) {
      const blocks = blocksByDay[dow] || [];
      gradeBlocksByDay[dow] = blocks;
      const { grade, order } = window.GradeEditorCore.blocksToGrade(blocks);
      gradeByDay[dow] = grade;
      gradeOrderByDay[dow] = order;
    }

    saved.gradeByDay = gradeByDay;
    saved.gradeOrderByDay = gradeOrderByDay;
    saved.gradeBlocksByDay = gradeBlocksByDay;
    saved[RECURRENCE_STORAGE_KEY] = recurrenceState;
    localStorage.setItem(getRecurrenceStorageKey(), JSON.stringify(recurrenceState));
    const resumoSemana = obterResumoSemanaAtiva();
    saved.gradeSemanalInfo = {
      descricao: resumoSemana ? resumoSemana.rotuloCompleto : `Semana editada em ${new Date().toLocaleDateString('pt-BR')}`,
      numeroSemana: resumoSemana ? resumoSemana.numeroSemana : null,
      periodo: resumoSemana ? resumoSemana.periodoFormatado : null,
      dataInicio: resumoSemana ? resumoSemana.dataInicio : null,
      dataFim: resumoSemana ? resumoSemana.dataFim : null,
      updated_at: new Date().toISOString(),
    };

    // Publicação para os Roteiros Diários via GradeRoteiroSyncCore
    const emissoraId = window.EmissoraContext ? window.EmissoraContext.getEmissoraAtivaId() : null;
    let publicacao = null;
    if (window.GradeRoteiroSyncCore) {
      publicacao = window.GradeRoteiroSyncCore.prepararPublicacaoGradeSemanal({
        emissoraId,
        blocksByDay: gradeBlocksByDay,
        recurrenceState,
        resumoSemana,
        publicadoPor: currentUser ? currentUser.email : "Operador"
      });
      saved.gradePublicadaInfo = publicacao.info;
      saved.gradePublicadaBlocksByDay = gradeBlocksByDay;
    }

    localStorage.setItem(storageKey, JSON.stringify(saved));

    // Sincroniza com Supabase se usuário estiver logado
    let falhaNuvem = null;
    if (supabaseClient && currentUser && emissoraId) {
      try {
        const payload = {
          user_id: currentUser.id,
          emissora_id: emissoraId,
          grade_by_day: gradeByDay,
          grade_order_by_day: gradeOrderByDay,
          grade_recorrencia: recurrenceState,
          grade_publicada: publicacao ? publicacao.info : null,
          updated_at: new Date().toISOString(),
        };
        falhaNuvem = await persistirGradeNaNuvem(supabaseClient, payload);
        if (!falhaNuvem) {
          falhaNuvem = await persistirGradeCompartilhada(saved, emissoraId, gradeBlocksByDay, publicacao ? publicacao.info : null);
        }
      } catch (err) {
        falhaNuvem = err;
      }
      // Guarda versão/pendência da semana (gradesPorSemanaMeta) mesmo em caso de falha.
      localStorage.setItem(storageKey, JSON.stringify(saved));
      if (falhaNuvem) console.warn('Falha ao persistir grade no Supabase:', falhaNuvem);
    }

    if (falhaNuvem) {
      // A grade ficou salva neste navegador, mas NÃO chegou à nuvem.
      // Antes a tela dizia "Salvo e Publicado" mesmo assim.
      isDirty = true;
      setSyncStatus('Salvo só neste navegador (falha na nuvem)');
      showToast(`Grade salva neste navegador, mas não foi enviada à nuvem: ${falhaNuvem.message || falhaNuvem}. Tente salvar de novo.`, 'error');
      return;
    }

    isDirty = false;
    setSyncStatus('Salvo e Publicado');
    const msg = publicacao
      ? `Grade semanal salva e publicada para os Roteiros Diários! (${publicacao.info.rotuloCompleto})`
      : 'Grade semanal salva com sucesso! Disponível no Roteiro.';
    showToast(msg, 'success');
  };

  // Grava a grade em user_data e devolve o erro (ou null em caso de sucesso).
  // supabase-js devolve { error } em vez de lançar exceção. Se o banco ainda
  // não tem a coluna grade_publicada (migration 025 pendente), tenta de novo
  // sem ela para não perder a grade.
  async function persistirGradeNaNuvem(client, payload) {
    let r = await client.from('user_data').upsert(payload, { onConflict: 'user_id,emissora_id' });
    const erro = r && r.error;
    if (erro && /grade_publicada/i.test(String(erro.message || '') + String(erro.details || ''))) {
      const semPublicada = Object.assign({}, payload);
      delete semPublicada.grade_publicada;
      r = await client.from('user_data').upsert(semPublicada, { onConflict: 'user_id,emissora_id' });
    }
    if (r && r.error) {
      const e = new Error(r.error.message || r.error.details || r.error.code || 'erro no servidor');
      e.supabase = r.error;
      return e;
    }
    return null;
  }

  window.publicarGradeParaRoteiros = function () {
    return window.salvarGrade();
  };


  // =========================================================================
  // IMPORTAÇÃO DE GRADE COM PRÉ-VISUALIZAÇÃO
  // =========================================================================

  let previaImportacao = null;
  let previaDiaSelecionado = 1;

  window.abrirModalImportarGrade = function () {
    previaImportacao = null;
    const modal = document.getElementById('modal-importar-grade');
    if (!modal) return;
    const stepSelecao = document.getElementById('step-selecao-importacao');
    const stepPrevia = document.getElementById('step-previa-importacao');
    if (stepSelecao) stepSelecao.style.display = 'flex';
    if (stepPrevia) stepPrevia.style.display = 'none';
    modal.style.display = 'flex';
  };

  window.fecharModalImportarGrade = function () {
    const modal = document.getElementById('modal-importar-grade');
    if (modal) modal.style.display = 'none';
    previaImportacao = null;
  };

  window.obterOpcoesImportacao = function () {
    const checkbox = document.getElementById('chk-importar-desmembrar-faixas');
    return { desmembrarFaixas: checkbox ? checkbox.checked : true };
  };

    async function assegurarAcervoCarregado() {
    if (Array.isArray(programas) && programas.length > 5) return programas;
    if (window.PecasRepo && typeof window.PecasRepo.loadAll === 'function') {
      try {
        if (window.EmissoraContext) {
          window.PecasRepo.setEmissoraId(window.EmissoraContext.getEmissoraAtivaId());
        }
        const repoData = await window.PecasRepo.loadAll();
        if (Array.isArray(repoData.programas) && repoData.programas.length > 0) {
          const existingCodes = new Set(programas.map(p => (p.code || p.title || p.nome || '').toUpperCase()));
          repoData.programas.forEach(rp => {
            const k = (rp.code || rp.title || rp.nome || '').toUpperCase();
            if (k && !existingCodes.has(k)) {
              existingCodes.add(k);
              programas.push(rp);
            }
          });
        }
      } catch (err) {
        console.warn('Falha ao recarregar acervo antes da importação:', err);
      }
    }
    return programas;
  }

  window.carregarPreviaTvBrasilSemana45 = function () {
    if (!window.GradeImportador) {
      showToast('Módulo de importação não carregado.', 'error');
      return;
    }
    try {
      const preset = window.GradeImportador.GRADE_TV_BRASIL_SEMANA_45 || window.GradeImportador.GRADE_TV_BRASIL_SEMANA_44;
      previaImportacao = window.GradeImportador.prepararPreviaImportacao(preset, programas, window.obterOpcoesImportacao());
      exibirPreviaImportacao();
    } catch (err) {
      console.error('Erro ao carregar prévia da Semana 45:', err);
      showToast('Erro ao carregar prévia: ' + err.message, 'error');
    }
  };

  window.carregarPreviaTvBrasil = function () {
    try {
      if (!window.GradeImportador || !window.GradeImportador.GRADE_TV_BRASIL_SEMANA_44) {
        throw new Error('Módulo GradeImportador ou dados da TV Brasil não carregados.');
      }
      previaImportacao = window.GradeImportador.prepararPreviaImportacao(
        window.GradeImportador.GRADE_TV_BRASIL_SEMANA_44,
        programas,
        window.obterOpcoesImportacao()
      );
      exibirPreviaImportacao();
    } catch (err) {
      console.error('Falha ao preparar prévia da TV Brasil:', err);
      showToast('Erro ao carregar prévia: ' + err.message, 'error');
    }
  };

  window.processarUploadArquivoCsv = function () {
    const input = document.getElementById('input-arquivo-grade-csv');
    if (!input || !input.files || input.files.length === 0) {
      showToast('Por favor, selecione um arquivo Excel (.xlsx, .xls) ou CSV para importar.', 'error');
      return;
    }
    const file = input.files[0];

    // Se for arquivo Excel (.xlsx, .xls)
    if (/\.xlsx?$|\.xls$/i.test(file.name)) {
      const reader = new FileReader();
      reader.onload = async function (e) {
        try {
          await assegurarAcervoCarregado();
          if (!window.XLSX) {
            throw new Error('Biblioteca XLSX não encontrada no navegador.');
          }
          const data = new Uint8Array(e.target.result);
          const workbook = window.XLSX.read(data, { type: 'array' });

          if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
            throw new Error('A planilha enviada não contém nenhuma aba legível.');
          }

          // Selecionar a aba de programação semanal mais relevante
          let chosenSheetName = workbook.SheetNames[0];
          const candidate = workbook.SheetNames.find(n => !/cache|gpt/i.test(n) && (/semana|grade|\d{2}\s*a\s*\d{2}/i.test(n)));
          if (candidate) {
            chosenSheetName = candidate;
          } else {
            const nonCache = workbook.SheetNames.find(n => !/cache|gpt/i.test(n));
            if (nonCache) chosenSheetName = nonCache;
          }

          const sheet = workbook.Sheets[chosenSheetName];
          const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });

          let parsed = null;
          let erroMatriz = null;

          // 1. Tentar ler como matriz semanal oficial (Segunda a Domingo com horários)
          if (window.GradeImportador && typeof window.GradeImportador.parseGradeMatriz === 'function') {
            try {
              parsed = window.GradeImportador.parseGradeMatriz(rows, {
                versao: chosenSheetName,
                emissoraNome: (window.EmissoraContext && typeof window.EmissoraContext.getEmissoraAtivaNome === 'function')
                  ? window.EmissoraContext.getEmissoraAtivaNome()
                  : 'Grade Semanal'
              });
            } catch (mErr) {
              erroMatriz = mErr;
            }
          }

          // 2. Se não for matriz semanal, tentar ler no formato lista tabular via CSV
          if (!parsed) {
            const csvText = window.XLSX.utils.sheet_to_csv(sheet, { FS: ';' });
            try {
              parsed = window.GradeImportador.parseCsvGrade(csvText, { versao: chosenSheetName });
            } catch (cErr) {
              const msg = erroMatriz ? erroMatriz.message : cErr.message;
              throw new Error(msg);
            }
          }

          previaImportacao = window.GradeImportador.prepararPreviaImportacao(parsed, programas, window.obterOpcoesImportacao());
          exibirPreviaImportacao();
          showToast(`Planilha "${chosenSheetName}" carregada com sucesso! (${previaImportacao.totalSlots} slots identificados)`, 'success');
        } catch (err) {
          console.error('Erro ao processar planilha Excel:', err);
          showToast('Erro ao ler planilha: ' + err.message, 'error');
        }
      };
      reader.onerror = function () {
        showToast('Erro ao abrir o arquivo Excel.', 'error');
      };
      reader.readAsArrayBuffer(file);
      return;
    }

    // Arquivo CSV / TXT
    const reader = new FileReader();
    reader.onload = async function (e) {
      try {
        await assegurarAcervoCarregado();
        const text = e.target.result;
        if (!window.GradeImportador) {
          throw new Error('Módulo GradeImportador não disponível.');
        }
        const parsed = window.GradeImportador.parseCsvGrade(text);
        previaImportacao = window.GradeImportador.prepararPreviaImportacao(parsed, programas, window.obterOpcoesImportacao());
        exibirPreviaImportacao();
        showToast(`Arquivo CSV carregado com sucesso! (${previaImportacao.totalSlots} slots identificados)`, 'success');
      } catch (err) {
        console.error('Erro ao processar CSV:', err);
        showToast('Erro ao ler CSV: ' + err.message, 'error');
      }
    };
    reader.onerror = function () {
      showToast('Erro ao abrir o arquivo local.', 'error');
    };
    reader.readAsText(file, 'UTF-8');
  };

  /**
   * Gera e faz o download imediato de uma planilha Excel (.xlsx) modelo no formato oficial matriz semanal
   */
  window.baixarModeloGradeXlsx = function () {
    if (!window.XLSX) {
      showToast('Biblioteca XLSX não carregada no navegador.', 'error');
      return;
    }

    const headers = ['HORA', 'SEGUNDA', 'TERÇA', 'QUARTA', 'QUINTA', 'SEXTA', 'SÁBADO', 'DOMINGO'];
    const rows = [
      ['GRADE DE PROGRAMAÇÃO SEMANAL — MODELO OFICIAL (ROTEIROHUB / EBC)'],
      ['Preencha as atrações nos dias da semana. O sistema reconhece títulos, temporadas/episódios (ex: T 01 EP 01) e menções de (Reprise).'],
      headers,
      ['06:00', 'TELEJORNAL MANHÃ\nT 01 EP 01', 'TELEJORNAL MANHÃ\nT 01 EP 02', 'TELEJORNAL MANHÃ\nT 01 EP 03', 'TELEJORNAL MANHÃ\nT 01 EP 04', 'TELEJORNAL MANHÃ\nT 01 EP 05', 'CULTURA AGRO\nT 02 EP 05', 'RETRATOS DE FÉ\nT 01 EP 08'],
      ['06:30', 'DESENHO EDUCATIVO\nT 02 EP 01', 'DESENHO EDUCATIVO\nT 02 EP 02', 'DESENHO EDUCATIVO\nT 02 EP 03', 'DESENHO EDUCATIVO\nT 02 EP 04', 'DESENHO EDUCATIVO\nT 02 EP 05', 'NATUREZA BRASIL\nT 01 EP 12', 'SANTA MISSA\nAO VIVO'],
      ['07:00', 'FAIXA INFANTIL\n(TV Brasil Animada)', 'FAIXA INFANTIL\n(TV Brasil Animada)', 'FAIXA INFANTIL\n(TV Brasil Animada)', 'FAIXA INFANTIL\n(TV Brasil Animada)', 'FAIXA INFANTIL\n(TV Brasil Animada)', 'SÁBADO ANIMADO\nT 01 EP 01', 'CONCERTOS BRASIL\nT 03 EP 02'],
      ['07:30', 'LUPITA NO PLANETA\nT 02 EP 11', 'LUPITA NO PLANETA\nT 02 EP 12', 'LUPITA NO PLANETA\nT 02 EP 13', 'LUPITA NO PLANETA\nT 02 EP 14', 'LUPITA NO PLANETA\nT 02 EP 15', 'MUNDO BITA\nT 01 EP 04', 'PROGRAMA ESPECIAL\nT 01 EP 09'],
      ['08:00', 'HISTÓRIAS DE VALOR\nT 01 EP 03', 'HISTÓRIAS DE VALOR\nT 01 EP 04', 'HISTÓRIAS DE VALOR\nT 01 EP 05', 'HISTÓRIAS DE VALOR\nT 01 EP 06', 'HISTÓRIAS DE VALOR\nT 01 EP 07', 'ESPORTE TOTAL\nAO VIVO', 'DOMINGO ESPORTE\nAO VIVO'],
      ['12:00', 'REPÓRTER BRASIL TARDE\nAO VIVO', 'REPÓRTER BRASIL TARDE\nAO VIVO', 'REPÓRTER BRASIL TARDE\nAO VIVO', 'REPÓRTER BRASIL TARDE\nAO VIVO', 'REPÓRTER BRASIL TARDE\nAO VIVO', 'NOTÍCIAS DA SEMANA\nT 01 EP 22', 'RODA DE SAMBA\nT 04 EP 10'],
      ['13:00', 'DOCUMENTÁRIO BRASIL\nT 01 EP 04\n(Reprise)', 'DOCUMENTÁRIO BRASIL\nT 01 EP 05', 'DOCUMENTÁRIO BRASIL\nT 01 EP 06', 'DOCUMENTÁRIO BRASIL\nT 01 EP 07', 'DOCUMENTÁRIO BRASIL\nT 01 EP 08\n(Reprise)', 'CINEMA BRASIL\nT 02 EP 01', 'FUTEBOL AO VIVO\nRODADA DO CAMPEONATO'],
      ['19:00', 'REPÓRTER BRASIL NOITE\nAO VIVO', 'REPÓRTER BRASIL NOITE\nAO VIVO', 'REPÓRTER BRASIL NOITE\nAO VIVO', 'REPÓRTER BRASIL NOITE\nAO VIVO', 'REPÓRTER BRASIL NOITE\nAO VIVO', 'GRANDES TEMAS\nT 01 EP 15', 'DEBATE ESPECIAL\nT 02 EP 06'],
      ['20:00', 'SEM CENSURA\nT 02 EP 45', 'SEM CENSURA\nT 02 EP 46', 'SEM CENSURA\nT 02 EP 47', 'SEM CENSURA\nT 02 EP 48', 'SEM CENSURA\nT 02 EP 49', 'FESTIVAL DE MÚSICA\nT 01 EP 03', 'CINEMA ESPECIAL\nO FILME DA SEMANA'],
      ['22:00', 'CAMINHOS DA REPORTAGEM\nT 05 EP 12', 'TRILHA DE LETRAS\nT 03 EP 08', 'EXPEDICOES\nT 04 EP 02', 'PARATODOS\nT 02 EP 14', 'SAMBA NA GAMBOA\nT 06 EP 18', 'SHOW DA NOITE\nT 01 EP 05', 'DOC INTERNACIONAL\nT 01 EP 09'],
      ['00:00', 'SEM CENSURA\nT 02 EP 45\n(Reprise)', 'SEM CENSURA\nT 02 EP 46\n(Reprise)', 'SEM CENSURA\nT 02 EP 47\n(Reprise)', 'SEM CENSURA\nT 02 EP 48\n(Reprise)', 'SEM CENSURA\nT 02 EP 49\n(Reprise)', 'MADRUGADA CULTURAL\nT 01 EP 02', 'MADRUGADA MUSICAL\nT 01 EP 04'],
      ['02:00', 'TELEJORNAL NOTURNO\n(Reprise)', 'TELEJORNAL NOTURNO\n(Reprise)', 'TELEJORNAL NOTURNO\n(Reprise)', 'TELEJORNAL NOTURNO\n(Reprise)', 'TELEJORNAL NOTURNO\n(Reprise)', 'DOCUMENTÁRIOS DA TERRA\n(Reprise)', 'CONCERTOS DA NOITE\n(Reprise)'],
      ['05:30', 'AGRO MANHÃ\nT 03 EP 12', 'AGRO MANHÃ\nT 03 EP 13', 'AGRO MANHÃ\nT 03 EP 14', 'AGRO MANHÃ\nT 03 EP 15', 'AGRO MANHÃ\nT 03 EP 16', 'AGRO MANHÃ\nT 03 EP 17', 'AGRO MANHÃ\nT 03 EP 18']
    ];

    const ws = window.XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 10 }, { wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 28 }, { wch: 28 }];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'GRADE SEMANAL');
    window.XLSX.writeFile(wb, 'modelo_grade_semanal_roteirohub.xlsx');
    showToast('Download do modelo Excel (.xlsx) iniciado!', 'success');
  };

  /**
   * Faz o download do modelo CSV de lista tabular
   */
  window.baixarModeloGradeCsv = function () {
    const csvContent = `# MODELO DE IMPORTAÇÃO DE GRADE — ROTEIROHUB / EBC
# Colunas: dia (segunda..domingo ou 0..6); horario (HH:MM); duracao (HH:MM); programa; codigo; categoria; tipo (inedito/reprise/fixo)
dia;horario;duracao;programa;codigo;categoria;tipo
segunda;06:00;00:30;Telejornal Manhã;TJM01;Jornalismo;inedito
segunda;06:30;00:30;Desenho Educativo;DES01;Infantil;inedito
segunda;07:00;01:00;Faixa TV Brasil Animada;ANI01;Infantil;inedito
segunda;12:00;01:00;Repórter Brasil Tarde;RBT01;Jornalismo;inedito
segunda;13:00;01:00;Documentário Brasil;DOC01;Cultura;reprise
segunda;19:00;01:00;Repórter Brasil Noite;RBN01;Jornalismo;inedito
segunda;20:00;02:00;Sem Censura;SC01;Entrevistas;inedito
segunda;00:00;02:00;Sem Censura (Reprise);SC01;Entrevistas;reprise
terça;06:00;00:30;Telejornal Manhã;TJM01;Jornalismo;inedito
terça;06:30;00:30;Desenho Educativo;DES02;Infantil;inedito
quarta;06:00;00:30;Telejornal Manhã;TJM01;Jornalismo;inedito
quinta;06:00;00:30;Telejornal Manhã;TJM01;Jornalismo;inedito
sexta;06:00;00:30;Telejornal Manhã;TJM01;Jornalismo;inedito
sábado;06:00;00:30;Cultura Agro;AGR01;Geral;inedito
domingo;06:00;00:30;Retratos de Fé;RET01;Religioso;inedito
`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'modelo_grade_roteirohub.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Download do modelo CSV iniciado!', 'success');
  };

  function exibirPreviaImportacao() {
    if (!previaImportacao) return;

    const stepSelecao = document.getElementById('step-selecao-importacao');
    const stepPrevia = document.getElementById('step-previa-importacao');
    if (stepSelecao) stepSelecao.style.display = 'none';
    if (stepPrevia) stepPrevia.style.display = 'flex';

    let emissoraNome = 'Emissora Ativa';
    if (window.EmissoraContext) {
      if (typeof window.EmissoraContext.getEmissoraAtivaNome === 'function') {
        emissoraNome = window.EmissoraContext.getEmissoraAtivaNome();
      } else if (typeof window.EmissoraContext.getEmissoraAtiva === 'function') {
        const ativa = window.EmissoraContext.getEmissoraAtiva();
        if (ativa && (ativa.nome || ativa.codigo)) {
          emissoraNome = ativa.nome || ativa.codigo;
        }
      }
    }
    if (emissoraNome === 'Emissora Ativa') {
      const seletor = document.getElementById('seletor-emissora-grade');
      if (seletor && seletor.selectedOptions && seletor.selectedOptions[0]) {
        const txt = seletor.selectedOptions[0].textContent?.trim();
        if (txt) emissoraNome = txt;
      }
    }
    const elEmissora = document.getElementById('previa-emissora-destino');
    if (elEmissora) elEmissora.textContent = emissoraNome;

    const elTotalSlots = document.getElementById('previa-total-slots');
    if (elTotalSlots) elTotalSlots.textContent = `${previaImportacao.totalSlots} blocos`;

    const elNovos = document.getElementById('previa-novos-programas');
    if (elNovos) elNovos.textContent = `+${previaImportacao.totalNovosProgramas} programas`;

    const avisosEl = document.getElementById('previa-avisos-importacao');
    if (avisosEl) {
      const avisos = previaImportacao.avisos || [];
      avisosEl.style.display = avisos.length ? 'block' : 'none';
      avisosEl.innerHTML = avisos.length ? `<strong>⚠️ Conferência necessária:</strong><br>${avisos.map(escapeHtml).join('<br>')}` : '';
    }

    previaDiaSelecionado = 1;
    atualizarResumoOperacionalUI(previaDiaSelecionado);
    renderTabelaPreviaDia(previaDiaSelecionado);
  }

  window.selecionarDiaPrevia = function (dow) {
    previaDiaSelecionado = dow;
    const tabs = document.querySelectorAll('#previa-tabs-dias .day-tab');
    tabs.forEach(t => t.classList.remove('active'));
    const tabClicked = Array.from(tabs).find(t => t.getAttribute('onclick')?.includes(`(${dow})`));
    if (tabClicked) tabClicked.classList.add('active');

    atualizarResumoOperacionalUI(dow);
    renderTabelaPreviaDia(dow);
  };

  function atualizarResumoOperacionalUI(dow) {
    if (!previaImportacao) return;

    const resumoSemana = previaImportacao.resumoOperacional || {};
    const diaResumo = (previaImportacao.diasResumo && previaImportacao.diasResumo[dow]) || {};

    // 1. Duração Total
    const elDurDia = document.getElementById('previa-duracao-total-dia');
    const elDurSemana = document.getElementById('previa-duracao-total-semana');
    const elDurBadge = document.getElementById('previa-duracao-badge');

    const durDiaSec = diaResumo.duracaoTotalSec || 0;
    const durDiaFmt = diaResumo.duracaoFormatada || (window.GradeImportador?.formatDurationHuman ? window.GradeImportador.formatDurationHuman(durDiaSec) : `${Math.floor(durDiaSec / 3600)}h`);
    if (elDurDia) elDurDia.textContent = `${durDiaFmt} (${diaResumo.nome || 'Dia'})`;
    if (elDurSemana) elDurSemana.textContent = `Semana: ${resumoSemana.duracaoTotalSemanaFormatada || '168h 00m'}`;

    if (elDurBadge) {
      if (durDiaSec === 86400) {
        elDurBadge.textContent = '24h OK';
        elDurBadge.style.background = '#dcfce7';
        elDurBadge.style.color = '#15803d';
      } else if (durDiaSec < 86400) {
        const faltam = 86400 - durDiaSec;
        elDurBadge.textContent = `-${Math.floor(faltam / 3600)}h ${Math.floor((faltam % 3600) / 60)}m`;
        elDurBadge.style.background = '#fef3c7';
        elDurBadge.style.color = '#b45309';
      } else {
        const sobra = durDiaSec - 86400;
        elDurBadge.textContent = `+${Math.floor(sobra / 3600)}h ${Math.floor((sobra % 3600) / 60)}m`;
        elDurBadge.style.background = '#fee2e2';
        elDurBadge.style.color = '#b91c1c';
      }
    }

    // 2. Horários Livres
    const elLivresTotal = document.getElementById('previa-horarios-livres-total');
    const elLivresDesc = document.getElementById('previa-horarios-livres-desc');
    const elLivresBadge = document.getElementById('previa-livres-badge');

    const secLivresDia = diaResumo.segundosLivres || 0;
    const slotsLivresCount = diaResumo.slotsLivres?.length || 0;
    const lacunasCount = diaResumo.lacunas?.length || 0;

    if (elLivresTotal) {
      elLivresTotal.textContent = diaResumo.segundosLivresFormatados || '0h 00m';
      elLivresTotal.style.color = secLivresDia > 0 ? '#b45309' : '#16a34a';
    }
    if (elLivresDesc) {
      if (secLivresDia === 0) {
        elLivresDesc.textContent = 'Nenhum horário vago no dia';
      } else {
        elLivresDesc.textContent = `${slotsLivresCount} slots livres · ${lacunasCount} lacunas`;
      }
    }
    if (elLivresBadge) {
      if (secLivresDia === 0) {
        elLivresBadge.textContent = '00:00';
        elLivresBadge.style.background = '#f1f5f9';
        elLivresBadge.style.color = '#64748b';
      } else {
        elLivresBadge.textContent = 'Vago';
        elLivresBadge.style.background = '#fef3c7';
        elLivresBadge.style.color = '#b45309';
      }
    }

    // 3. Horários Excedentes
    const elExcTotal = document.getElementById('previa-horarios-excedentes-total');
    const elExcDesc = document.getElementById('previa-horarios-excedentes-desc');
    const elExcBadge = document.getElementById('previa-excedentes-badge');

    const secExcDia = diaResumo.segundosExcedentes || 0;
    const sobreposicoesCount = diaResumo.sobreposicoes?.length || 0;

    if (elExcTotal) {
      elExcTotal.textContent = diaResumo.segundosExcedentesFormatados || '0h 00m';
      elExcTotal.style.color = secExcDia > 0 ? '#b91c1c' : '#16a34a';
    }
    if (elExcDesc) {
      if (secExcDia === 0) {
        elExcDesc.textContent = '0 sobreposições no dia';
      } else {
        elExcDesc.textContent = `${sobreposicoesCount} sobreposições`;
      }
    }
    if (elExcBadge) {
      if (secExcDia === 0) {
        elExcBadge.textContent = '00:00';
        elExcBadge.style.background = '#f1f5f9';
        elExcBadge.style.color = '#64748b';
      } else {
        elExcBadge.textContent = 'Conflito';
        elExcBadge.style.background = '#fee2e2';
        elExcBadge.style.color = '#b91c1c';
      }
    }

    // 4. Atrações Não Distribuídas
    const elAtrTotal = document.getElementById('previa-atracoes-nao-distribuidas-total');
    const elAtrDesc = document.getElementById('previa-atracoes-nao-distribuidas-desc');
    const elAtrBadge = document.getElementById('previa-atracoes-badge');

    const atrPendentesDia = diaResumo.atracoesNaoDistribuidas || [];
    const atrPendentesCount = atrPendentesDia.length;

    if (elAtrTotal) {
      elAtrTotal.textContent = `${atrPendentesCount} pendentes`;
      elAtrTotal.style.color = atrPendentesCount > 0 ? '#0284c7' : '#16a34a';
    }
    if (elAtrDesc) {
      if (atrPendentesCount === 0) {
        elAtrDesc.textContent = 'Todas alocadas em slots';
      } else {
        const faixaNome = atrPendentesDia[0]?.faixaNome || 'faixa composta';
        elAtrDesc.textContent = `Em ${faixaNome}`;
      }
    }
    if (elAtrBadge) {
      elAtrBadge.textContent = String(atrPendentesCount);
      if (atrPendentesCount === 0) {
        elAtrBadge.style.background = '#dcfce7';
        elAtrBadge.style.color = '#15803d';
      } else {
        elAtrBadge.style.background = '#e0f2fe';
        elAtrBadge.style.color = '#0369a1';
      }
    }

    // 5. Painel de Detalhamento Operacional
    const elPainel = document.getElementById('previa-painel-detalhes-operacionais');
    if (elPainel) {
      const items = [];

      // Atrações não distribuídas
      if (atrPendentesCount > 0) {
        items.push(`
          <div style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:4px;padding:6px 8px">
            <div style="font-weight:700;color:#0369a1;margin-bottom:4px">
              🎪 Atrações da Faixa Pendentes de Distribuição Individual (${atrPendentesCount}):
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:4px">
              ${atrPendentesDia.map(a => `
                <span style="background:#fff;border:1px solid #7dd3fc;border-radius:3px;padding:2px 6px;font-size:10.5px;color:#0369a1" title="${escapeHtml(a.motivo || '')}">
                  <strong>${escapeHtml(a.titulo)}</strong> ${a.temporada ? `(${escapeHtml(a.temporada)})` : ''} · ${escapeHtml(a.duracao || '00:15:00')}
                </span>
              `).join('')}
            </div>
          </div>
        `);
      }

      // Horários Livres / Lacunas
      if (slotsLivresCount > 0 || lacunasCount > 0) {
        const livresItems = [
          ...(diaResumo.slotsLivres || []).map(s => `Slot livre das ${s.time.substring(0, 5)} às ${s.endTime.substring(0, 5)} (${s.duration.substring(0, 5)})`),
          ...(diaResumo.lacunas || []).map(l => `Lacuna das ${l.inicio.substring(0, 5)} às ${l.fim.substring(0, 5)} (${l.duracao.substring(0, 5)}) - ${escapeHtml(l.entre)}`),
        ];
        items.push(`
          <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:4px;padding:6px 8px">
            <div style="font-weight:700;color:#b45309;margin-bottom:4px">
              ⏱ Horários Livres / Vagos no Dia (${livresItems.length}):
            </div>
            <ul style="margin:0;padding-left:18px;color:#78350f;font-size:11px">
              ${livresItems.map(it => `<li>${it}</li>`).join('')}
            </ul>
          </div>
        `);
      }

      // Sobreposições / Conflitos
      if (sobreposicoesCount > 0) {
        items.push(`
          <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:4px;padding:6px 8px">
            <div style="font-weight:700;color:#b91c1c;margin-bottom:4px">
              ⚠️ Conflitos / Sobreposições de Horário (${sobreposicoesCount}):
            </div>
            <ul style="margin:0;padding-left:18px;color:#991b1b;font-size:11px">
              ${(diaResumo.sobreposicoes || []).map(o => `<li>Sobreposição das ${o.inicio.substring(0, 5)} às ${o.fim.substring(0, 5)} (${o.duracao.substring(0, 5)}) entre "${escapeHtml(o.programaA)}" e "${escapeHtml(o.programaB)}"</li>`).join('')}
            </ul>
          </div>
        `);
      }

      if (items.length > 0) {
        elPainel.style.display = 'flex';
        elPainel.innerHTML = items.join('');
      } else {
        elPainel.style.display = 'block';
        elPainel.innerHTML = `
          <div style="display:flex;align-items:center;gap:6px;color:#15803d;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:4px;padding:6px 8px;font-weight:600">
            <span>✅</span> Grade Operacional Contínua: 24h completas no dia, sem lacunas nem sobreposições.
          </div>
        `;
      }
    }
  }

  function renderTabelaPreviaDia(dow) {
    if (!previaImportacao || !previaImportacao.slotsPorDia) return;
    const tbody = document.getElementById('previa-tabela-corpo');
    if (!tbody) return;

    const slots = previaImportacao.slotsPorDia[dow] || [];
    if (slots.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:16px;color:#94a3b8">Nenhum bloco cadastrado para este dia.</td></tr>';
      return;
    }

    tbody.innerHTML = slots.map(s => {
      const prog = s.program;
      const isLivre = !prog || !prog.title || prog.title.trim().toUpperCase() === 'LIVRE';
      const isSubFaixa = !!s.isSubprogramaFaixa;
      const isFaixa = !!s.isFaixa;

      let title = prog ? escapeHtml(prog.title) : '<span style="color:#b45309;font-weight:600">● Horário Livre / Vazio</span>';
      if (isLivre) {
        title = '<span style="color:#b45309;font-weight:600">● Horário Livre / Vazio</span>';
      }
      const code = prog && prog.code ? `<div style="font-size:10px;color:#64748b;font-family:var(--mono)">Código: ${escapeHtml(prog.code)}</div>` : '';
      const catalogDuration = prog?.tempo ? `<div style="font-size:10px;color:#475569">${prog.duracaoFonte === 'acervo' ? 'Duração no acervo' : 'Duração informada na planilha'}: ${escapeHtml(prog.tempo)}</div>` : '';
      const catalogStatus = prog?.catalogoEncontrado ? '<span style="font-size:9px;color:#047857;background:#d1fae5;padding:1px 5px;border-radius:8px">Vinculado ao acervo</span>' : '';
      const ep = s.episodio;
      const episodeInfo = ep ? `<div style="font-size:10px;color:#0369a1">📺 ${ep.temporada != null ? `T${String(ep.temporada).padStart(2, '0')} ` : ''}${ep.episodioNumero != null ? `EP${String(ep.episodioNumero).padStart(2, '0')} · ` : ''}${escapeHtml(ep.titulo || 'Episódio')}</div>` : '';
      const mamInfo = s.origemMam ? `<div style="font-size:9px;color:#64748b">${escapeHtml(s.origemMam)}</div>` : '';

      let tipoBadge = '<span style="font-size:10.5px;color:#64748b">● Fixo</span>';
      const slotKey = `${dow}:${s.time}`;
      const rec = previaImportacao.recorrenciaSugerida?.slots?.[slotKey];
      if (isSubFaixa) {
        tipoBadge = `<span style="font-size:10.5px;color:#0284c7;background:#e0f2fe;padding:2px 6px;border-radius:4px;font-weight:600" title="Faixa: ${escapeHtml(s.faixaNome || '')}">🎪 Atração Faixa</span>`;
      } else if (isFaixa) {
        tipoBadge = `<span style="font-size:10.5px;color:#b45309;background:#fef3c7;padding:2px 6px;border-radius:4px;font-weight:600">🎪 Faixa (${s.subprogramas?.length || 0} atrações)</span>`;
      } else if (rec?.tipoExibicao === 'reprise') {
        tipoBadge = '<span style="font-size:10.5px;color:#7c3aed;background:#ede9fe;padding:2px 6px;border-radius:4px;font-weight:600">↺ Reprise</span>';
      } else if (rec?.tipoExibicao === 'inedito') {
        tipoBadge = '<span style="font-size:10.5px;color:#185fa5;background:#e0f2fe;padding:2px 6px;border-radius:4px;font-weight:600">★ Inédito</span>';
      }

      const rowBg = isLivre ? 'background:#fffbeb;' : (isSubFaixa ? 'background:#f0fdf4;' : '');

      return `
        <tr style="border-bottom:1px solid #f1f5f9;${rowBg}">
          <td style="padding:6px 10px;font-family:var(--mono);font-size:11px;font-weight:600;color:var(--text)">${s.time.substring(0, 5)}</td>
          <td style="padding:6px 10px;color:#64748b;font-size:11px">${s.duration.substring(0, 5)}</td>
          <td style="padding:6px 10px">
            <div style="font-weight:600;color:var(--text)">${title}</div>
            ${catalogStatus}${code}${catalogDuration}${episodeInfo}${mamInfo}
          </td>
          <td style="padding:6px 10px">${tipoBadge}</td>
        </tr>
      `;
    }).join('');
  }

  window.voltarParaSelecaoImportacao = function () {
    const stepSelecao = document.getElementById('step-selecao-importacao');
    const stepPrevia = document.getElementById('step-previa-importacao');
    if (stepSelecao) stepSelecao.style.display = 'flex';
    if (stepPrevia) stepPrevia.style.display = 'none';
  };

  window.confirmarImportacaoGrade = function () {
    try {
      if (!previaImportacao || !previaImportacao.slotsPorDia) {
        showToast('Nenhuma prévia carregada para importar.', 'error');
        return;
      }

      const storageKey = getStorageKey();

      // 1. Cadastra novos programas no Acervo da emissora
      if (Array.isArray(previaImportacao.novosProgramas) && previaImportacao.novosProgramas.length > 0) {
        const existingTitles = new Set(programas.map(p => (p.title || p.nome || '').trim().toUpperCase()));
        previaImportacao.novosProgramas.forEach(np => {
          if (!existingTitles.has(np.title.trim().toUpperCase())) {
            programas.push(np);
            existingTitles.add(np.title.trim().toUpperCase());
          }
        });
        const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
        saved.programas = programas;
        localStorage.setItem(storageKey, JSON.stringify(saved));
      }

      // 2. Preenche os 7 dias na grade ativa
      [0, 1, 2, 3, 4, 5, 6].forEach(d => {
        const importedBlocks = previaImportacao.slotsPorDia[d] || [];
        if (importedBlocks.length > 0) {
          blocksByDay[d] = importedBlocks.map(b => ({
            ...b,
            program: b.program ? { ...b.program } : null,
          }));
        }
      });

      // 3. Atualiza regras de recorrência (inéditos e reprises sugeridas)
      if (previaImportacao.recorrenciaSugerida && previaImportacao.recorrenciaSugerida.slots) {
        recurrenceState = recurrenceState || { slots: {}, episodeQueues: {}, dateExceptions: {} };
        recurrenceState.slots = {
          ...recurrenceState.slots,
          ...previaImportacao.recorrenciaSugerida.slots,
        };
        localStorage.setItem(getRecurrenceStorageKey(), JSON.stringify(recurrenceState));
      }

      // 4. Atualiza interface e marca como não salva
      if (typeof window.fecharModalImportarGrade === 'function') window.fecharModalImportarGrade();
      renderAcervo();
      atualizarBadgesDias();
      renderActiveView();
      isDirty = true;
      setSyncStatus('Modificações não salvas');

      showToast('Grade semanal importada com sucesso! Revise os blocos e clique em "Salvar Grade".', 'success');
    } catch (err) {
      console.error('Erro ao confirmar importação da grade:', err);
      showToast('Erro ao aplicar importação: ' + (err.message || err), 'error');
    }
  };

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Inicializa quando o DOM estiver pronto
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // =========================================================================
  // Gerenciador de Faixas Compostas (UI Modal)
  // =========================================================================
  let faixaContext = null;

  window.abrirGerenciadorFaixaContextoAtual = function () {
    if (!slotConfigContext) return;
    const { dow, idx } = slotConfigContext;
    window.closeConfigSlotModal();
    window.abrirGerenciadorFaixa(dow, idx);
  };

  window.abrirGerenciadorFaixa = function (dow, idx) {
    const block = blocksByDay[dow]?.[idx];
    if (!block?.program) return;
    const key = getSlotKey(dow, idx);
    const rule = recurrenceState.slots[key] || {};
    const subs = rule.subprogramas || block.subprogramas || block.program.subprogramas || [];

    faixaContext = {
      dow: Number(dow),
      idx: Number(idx),
      subprogramas: Array.isArray(subs) ? JSON.parse(JSON.stringify(subs)) : []
    };

    const titleEl = document.getElementById('faixa-modal-title');
    if (titleEl) titleEl.textContent = `🎪 Faixa Composta · ${escapeHtml(block.program.title || 'Faixa')} (${formatDayName(dow)})`;
    const horEl = document.getElementById('faixa-info-horario');
    if (horEl) horEl.textContent = `${block.time} ➔ ${block.endTime}`;
    const durEl = document.getElementById('faixa-info-duracao');
    if (durEl) durEl.textContent = block.duration;
    const totEl = document.getElementById('faixa-info-total');
    if (totEl) totEl.textContent = String(faixaContext.subprogramas.length);

    window.switchFaixaTab('lista');
    window.cancelarEdicaoSubprogramaFaixa();
    window.renderFaixaSubprogramas();

    const modal = document.getElementById('modal-faixa-composta');
    if (modal) modal.style.display = 'flex';
  };

  window.closeFaixaModal = function () {
    const modal = document.getElementById('modal-faixa-composta');
    if (modal) modal.style.display = 'none';
  };

  window.switchFaixaTab = function (tab) {
    const btnLista = document.getElementById('tab-btn-faixa-lista');
    const btnLote = document.getElementById('tab-btn-faixa-lote');
    const panelLista = document.getElementById('panel-faixa-lista');
    const panelLote = document.getElementById('panel-faixa-lote');

    if (tab === 'lote') {
      if (btnLista) btnLista.classList.remove('active');
      if (btnLote) btnLote.classList.add('active');
      if (panelLista) panelLista.style.display = 'none';
      if (panelLote) panelLote.style.display = 'block';
    } else {
      if (btnLista) btnLista.classList.add('active');
      if (btnLote) btnLote.classList.remove('active');
      if (panelLista) panelLista.style.display = 'block';
      if (panelLote) panelLote.style.display = 'none';
    }
  };

  window.renderFaixaSubprogramas = function () {
    const container = document.getElementById('faixa-subprogramas-container');
    if (!container || !faixaContext) return;

    const totEl = document.getElementById('faixa-info-total');
    if (totEl) totEl.textContent = String(faixaContext.subprogramas.length);

    if (faixaContext.subprogramas.length === 0) {
      container.innerHTML = `
        <div style="padding:20px;text-align:center;color:#94a3b8;font-size:12px">
          Nenhuma atração cadastrada nesta faixa.<br>Adicione programas infantis/desenhos acima ou importe a lista em lote.
        </div>
      `;
      return;
    }

    container.innerHTML = faixaContext.subprogramas.map((sub, i) => `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid #f1f5f9;background:${i % 2 === 0 ? '#fff' : '#fcfcfd'};font-size:12px">
        <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:0">
          <span style="font-weight:700;color:#64748b;font-size:11px;min-width:24px">${i + 1}º</span>
          <div style="flex:1;min-width:0">
            <div style="font-weight:600;color:#0f172a" title="${escapeHtml(sub.titulo)}">${escapeHtml(sub.titulo)}</div>
            <div style="font-size:10.5px;color:#64748b">
              ${sub.temporada ? `<span style="background:#e2e8f0;padding:1px 5px;border-radius:3px;font-weight:600">${escapeHtml(sub.temporada)}</span>` : ''}
              ${sub.episodio ? `<span>• Ep: ${escapeHtml(sub.episodio)}</span>` : ''}
              <span>• Duração: ${escapeHtml(sub.duracao || '00:15:00')}</span>
            </div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:4px">
          <button type="button" class="btn-outline" style="padding:2px 6px;font-size:11px" onclick="moverSubprogramaFaixa('${escapeHtml(sub.id)}', -1)" title="Mover para cima" ${i === 0 ? 'disabled style="opacity:0.4"' : ''}>▲</button>
          <button type="button" class="btn-outline" style="padding:2px 6px;font-size:11px" onclick="moverSubprogramaFaixa('${escapeHtml(sub.id)}', 1)" title="Mover para baixo" ${i === faixaContext.subprogramas.length - 1 ? 'disabled style="opacity:0.4"' : ''}>▼</button>
          <button type="button" class="btn-outline" style="padding:2px 8px;font-size:11px;color:#0284c7;border-color:#bae6fd" onclick="editarSubprogramaFaixa('${escapeHtml(sub.id)}')" title="Substituir ou editar quando encerrar temporada">🔄 Substituir</button>
          <button type="button" class="btn-outline" style="padding:2px 6px;font-size:11px;color:var(--danger);border-color:#fecaca" onclick="removerSubprogramaFaixa('${escapeHtml(sub.id)}')" title="Remover da faixa">✕</button>
        </div>
      </div>
    `).join('');
  };

  window.salvarSubprogramaFaixa = function () {
    if (!faixaContext) return;
    const editId = document.getElementById('faixa-subprog-edit-id')?.value || '';
    const titulo = document.getElementById('faixa-subprog-titulo')?.value?.trim() || '';
    const temporada = document.getElementById('faixa-subprog-temporada')?.value?.trim() || '';
    const duracao = document.getElementById('faixa-subprog-duracao')?.value?.trim() || '00:15:00';

    if (!titulo) {
      alert('Informe o título do desenho ou programa.');
      return;
    }

    if (window.GradeRecorrenciaCore) {
      if (editId) {
        faixaContext.subprogramas = window.GradeRecorrenciaCore.substituirSubprograma(
          { isFaixa: true, subprogramas: faixaContext.subprogramas },
          editId,
          { titulo, temporada, duracao }
        ).subprogramas;
        showToast('Atração substituída na faixa!', 'success');
      } else {
        faixaContext.subprogramas = window.GradeRecorrenciaCore.adicionarSubprograma(
          { isFaixa: true, subprogramas: faixaContext.subprogramas },
          { titulo, temporada, duracao }
        ).subprogramas;
        showToast('Atração adicionada à faixa!', 'success');
      }
    }

    window.cancelarEdicaoSubprogramaFaixa();
    window.renderFaixaSubprogramas();
  };

  window.editarSubprogramaFaixa = function (id) {
    if (!faixaContext) return;
    const sub = faixaContext.subprogramas.find(s => s.id === id);
    if (!sub) return;

    document.getElementById('faixa-subprog-edit-id').value = sub.id;
    document.getElementById('faixa-subprog-titulo').value = sub.titulo || '';
    document.getElementById('faixa-subprog-temporada').value = sub.temporada || '';
    document.getElementById('faixa-subprog-duracao').value = sub.duracao || '00:15:00';

    document.getElementById('faixa-form-header').textContent = `🔄 Substituir Atração: "${sub.titulo}"`;
    document.getElementById('btn-faixa-salvar-subprog').textContent = 'Substituir';
    document.getElementById('btn-faixa-cancelar-edit').style.display = 'inline-block';
    document.getElementById('faixa-subprog-titulo').focus();
  };

  window.cancelarEdicaoSubprogramaFaixa = function () {
    const editIdEl = document.getElementById('faixa-subprog-edit-id');
    if (editIdEl) editIdEl.value = '';
    const titEl = document.getElementById('faixa-subprog-titulo');
    if (titEl) titEl.value = '';
    const tempEl = document.getElementById('faixa-subprog-temporada');
    if (tempEl) tempEl.value = '';
    const durEl = document.getElementById('faixa-subprog-duracao');
    if (durEl) durEl.value = '00:15:00';

    const header = document.getElementById('faixa-form-header');
    if (header) header.textContent = '➕ Adicionar Atração à Faixa';
    const btnSalvar = document.getElementById('btn-faixa-salvar-subprog');
    if (btnSalvar) btnSalvar.textContent = 'Salvar';
    const btnCanc = document.getElementById('btn-faixa-cancelar-edit');
    if (btnCanc) btnCanc.style.display = 'none';
  };

  window.removerSubprogramaFaixa = function (id) {
    if (!faixaContext || !window.GradeRecorrenciaCore) return;
    faixaContext.subprogramas = window.GradeRecorrenciaCore.removerSubprograma(
      { isFaixa: true, subprogramas: faixaContext.subprogramas },
      id
    ).subprogramas;
    window.renderFaixaSubprogramas();
  };

  window.moverSubprogramaFaixa = function (id, direcao) {
    if (!faixaContext || !window.GradeRecorrenciaCore) return;
    const idx = faixaContext.subprogramas.findIndex(s => s.id === id);
    if (idx === -1) return;
    const targetIdx = idx + direcao;
    faixaContext.subprogramas = window.GradeRecorrenciaCore.reordenarSubprogramas(
      { isFaixa: true, subprogramas: faixaContext.subprogramas },
      idx,
      targetIdx
    ).subprogramas;
    window.renderFaixaSubprogramas();
  };

  window.aplicarLoteSubprogramasFaixa = function () {
    if (!faixaContext || !window.GradeRecorrenciaCore) return;
    const texto = document.getElementById('faixa-textarea-lote')?.value || '';
    if (!texto.trim()) {
      alert('Cole ou digite a lista de atrações no campo.');
      return;
    }

    const lista = window.GradeRecorrenciaCore.parseSubprogramasTexto(texto);
    if (lista.length === 0) {
      alert('Nenhuma atração válida foi identificada.');
      return;
    }

    faixaContext.subprogramas = lista;
    window.switchFaixaTab('lista');
    window.renderFaixaSubprogramas();
    showToast(`${lista.length} atrações importadas para a faixa com sucesso!`, 'success');
  };

  window.confirmarEFecharFaixaModal = function () {
    if (!faixaContext) return;
    const { dow, idx, subprogramas } = faixaContext;
    const key = getSlotKey(dow, idx);
    const existingRule = recurrenceState.slots[key] || {};

    recurrenceState.slots[key] = {
      ...existingRule,
      isFaixa: true,
      subprogramas: [...subprogramas]
    };

    if (blocksByDay[dow]?.[idx]) {
      blocksByDay[dow][idx].isFaixa = true;
      blocksByDay[dow][idx].subprogramas = [...subprogramas];
      if (blocksByDay[dow][idx].program) {
        blocksByDay[dow][idx].program.isFaixa = true;
        blocksByDay[dow][idx].program.subprogramas = [...subprogramas];
      }
    }

    persistirEstadoRecorrencia();
    window.closeFaixaModal();
    renderActiveView();
    showToast(`Faixa composta atualizada com ${subprogramas.length} atrações!`, 'success');
  };

  window.desmembrarFaixaAtiva = function () {
    if (!faixaContext) return;
    const { dow, idx } = faixaContext;
    window.closeFaixaModal();
    window.desmembrarFaixaEmSlots(dow, idx);
  };

  window.desmembrarFaixaSelecionada = function () {
    const idx = (blocksByDay[currentDow] || []).findIndex(b => b.isFaixa || b.program?.isFaixa || /ANIMADA|FAIXA/i.test(b.program?.title || ''));
    if (idx < 0) return showToast('Nenhuma faixa composta encontrada no dia atual.', 'info');
    window.desmembrarFaixaEmSlots(currentDow, idx);
  };

  window.reagruparFaixaSelecionada = function () {
    const blocks = blocksByDay[currentDow] || [];
    const idx = blocks.findIndex((b, i) => b.faixaNome || b.program?.faixaNome || recurrenceState.slots[getSlotKey(currentDow, i)]?.faixaNome || recurrenceState.slots[getSlotKey(currentDow, i)]?.subprogramaDe);
    if (idx < 0) return showToast('Nenhum slot identificado como parte de uma faixa neste dia.', 'info');
    window.reagruparFaixa(currentDow, idx);
  };

  window.desmembrarFaixaEmSlots = function (dow, blockIndex) {
    try {
      const blocks = blocksByDay[dow];
      const block = blocks?.[blockIndex];
      if (!block?.program) return;
      const rule = recurrenceState.slots[getSlotKey(dow, blockIndex)] || {};
      let subs = rule.subprogramas || block.subprogramas || block.program.subprogramas || [];
      if (!subs.length && /ANIMADA/i.test(block.program.title || '')) subs = window.GradeImportador?.SUBPROGRAMAS_TV_BRASIL_ANIMADA || [];
      if (!subs.length) {
        showToast('Cadastre as atrações no gerenciador da faixa antes de desmembrar.', 'warning');
        window.abrirGerenciadorFaixa(dow, blockIndex);
        return;
      }
      const expectedDuration = subs.reduce((sum, sub) => sum + (typeof sub === 'object' && sub.duracao ? timeToSec(sub.duracao) : 900), 0);
      const blockDuration = block.durationSec || (block.duration ? timeToSec(block.duration) : 0);
      let subsToSplit = subs;
      if (blockDuration && expectedDuration > blockDuration) {
        const confirmar = confirm(`As atrações ocupam ${secToTime(expectedDuration)}, acima da duração da faixa (${secToTime(blockDuration)}).\n\nDeseja desmembrar as atrações que cabem no horário (até ${secToTime(blockDuration)})?`);
        if (!confirmar) return;
        let acc = 0;
        subsToSplit = [];
        for (const sub of subs) {
          const d = (typeof sub === 'object' && sub.duracao ? timeToSec(sub.duracao) : 900);
          if (acc + d <= blockDuration) {
            subsToSplit.push(sub);
            acc += d;
          }
        }
      }
      const faixaNome = (block.program.title || block.faixaNome || 'Faixa Composta').trim();
      const start = timeToSec(block.time || '07:00:00');
      const classification = rule.classificacao || block.classificacao || 'licenciado';
      let curOffset = 0;
      const split = subsToSplit.map((sub, i) => {
        const durSec = (typeof sub === 'object' && sub.duracao ? timeToSec(sub.duracao) : 900);
        const sec = start + curOffset;
        curOffset += durSec;
        const time = secToTime(sec);
        const title = (typeof sub === 'string' ? sub : sub.titulo || sub.title || `Atração ${i + 1}`).trim();
        const code = typeof sub === 'object' ? sub.codigo || sub.code || '' : '';
        const category = (typeof sub === 'object' && sub.categoria) || block.program.categoria || 'Infantil';
        return { id: `slot_${dow}_${time.replace(/:/g, '')}_${i}`, index: blockIndex + i, time, duration: secToTime(durSec), durationSec: durSec, endTime: secToTime(sec + durSec), program: { title, code, categoria: category, faixaNome }, faixaNome, isSubprogramaFaixa: true, classificacao: classification };
      });
      blocks.splice(blockIndex, 1, ...split);
      blocks.forEach((b, i) => { b.index = i; if (b.durationSec) b.endTime = secToTime(timeToSec(b.time) + b.durationSec); });
      const storageKey = getStorageKey();
      const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
      saved.programas = programas;
      localStorage.setItem(storageKey, JSON.stringify(saved));
      split.forEach(b => {
        const data = { tipoExibicao: 'inedito', classificacao: classification, isFaixa: false, isSubprogramaFaixa: true, faixaNome, subprogramaDe: faixaNome };
        recurrenceState.slots[`${dow}:${b.time}`] = data;
        recurrenceState.slots[`${dow}|${b.time}`] = data;
      });
      delete recurrenceState.slots[`${dow}:${block.time}`];
      delete recurrenceState.slots[`${dow}|${block.time}`];
      persistirEstadoRecorrencia();
      atualizarBadgesDias();
      renderActiveView();
      showToast(`Faixa desmembrada em ${split.length} slots de 15 minutos.`, 'success');
    } catch (err) { console.error(err); showToast('Erro ao desmembrar: ' + err.message, 'error'); }
  };

  window.reagruparFaixa = function (dow, blockIndex) {
    try {
      const blocks = blocksByDay[dow];
      if (!blocks?.[blockIndex]) return;
      const block = blocks[blockIndex];
      const rule = recurrenceState.slots[getSlotKey(dow, blockIndex)] || {};
      const name = (block.faixaNome || block.program?.faixaNome || rule.faixaNome || rule.subprogramaDe || '').trim();
      if (!name) return showToast('Slot sem identificador de faixa.', 'warning');
      const faixaOf = (b, i) => { const r = recurrenceState.slots[getSlotKey(dow, i)] || {}; return (b.faixaNome || b.program?.faixaNome || r.faixaNome || r.subprogramaDe || '').trim(); };
      let first = blockIndex, last = blockIndex;
      while (first > 0 && faixaOf(blocks[first - 1], first - 1).toUpperCase() === name.toUpperCase()) first--;
      while (last < blocks.length - 1 && faixaOf(blocks[last + 1], last + 1).toUpperCase() === name.toUpperCase()) last++;
      const seq = blocks.slice(first, last + 1);
      if (seq.length < 2) return showToast('São necessários ao menos dois slots consecutivos para reagrupar.', 'info');
      const duration = seq.reduce((sum, b) => sum + (b.durationSec || 900), 0);
      const subs = seq.map((b, i) => ({ id: `sub-${i+1}`, ordem: i+1, titulo: b.program?.title || `Atração ${i+1}`, codigo: b.program?.code || '', categoria: b.program?.categoria || 'Infantil', duracao: b.duration || '00:15:00' }));
      const merged = { id: `slot_${dow}_${seq[0].time.replace(/:/g, '')}_faixa`, index: first, time: seq[0].time, duration: secToTime(duration), durationSec: duration, endTime: secToTime(timeToSec(seq[0].time) + duration), program: { title: name, code: '', categoria: 'Infantil', isFaixa: true, subprogramas: subs }, isFaixa: true, subprogramas: subs, classificacao: seq[0].classificacao || 'licenciado' };
      blocks.splice(first, seq.length, merged);
      blocks.forEach((b, i) => { b.index = i; if (b.durationSec) b.endTime = secToTime(timeToSec(b.time) + b.durationSec); });
      const data = { tipoExibicao: 'fixo', classificacao: merged.classificacao, isFaixa: true, subprogramas: subs };
      recurrenceState.slots[`${dow}:${merged.time}`] = data;
      recurrenceState.slots[`${dow}|${merged.time}`] = data;
      seq.forEach(b => { delete recurrenceState.slots[`${dow}:${b.time}`]; delete recurrenceState.slots[`${dow}|${b.time}`]; });
      persistirEstadoRecorrencia();
      atualizarBadgesDias();
      renderActiveView();
      showToast(`Faixa reagrupada com ${seq.length} atrações.`, 'success');
    } catch (err) { console.error(err); showToast('Erro ao reagrupar: ' + err.message, 'error'); }
  };

})();


  /* ══════════════════════════════════════════════════════════
     VINCULAR FAIXA A INTERVALO (SLOTS DE 15 MIN) & RESOLUÇÃO
     ══════════════════════════════════════════════════════════ */
  window.abrirModalVincularFaixa = function () {
    const modal = document.getElementById('modal-vincular-faixa');
    if (!modal) return;

    // Popula datalist de faixas
    const faixasUnicas = [...new Set(programas.map(p => (p.faixaOcupada || p.faixa_ocupada || '').trim()).filter(Boolean))].sort();
    const datalist = document.getElementById('datalist-faixas-catalogo');
    if (datalist) {
      datalist.innerHTML = faixasUnicas.map(fx => `<option value="${escapeHtml(fx)}"></option>`).join('');
    }

    // Se houver uma faixa selecionada no filtro do acervo, usa como default
    const filtroFaixa = document.getElementById('filter-faixa-acervo')?.value || '';
    const inputNome = document.getElementById('vincular-faixa-nome');
    if (inputNome && !inputNome.value) {
      inputNome.value = filtroFaixa || (faixasUnicas[0] || 'TV Brasil Animada');
    }

    window.atualizarInfoProgramasFaixa();
    modal.style.display = 'flex';
  };

  window.fecharModalVincularFaixa = function () {
    const modal = document.getElementById('modal-vincular-faixa');
    if (modal) modal.style.display = 'none';
  };

  window.atualizarInfoProgramasFaixa = function () {
    const faixaNome = (document.getElementById('vincular-faixa-nome')?.value || '').trim();
    const infoEl = document.getElementById('vincular-faixa-info-programas');
    if (!infoEl) return;

    if (!faixaNome) {
      infoEl.textContent = 'Digite ou selecione uma faixa para ver os programas cadastrados.';
      infoEl.style.color = '#64748b';
      return;
    }

    const progs = programas.filter(p => (p.faixaOcupada || p.faixa_ocupada || '').trim().toLowerCase() === faixaNome.toLowerCase());
    if (progs.length === 0) {
      infoEl.textContent = `Nenhum programa cadastrado com a faixa "${faixaNome}" no Acervo. Os slots serão criados vazios.`;
      infoEl.style.color = '#d97706';
    } else {
      infoEl.textContent = `Encontrados ${progs.length} programa(s) cadastrado(s) para esta faixa no Acervo (${progs.slice(0, 3).map(p => p.title || p.nome || p.descricao).join(', ')}${progs.length > 3 ? '...' : ''}).`;
      infoEl.style.color = '#15803d';
    }
  };

  window.executarVinculacaoFaixa = function () {
    const faixaNome = (document.getElementById('vincular-faixa-nome')?.value || '').trim();
    const inicio = (document.getElementById('vincular-faixa-inicio')?.value || '07:30:00').trim();
    const fim = (document.getElementById('vincular-faixa-fim')?.value || '12:15:00').trim();
    const classificacao = document.getElementById('vincular-faixa-classificacao')?.value || 'licenciado';
    const duracaoSlotSec = Number(document.getElementById('vincular-faixa-duracao')?.value || 900);
    const autopreencher = document.getElementById('vincular-faixa-autopreencher')?.checked ?? true;

    if (!faixaNome) {
      alert('Informe o nome da faixa.');
      return;
    }

    const checkboxes = document.querySelectorAll('input[name="vincular-faixa-dias"]:checked');
    const dias = Array.from(checkboxes).map(cb => Number(cb.value));
    if (dias.length === 0) {
      alert('Selecione pelo menos um dia da semana para aplicar a faixa.');
      return;
    }

    let programasFaixa = [];
    if (autopreencher) {
      programasFaixa = programas.filter(p => (p.faixaOcupada || p.faixa_ocupada || '').trim().toLowerCase() === faixaNome.toLowerCase());
    }

    let diasAfetados = 0;
    dias.forEach(dow => {
      const currentBlocks = blocksByDay[dow] || window.GradeEditorCore.generateBaseSlots(6, 30);
      const novosBlocks = window.GradeEditorCore.vincularFaixaIntervalo(currentBlocks, {
        faixaNome,
        inicio,
        fim,
        duracaoSlotSec,
        programasFaixa,
        classificacao,
      });

      blocksByDay[dow] = novosBlocks;

      novosBlocks.forEach((slot, idx) => {
        if (slot.faixaNome === faixaNome) {
          const key = getSlotKey(dow, idx);
          if (!recurrenceState.slots[key]) recurrenceState.slots[key] = { tipoExibicao: 'inedito' };
          recurrenceState.slots[key].faixaNome = faixaNome;
          recurrenceState.slots[key].subprogramaDe = faixaNome;
          recurrenceState.slots[key].classificacao = classificacao;
        }
      });

      diasAfetados++;
    });

    isDirty = true;
    persistirEstadoRecorrencia();
    window.fecharModalVincularFaixa();
    renderActiveView();
    atualizarBadgesDias();
    showToast(`Faixa "${faixaNome}" vinculada a ${diasAfetados} dia(s) em slots de ${duracaoSlotSec / 60} minutos!`, 'success');
  };

  window.trocarIntervaloGrade = function (intervaloMin) {
    if (!intervaloMin || (intervaloMin !== 15 && intervaloMin !== 30)) return;
    const currentBlocks = blocksByDay[currentDow] || [];
    const hasPrograms = currentBlocks.some(b => b.program && b.program.title);
    if (hasPrograms) {
      if (!confirm(`O dia atual (${DOW_NAMES[currentDow]}) contém programas cadastrados. Deseja reestruturar os slots livres para ${intervaloMin} min mantendo os programas atuais?`)) {
        return;
      }
    } else {
      blocksByDay[currentDow] = window.GradeEditorCore.generateBaseSlots(6, intervaloMin);
    }
    isDirty = true;
    renderActiveView();
    showToast(`Resolução da grade definida para slots de ${intervaloMin} minutos.`);
  };
