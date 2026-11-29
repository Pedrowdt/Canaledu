/**
 * src/ui/tipos-categorias-painel.js
 * Painel de gestão de Types (tipos_pecas) e Categorias (categorias_pecas)
 * do módulo Peças e Programas. Criar, editar e excluir; escrita sempre via
 * RPC (db/023_gerenciar_tipos_categorias_pecas.sql), restrita a admins.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TiposCategoriasPainel = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const COR_PADRAO = '#64748b';
  const RESERVADAS = ['CHAMADA_QUENTE', 'RCOM', 'RPOL', 'INTGOV', 'MANUT', 'BUSSOLA', 'AUTO', 'OUTROS'];

  // ---------- helpers puros (testáveis) ----------
  function normalizarCodigo(v) {
    return String(v || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase().trim()
      .replace(/[\s-]+/g, '_')
      .replace(/[^A-Z0-9_]/g, '');
  }

  function corValida(c) {
    return /^#[0-9a-fA-F]{6}$/.test(String(c || ''));
  }

  function validarTipo(d, modo, existentes) {
    const codigo = normalizarCodigo(d && d.codigo);
    if (!/^[A-Z0-9_]{2,30}$/.test(codigo)) return 'Código inválido: use 2 a 30 caracteres (A-Z, 0-9 e _).';
    if (!String((d && d.nome) || '').trim()) return 'Informe o nome do type.';
    if (modo === 'criar' && (existentes || []).some(t => t.codigo === codigo)) {
      return 'Já existe um type com o código ' + codigo + '.';
    }
    return null;
  }

  function validarCategoria(d, modo, existentes) {
    const codigo = normalizarCodigo(d && d.codigo);
    if (!/^[A-Z][A-Z0-9_]{1,29}$/.test(codigo)) {
      return 'Código inválido: comece com letra e use 2 a 30 caracteres (A-Z, 0-9 e _).';
    }
    if (!String((d && d.nome) || '').trim()) return 'Informe o nome da categoria.';
    if (modo === 'criar') {
      if (RESERVADAS.includes(codigo)) return 'O código ' + codigo + ' é uma categoria padrão do sistema.';
      if ((existentes || []).some(c => c.codigo === codigo)) return 'Já existe uma categoria com o código ' + codigo + '.';
    }
    return null;
  }

  function mensagemErro(error) {
    const m = (error && (error.message || error.details)) || '';
    if (/function .* does not exist|schema cache|relation .* does not exist/i.test(m)) {
      return 'Recurso indisponível no banco. Aplique db/023_gerenciar_tipos_categorias_pecas.sql.';
    }
    return m || 'Falha ao comunicar com o banco.';
  }

  function mensagemEmUso(r) {
    const partes = [];
    if (r && r.pecas) partes.push(r.pecas + ' peça(s)');
    if (r && r.programas) partes.push(r.programas + ' programa(s)');
    return 'Não é possível excluir: ' + partes.join(' e ') + ' usa(m) este item. ' +
      'Reclassifique-os (alterar em lote) ou desative o item.';
  }

  // ---------- acesso a dados ----------
  async function listarTipos(client, emissoraId) {
    const { data, error } = await client.from('tipos_pecas')
      .select('codigo, nome, sigla, cor, eh_interprograma, ordem, ativo')
      .eq('emissora_id', emissoraId).order('ordem').order('nome');
    if (error) throw error;
    return data || [];
  }

  async function listarCategorias(client, emissoraId) {
    const { data, error } = await client.from('categorias_pecas')
      .select('codigo, nome, sigla, cor, ordem, ativo')
      .eq('emissora_id', emissoraId).order('ordem').order('nome');
    if (error) throw error;
    return data || [];
  }

  async function salvarTipo(client, emissoraId, d, modo) {
    const { data, error } = await client.rpc('fn_tipo_peca_salvar', {
      p_emissora_id: emissoraId,
      p_codigo: normalizarCodigo(d.codigo),
      p_nome: String(d.nome || '').trim(),
      p_sigla: d.sigla ? String(d.sigla).trim() : null,
      p_cor: corValida(d.cor) ? d.cor : COR_PADRAO,
      p_eh_interprograma: !!d.eh_interprograma,
      p_ordem: Number.isFinite(Number(d.ordem)) ? Number(d.ordem) : 0,
      p_ativo: d.ativo !== false,
      p_modo: modo === 'editar' ? 'editar' : 'criar',
    });
    if (error) throw error;
    return data;
  }

  async function excluirTipo(client, emissoraId, codigo) {
    const { data, error } = await client.rpc('fn_tipo_peca_excluir', { p_emissora_id: emissoraId, p_codigo: codigo });
    if (error) throw error;
    return data;
  }

  async function salvarCategoria(client, emissoraId, d, modo) {
    const { data, error } = await client.rpc('fn_categoria_peca_salvar', {
      p_emissora_id: emissoraId,
      p_codigo: normalizarCodigo(d.codigo),
      p_nome: String(d.nome || '').trim(),
      p_sigla: d.sigla ? String(d.sigla).trim() : null,
      p_cor: corValida(d.cor) ? d.cor : COR_PADRAO,
      p_ordem: Number.isFinite(Number(d.ordem)) ? Number(d.ordem) : 0,
      p_ativo: d.ativo !== false,
      p_modo: modo === 'editar' ? 'editar' : 'criar',
    });
    if (error) throw error;
    return data;
  }

  async function excluirCategoria(client, emissoraId, codigo) {
    const { data, error } = await client.rpc('fn_categoria_peca_excluir', { p_emissora_id: emissoraId, p_codigo: codigo });
    if (error) throw error;
    return data;
  }

  // ---------- UI ----------
  let _client = null;
  let _user = null;
  let _opts = {};
  let _aba = 'tipos';
  let _tipos = [];
  let _cats = [];
  let _editando = null; // { modo: 'criar'|'editar', dados }
  let _msg = null;      // { texto, erro }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function emissoraId() { return _opts.getEmissoraId ? _opts.getEmissoraId() : null; }

  async function atualizarBotao() {
    const btn = document.getElementById('btn-tipos-categorias');
    if (!btn) return;
    let admin = false;
    try {
      const id = emissoraId();
      if (_client && _user && id) {
        const { data, error } = await _client.rpc('fn_usuario_eh_admin_emissora', { p_emissora_id: id });
        admin = !error && data === true;
      }
    } catch (_) {}
    btn.style.display = admin ? 'inline-flex' : 'none';
  }

  function init(client, user, opts) {
    _client = client; _user = user; _opts = opts || {};
    atualizarBotao();
  }

  async function recarregar() {
    const id = emissoraId();
    try {
      _tipos = await listarTipos(_client, id);
      try { _cats = await listarCategorias(_client, id); }
      catch (e) { _cats = []; _msg = { texto: mensagemErro(e), erro: true }; }
    } catch (e) {
      _tipos = []; _msg = { texto: mensagemErro(e), erro: true };
    }
    desenhar();
  }

  async function aposAlteracao() {
    if (_opts.onChange) { try { await _opts.onChange(); } catch (_) {} }
    await recarregar();
  }

  function uso(codigo) {
    const u = _opts.getUso ? _opts.getUso(_aba === 'tipos' ? 'tipo' : 'categoria', codigo) : null;
    return u || { pecas: 0, programas: 0 };
  }

  function desenhar() {
    const ov = document.getElementById('tc-overlay');
    if (!ov) return;
    const nome = _opts.getEmissoraNome ? _opts.getEmissoraNome() : '';
    const isTipos = _aba === 'tipos';
    const lista = isTipos ? _tipos : _cats;

    const linhas = lista.map(i => {
      const u = uso(i.codigo);
      const total = (u.pecas || 0) + (u.programas || 0);
      return `<tr style="${i.ativo === false ? 'opacity:.5' : ''}">
        <td><span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${esc(corValida(i.cor) ? i.cor : COR_PADRAO)}"></span></td>
        <td style="font-family:monospace;font-weight:600">${esc(i.codigo)}</td>
        <td>${esc(i.nome)}</td>
        <td>${esc(i.sigla || '—')}</td>
        ${isTipos ? `<td>${i.eh_interprograma ? 'Interprograma' : '—'}</td>` : ''}
        <td>${i.ativo === false ? 'Inativo' : 'Ativo'}</td>
        <td>${total}</td>
        <td style="white-space:nowrap">
          <button class="btn-outline" style="width:auto;padding:3px 8px" data-tc="editar" data-cod="${esc(i.codigo)}">Editar</button>
          <button class="btn-outline" style="width:auto;padding:3px 8px;color:#A32D2D;border-color:#E9B9B9" data-tc="excluir" data-cod="${esc(i.codigo)}">Excluir</button>
        </td></tr>`;
    }).join('');

    const vazio = `<tr><td colspan="${isTipos ? 8 : 7}" style="text-align:center;color:#888;padding:16px">Nenhum item personalizado cadastrado.</td></tr>`;

    let form = '';
    if (_editando) {
      const d = _editando.dados; const ed = _editando.modo === 'editar';
      form = `<div style="border:1px solid #e5e5e0;border-radius:8px;padding:12px;margin-top:12px;background:#fafaf8">
        <div style="font-weight:600;font-size:13px;margin-bottom:8px">${ed ? 'Editar' : 'Novo'} ${isTipos ? 'type' : 'categoria'}</div>
        <div style="display:grid;grid-template-columns:1fr 2fr 1fr 80px 70px;gap:8px">
          <div class="field"><label>Código *</label><input id="tc-f-codigo" value="${esc(d.codigo)}" ${ed ? 'disabled' : ''} maxlength="30"></div>
          <div class="field"><label>Nome *</label><input id="tc-f-nome" value="${esc(d.nome)}"></div>
          <div class="field"><label>Sigla</label><input id="tc-f-sigla" value="${esc(d.sigla || '')}" maxlength="10"></div>
          <div class="field"><label>Cor</label><input type="color" id="tc-f-cor" value="${esc(corValida(d.cor) ? d.cor : COR_PADRAO)}"></div>
          <div class="field"><label>Ordem</label><input type="number" id="tc-f-ordem" value="${esc(d.ordem != null ? d.ordem : 0)}"></div>
        </div>
        <div style="display:flex;gap:16px;margin-top:8px;font-size:12px">
          ${isTipos ? `<label><input type="checkbox" id="tc-f-inter" ${d.eh_interprograma ? 'checked' : ''}> É interprograma</label>` : ''}
          <label><input type="checkbox" id="tc-f-ativo" ${d.ativo !== false ? 'checked' : ''}> Ativo</label>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
          <button class="btn-outline" style="width:auto" data-tc="cancelar">Cancelar</button>
          <button class="btn-primary" data-tc="gravar">${ed ? 'Salvar' : 'Adicionar'}</button>
        </div></div>`;
    }

    const aviso = isTipos && _tipos.length === 0
      ? `<div style="font-size:12px;color:#8a6d00;background:#FFF9E6;border:1px solid #FFE58F;border-radius:6px;padding:8px;margin-bottom:8px">Esta emissora usa os types padrão em memória. Cadastre um type para passar a gerenciá-los no banco (os padrões deixam de valer assim que existir ao menos um type ativo cadastrado).
        <button class="btn-outline" style="width:auto;padding:2px 8px;margin-left:6px" data-tc="padroes">Copiar padrões para editar</button></div>`
      : (!isTipos ? `<div style="font-size:12px;color:#666;margin-bottom:8px">Categorias padrão do sistema (Chamada quente, RCOM, RPOL…) não são editáveis aqui. Esta lista traz as categorias <b>adicionais</b> da emissora.</div>` : '');

    const tab = (k, t) => `<button class="tab-btn ${_aba === k ? 'active' : ''}" data-tc="aba" data-aba="${k}">${t}</button>`;
    ov.innerHTML = `<div class="modal" style="width:820px;max-width:96vw">
      <div class="modal-header"><span class="modal-title">Types e Categorias — ${esc(nome)}</span>
        <button class="modal-close" data-tc="fechar">×</button></div>
      <div class="modal-body">
        <div style="display:flex;gap:6px">${tab('tipos', 'Types')}${tab('categorias', 'Categorias')}
          <span style="flex:1"></span>
          <button class="btn-primary" data-tc="novo">+ ${isTipos ? 'Novo type' : 'Nova categoria'}</button></div>
        ${_msg ? `<div style="font-size:12px;padding:8px;border-radius:6px;${_msg.erro ? 'background:#FDECEC;color:#A32D2D' : 'background:#EAF7EE;color:#166534'}">${esc(_msg.texto)}</div>` : ''}
        ${aviso}
        <table style="width:100%;font-size:12px"><thead><tr><th></th><th>Código</th><th>Nome</th><th>Sigla</th>${isTipos ? '<th>Perfil</th>' : ''}<th>Status</th><th>Em uso</th><th></th></tr></thead>
          <tbody>${linhas || vazio}</tbody></table>
        ${form}
      </div></div>`;
  }

  function lerForm() {
    const v = id => { const el = document.getElementById(id); return el ? el.value : ''; };
    const c = id => { const el = document.getElementById(id); return !!(el && el.checked); };
    return {
      codigo: _editando.modo === 'editar' ? _editando.dados.codigo : v('tc-f-codigo'),
      nome: v('tc-f-nome'), sigla: v('tc-f-sigla'), cor: v('tc-f-cor'), ordem: v('tc-f-ordem'),
      eh_interprograma: c('tc-f-inter'), ativo: c('tc-f-ativo'),
    };
  }

  async function gravar() {
    const isTipos = _aba === 'tipos';
    const d = lerForm();
    const modo = _editando.modo;
    const erro = isTipos ? validarTipo(d, modo, _tipos) : validarCategoria(d, modo, _cats);
    if (erro) { _msg = { texto: erro, erro: true }; desenhar(); return; }
    try {
      if (isTipos) await salvarTipo(_client, emissoraId(), d, modo);
      else await salvarCategoria(_client, emissoraId(), d, modo);
      _msg = { texto: 'Salvo com sucesso.', erro: false };
      _editando = null;
      await aposAlteracao();
    } catch (e) {
      _msg = { texto: mensagemErro(e), erro: true };
      desenhar();
    }
  }

  async function excluir(codigo) {
    const isTipos = _aba === 'tipos';
    if (!window.confirm('Excluir ' + (isTipos ? 'o type ' : 'a categoria ') + codigo + '?')) return;
    try {
      const r = isTipos ? await excluirTipo(_client, emissoraId(), codigo)
                        : await excluirCategoria(_client, emissoraId(), codigo);
      _msg = r && r.ok === false ? { texto: mensagemEmUso(r), erro: true } : { texto: 'Excluído.', erro: false };
      await aposAlteracao();
    } catch (e) {
      _msg = { texto: mensagemErro(e), erro: true };
      desenhar();
    }
  }

  async function copiarPadroes() {
    const padroes = _opts.getTiposPadrao ? _opts.getTiposPadrao() : [];
    try {
      for (const t of padroes) await salvarTipo(_client, emissoraId(), t, 'criar');
      _msg = { texto: 'Types padrão copiados.', erro: false };
      await aposAlteracao();
    } catch (e) {
      _msg = { texto: mensagemErro(e), erro: true };
      desenhar();
    }
  }

  function onClick(ev) {
    const alvo = ev.target.closest ? ev.target.closest('[data-tc]') : null;
    if (!alvo) { if (ev.target.id === 'tc-overlay') fechar(); return; }
    const acao = alvo.getAttribute('data-tc');
    const cod = alvo.getAttribute('data-cod');
    if (acao === 'fechar') fechar();
    else if (acao === 'aba') { _aba = alvo.getAttribute('data-aba'); _editando = null; _msg = null; desenhar(); }
    else if (acao === 'novo') { _editando = { modo: 'criar', dados: { codigo: '', nome: '', sigla: '', cor: COR_PADRAO, ordem: (_aba === 'tipos' ? _tipos : _cats).length + 1, ativo: true } }; _msg = null; desenhar(); }
    else if (acao === 'editar') {
      const item = (_aba === 'tipos' ? _tipos : _cats).find(i => i.codigo === cod);
      if (item) { _editando = { modo: 'editar', dados: { ...item } }; _msg = null; desenhar(); }
    }
    else if (acao === 'cancelar') { _editando = null; desenhar(); }
    else if (acao === 'gravar') gravar();
    else if (acao === 'excluir') excluir(cod);
    else if (acao === 'padroes') copiarPadroes();
  }

  async function abrir() {
    if (!_client) return;
    let ov = document.getElementById('tc-overlay');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'tc-overlay';
      ov.className = 'overlay';
      ov.style.zIndex = '200';
      ov.addEventListener('click', onClick);
      document.body.appendChild(ov);
    }
    ov.style.display = 'flex';
    _editando = null; _msg = null;
    await recarregar();
  }

  function fechar() {
    const ov = document.getElementById('tc-overlay');
    if (ov) ov.style.display = 'none';
  }

  return {
    normalizarCodigo, corValida, validarTipo, validarCategoria, mensagemErro, mensagemEmUso,
    listarTipos, listarCategorias, salvarTipo, excluirTipo, salvarCategoria, excluirCategoria,
    init, abrir, fechar, atualizarBotao,
  };
});
