/**
 * src/ui/admin-painel.js
 * Painel Administrativo para gestão de emissoras, operadores, personalização visual e diagnóstico de saúde do sistema.
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AdminPainel = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {

  let _supabase = null;
  let _user = null;
  let _emissorasLista = [];
  let _emissoraSelecionadaId = null;

  function obterEmissoraAtivaId() {
    if (_emissoraSelecionadaId) return _emissoraSelecionadaId;
    if (window.EmissoraContext && typeof window.EmissoraContext.getEmissoraAtivaId === 'function') {
      return window.EmissoraContext.getEmissoraAtivaId();
    }
    const sel = document.getElementById('select-emissora');
    return sel ? sel.value : null;
  }

  function obterEmissoraAtivaNome() {
    const selecionada = _emissorasLista.find(e => e.id === _emissoraSelecionadaId);
    if (selecionada) return selecionada.nome;
    const sel = document.getElementById('select-emissora');
    if (sel && sel.selectedOptions && sel.selectedOptions[0]) {
      return sel.selectedOptions[0].text.trim();
    }
    return 'Emissora';
  }

  async function atualizarVisibilidadeBotao() {
    const btn = document.getElementById('btn-admin-painel');
    const hubCard = document.getElementById('hub-card-admin');

    if (!_supabase || !_user) {
      if (btn) btn.style.display = 'none';
      if (hubCard) hubCard.style.display = 'none';
      return;
    }

    try {
      let ehSuperadmin = false;
      try {
        const { data: superRes, error: superErr } = await _supabase.rpc('fn_usuario_eh_superadmin');
        if (!superErr && superRes === true) ehSuperadmin = true;
      } catch (_) {}

      const { data, error } = await _supabase
        .from('usuarios_emissoras')
        .select('emissora_id')
        .eq('usuario_id', _user.id)
        .in('papel', ['admin', 'superadmin'])
        .eq('ativo', true)
        .limit(1);

      const ehAdmin = ehSuperadmin || (!error && data && data.length > 0);

      if (hubCard) {
        hubCard.style.display = ehAdmin ? 'block' : 'none';
      }
      if (btn) {
        btn.style.display = ehAdmin ? 'inline-flex' : 'none';
      }

      const tabSuper = document.getElementById('admin-tab-super');
      if (tabSuper) {
        tabSuper.style.display = ehSuperadmin ? 'inline-block' : 'none';
      }
    } catch (e) {
      if (hubCard) hubCard.style.display = 'none';
      if (btn) btn.style.display = 'none';
    }
  }

  function renderModal() {
    if (document.getElementById('modal-admin-painel')) return;

    const modal = document.createElement('div');
    modal.id = 'modal-admin-painel';
    modal.style.cssText = `
      display: none; position: fixed; inset: 0; z-index: 10000;
      background: rgba(0,0,0,0.65); align-items: center; justify-content: center;
      backdrop-filter: blur(2px); font-family: inherit;
    `;

    modal.innerHTML = `
      <div style="background: #1e293b; color: #f8fafc; width: 94%; max-width: 720px;
                  border-radius: 12px; padding: 22px; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.5);
                  border: 1px solid #334155; max-height: 88vh; overflow-y: auto;">
        
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
          <div style="display: flex; align-items: center; gap: 10px;">
            <img src="assets/icone-roteirohub.png" alt="RoteiroHub" style="width: 26px; height: 26px; border-radius: 5px; object-fit: contain;">
            <div>
              <h3 style="margin: 0; font-size: 1.15rem; font-weight: 700; letter-spacing: 0.02em;">Painel de Administração · RoteiroHub</h3>
              <span id="admin-subtitulo-emissora" style="font-size: 0.82rem; color: #94a3b8;"></span>
            </div>
          </div>
          <button id="admin-btn-fechar" style="background: none; border: none; font-size: 1.4rem; color: #94a3b8; cursor: pointer;">&times;</button>
        </div>

        <div style="display: flex; gap: 8px; border-bottom: 1px solid #334155; margin-bottom: 18px; flex-wrap: wrap;">
          <button id="admin-tab-emissoras" style="padding: 8px 14px; background: none; border: none; border-bottom: 2px solid #38bdf8; color: #38bdf8; font-weight: 600; cursor: pointer; font-size: 0.88rem;">Emissoras Cadastradas</button>
          <button id="admin-tab-editar" style="display: none; padding: 8px 14px; background: none; border: none; color: #38bdf8; font-weight: 600; cursor: pointer; font-size: 0.88rem;">🎨 Personalizar</button>
          <button id="admin-tab-membros" style="padding: 8px 14px; background: none; border: none; color: #94a3b8; font-weight: 600; cursor: pointer; font-size: 0.88rem;">Equipe da Emissora</button>
          <button id="admin-tab-nova" style="padding: 8px 14px; background: none; border: none; color: #94a3b8; font-weight: 600; cursor: pointer; font-size: 0.88rem;">+ Nova Emissora</button>
          <button id="admin-tab-saude" style="padding: 8px 14px; background: none; border: none; color: #94a3b8; font-weight: 600; cursor: pointer; font-size: 0.88rem;">🩺 Saúde do Sistema</button>
          <button id="admin-tab-super" style="display: none; padding: 8px 14px; background: none; border: none; color: #fbbf24; font-weight: 600; cursor: pointer; font-size: 0.88rem;">👑 Superusuários</button>
        </div>

        <!-- ABA: EMISSORAS CADASTRADAS -->
        <div id="admin-painel-emissoras">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <strong style="font-size:.86rem;color:#cbd5e1;">Emissoras disponíveis para sua conta</strong>
            <button id="admin-btn-recarregar-emissoras" type="button" style="background:none;border:0;color:#38bdf8;cursor:pointer;">↻ Atualizar</button>
          </div>
          <div id="admin-lista-emissoras" style="border:1px solid #334155;border-radius:8px;overflow:hidden;background:#0f172a;">
            <p style="padding:14px;color:#94a3b8;margin:0;font-size:.85rem;">Carregando emissoras...</p>
          </div>
        </div>

        <!-- ABA: EDITAR / PERSONALIZAR IDENTIDADE VISUAL -->
        <div id="admin-painel-editar" style="display: none;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
            <div style="font-size: 0.88rem; font-weight: 600; color: #cbd5e1;">Personalizar Identidade da Emissora</div>
            <button id="admin-btn-cancelar-edicao" type="button" style="background: none; border: 1px solid #475569; color: #94a3b8; padding: 3px 9px; border-radius: 5px; font-size: 0.78rem; cursor: pointer;">← Voltar à lista</button>
          </div>
          <form id="admin-form-editar" style="display: flex; flex-direction: column; gap: 12px;">
            <input type="hidden" id="admin-editar-id">
            <div>
              <label style="display: block; font-size: 0.8rem; margin-bottom: 4px; color: #94a3b8;">Nome da Emissora *</label>
              <input type="text" id="admin-editar-nome" required placeholder="Ex: TV Brasil Central" style="width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 0.85rem;">
            </div>
            <div style="display: flex; gap: 10px;">
              <div style="flex: 2;">
                <label style="display: block; font-size: 0.8rem; margin-bottom: 4px; color: #94a3b8;">Slug (identificador URL)</label>
                <input type="text" id="admin-editar-slug" placeholder="Ex: tbc" style="width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 0.85rem;">
              </div>
              <div style="flex: 1.2;">
                <label style="display: block; font-size: 0.8rem; margin-bottom: 4px; color: #94a3b8;">Cor de Destaque</label>
                <div style="display: flex; gap: 6px; align-items: center;">
                  <input type="color" id="admin-editar-cor" value="#0066cc" style="width: 38px; height: 35px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; cursor: pointer; padding: 1px;">
                  <input type="text" id="admin-editar-cor-hex" value="#0066cc" maxlength="7" style="flex: 1; min-width: 65px; padding: 7px 8px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 0.82rem; font-family: monospace;">
                </div>
              </div>
            </div>
            <div>
              <label style="display: block; font-size: 0.8rem; margin-bottom: 4px; color: #94a3b8;">URL do Logo da Emissora (PNG/SVG transparente recomendado)</label>
              <input type="text" id="admin-editar-logo" placeholder="Ex: https://exemplo.com/logo-tbc.png ou assets/logo.png" style="width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 0.85rem;">
            </div>

            <!-- Preview Card em Tempo Real -->
            <div style="background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 12px; margin-top: 4px;">
              <div style="font-size: 0.75rem; color: #94a3b8; text-transform: uppercase; margin-bottom: 8px; font-weight: 600;">Pré-visualização nos Cabeçalhos e Topbars</div>
              <div id="admin-editar-preview-box" style="display: flex; align-items: center; gap: 8px; background: #1e293b; padding: 10px 14px; border-radius: 6px; border: 1px solid #334155; flex-wrap: wrap;">
                <img id="admin-editar-preview-img" src="" alt="Logo" style="display: none; height: 22px; max-width: 48px; object-fit: contain; border-radius: 3px; background: rgba(255,255,255,0.08); padding: 1px 3px;">
                <span id="admin-editar-preview-badge" style="background: #0066cc; color: #fff; padding: 2px 8px; border-radius: 4px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.02em;">NOME DA EMISSORA</span>
                <span style="font-size: 11px; color: #94a3b8;">· ROTEIRO</span>
              </div>
            </div>

            <div style="display: flex; gap: 8px; margin-top: 6px;">
              <button type="submit" id="admin-btn-salvar-edicao" style="flex: 2; background: #2563eb; color: #fff; border: none; padding: 9px; border-radius: 6px; font-weight: 600; cursor: pointer; font-size: 0.9rem;">Salvar Alterações</button>
              <button type="button" id="admin-btn-voltar-edicao" style="flex: 1; background: #334155; color: #cbd5e1; border: 1px solid #475569; padding: 9px; border-radius: 6px; font-weight: 600; cursor: pointer; font-size: 0.9rem;">Cancelar</button>
            </div>
            <p id="admin-msg-editar" style="margin: 4px 0 0 0; font-size: 0.8rem;"></p>
          </form>
        </div>

        <!-- ABA 1: MEMBROS -->
        <div id="admin-painel-membros" style="display:none;">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;background:#0f172a;padding:10px 14px;border-radius:8px;border:1px solid #334155;">
            <label for="admin-select-emissora-equipe" style="font-size:.85rem;font-weight:600;color:#cbd5e1;white-space:nowrap;">Equipe de:</label>
            <select id="admin-select-emissora-equipe" style="background:#1e293b;color:#fff;border:1px solid #475569;padding:6px 10px;border-radius:6px;font-size:.85rem;flex:1;"><option value="">Carregando...</option></select>
          </div>
          <div style="background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 14px; margin-bottom: 16px;">
            <div style="font-size: 0.85rem; font-weight: 600; margin-bottom: 8px; color: #cbd5e1;">Adicionar ou Atualizar Membro</div>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              <input type="email" id="admin-email-membro" placeholder="email@exemplo.com" style="flex: 2; min-width: 180px; padding: 7px 10px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: #fff; font-size: 0.85rem;">
              <select id="admin-papel-membro" style="flex: 1; padding: 7px 8px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: #fff; font-size: 0.85rem;">
                <option value="operador">Operador</option>
                <option value="admin">Administrador</option>
                <option value="leitor">Leitor</option>
              </select>
              <button id="admin-btn-salvar-membro" style="background: #2563eb; color: #fff; border: none; padding: 7px 14px; border-radius: 6px; font-weight: 600; font-size: 0.85rem; cursor: pointer;">Vincular</button>
            </div>
            <p id="admin-msg-membro" style="margin: 6px 0 0 0; font-size: 0.8rem;"></p>
          </div>

          <div style="font-size: 0.85rem; font-weight: 600; margin-bottom: 8px; color: #cbd5e1;">Membros Cadastrados</div>
          <div id="admin-corpo-lista-membros" style="border: 1px solid #334155; border-radius: 8px; overflow: hidden; background: #0f172a;">
            <p style="padding: 14px; color: #94a3b8; margin: 0; font-size: 0.85rem;">Carregando...</p>
          </div>
        </div>

        <!-- ABA 2: NOVA EMISSORA -->
        <div id="admin-painel-nova" style="display: none;">
          <form id="admin-form-nova" style="display: flex; flex-direction: column; gap: 12px;">
            <div>
              <label style="display: block; font-size: 0.8rem; margin-bottom: 4px; color: #94a3b8;">Nome da Emissora *</label>
              <input type="text" id="admin-nova-nome" required placeholder="Ex: TV Brasil Central" style="width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 0.85rem;">
            </div>
            <div style="display: flex; gap: 10px;">
              <div style="flex: 2;">
                <label style="display: block; font-size: 0.8rem; margin-bottom: 4px; color: #94a3b8;">Slug (identificador URL)</label>
                <input type="text" id="admin-nova-slug" placeholder="Ex: tbc" style="width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 0.85rem;">
              </div>
              <div style="flex: 1.2;">
                <label style="display: block; font-size: 0.8rem; margin-bottom: 4px; color: #94a3b8;">Cor de Destaque</label>
                <div style="display: flex; gap: 6px; align-items: center;">
                  <input type="color" id="admin-nova-cor" value="#0066cc" style="width: 38px; height: 35px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; cursor: pointer; padding: 1px;">
                  <input type="text" id="admin-nova-cor-hex" value="#0066cc" maxlength="7" style="flex: 1; min-width: 65px; padding: 7px 8px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 0.82rem; font-family: monospace;">
                </div>
              </div>
            </div>
            <div>
              <label style="display: block; font-size: 0.8rem; margin-bottom: 4px; color: #94a3b8;">URL do Logo da Emissora (opcional)</label>
              <input type="text" id="admin-nova-logo" placeholder="Ex: https://exemplo.com/logo-tbc.png ou assets/logo.png" style="width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 6px; border: 1px solid #475569; background: #0f172a; color: #fff; font-size: 0.85rem;">
            </div>

            <!-- Preview da Nova Emissora -->
            <div style="background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 12px;">
              <div style="font-size: 0.75rem; color: #94a3b8; text-transform: uppercase; margin-bottom: 8px; font-weight: 600;">Pré-visualização</div>
              <div id="admin-nova-preview-box" style="display: flex; align-items: center; gap: 8px; background: #1e293b; padding: 10px 14px; border-radius: 6px; border: 1px solid #334155; flex-wrap: wrap;">
                <img id="admin-nova-preview-img" src="" alt="Logo" style="display: none; height: 22px; max-width: 48px; object-fit: contain; border-radius: 3px; background: rgba(255,255,255,0.08); padding: 1px 3px;">
                <span id="admin-nova-preview-badge" style="background: #0066cc; color: #fff; padding: 2px 8px; border-radius: 4px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.02em;">NOVA EMISSORA</span>
                <span style="font-size: 11px; color: #94a3b8;">· ROTEIRO</span>
              </div>
            </div>

            <button type="submit" style="background: #10b981; color: #fff; border: none; padding: 9px; border-radius: 6px; font-weight: 600; cursor: pointer; font-size: 0.9rem; margin-top: 4px;">Cadastrar Emissora</button>
            <p id="admin-msg-nova" style="margin: 4px 0 0 0; font-size: 0.8rem;"></p>
          </form>
        </div>

        <!-- ABA 3: SAÚDE DO SISTEMA -->
        <div id="admin-painel-saude" style="display: none;">
          
          <!-- BLOCO 1: CONEXÃO SUPABASE -->
          <div style="background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 14px; margin-bottom: 14px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
              <div style="font-size: 0.88rem; font-weight: 600; color: #cbd5e1; display: flex; align-items: center; gap: 6px;">
                <span>🌐 Conexão com Nuvem (Supabase)</span>
              </div>
              <button id="admin-btn-ping" style="background: #334155; color: #f8fafc; border: 1px solid #475569; padding: 4px 10px; border-radius: 5px; font-size: 0.78rem; cursor: pointer;">🔄 Testar Latência</button>
            </div>
            <div id="admin-saude-conexao-status" style="font-size: 0.82rem; color: #94a3b8; display: flex; flex-direction: column; gap: 4px;">
              Aguardando teste...
            </div>
          </div>

          <!-- BLOCO 2: VOLUME DO BANCO & CATÁLOGO -->
          <div style="background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 14px; margin-bottom: 14px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
              <div style="font-size: 0.88rem; font-weight: 600; color: #cbd5e1; display: flex; align-items: center; gap: 6px;">
                <span>📊 Volume do Banco & Catálogo (Supabase)</span>
              </div>
              <button id="admin-btn-volume-banco" style="background: #334155; color: #f8fafc; border: 1px solid #475569; padding: 4px 10px; border-radius: 5px; font-size: 0.78rem; cursor: pointer;">🔄 Analisar Volume</button>
            </div>

            <!-- Grade de Métricas -->
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; margin-bottom: 10px;">
              <div style="background: #1e293b; border: 1px solid #334155; border-radius: 6px; padding: 8px 10px; text-align: center;">
                <div style="font-size: 0.72rem; color: #94a3b8; text-transform: uppercase;">Peças da Emissora</div>
                <div id="admin-metrica-pecas" style="font-size: 1.15rem; font-weight: 700; color: #38bdf8; margin-top: 2px;">--</div>
              </div>
              <div style="background: #1e293b; border: 1px solid #334155; border-radius: 6px; padding: 8px 10px; text-align: center;">
                <div style="font-size: 0.72rem; color: #94a3b8; text-transform: uppercase;">Programas</div>
                <div id="admin-metrica-programas" style="font-size: 1.15rem; font-weight: 700; color: #38bdf8; margin-top: 2px;">--</div>
              </div>
              <div style="background: #1e293b; border: 1px solid #334155; border-radius: 6px; padding: 8px 10px; text-align: center;">
                <div style="font-size: 0.72rem; color: #94a3b8; text-transform: uppercase;">Payload user_data</div>
                <div id="admin-metrica-payload" style="font-size: 1.15rem; font-weight: 700; color: #10b981; margin-top: 2px;">--</div>
              </div>
              <div style="background: #1e293b; border: 1px solid #334155; border-radius: 6px; padding: 8px 10px; text-align: center;">
                <div style="font-size: 0.72rem; color: #94a3b8; text-transform: uppercase;">Peças Sem Vínculo</div>
                <div id="admin-metrica-orfaos" style="font-size: 1.15rem; font-weight: 700; color: #10b981; margin-top: 2px;">--</div>
              </div>
            </div>

            <div id="admin-saude-banco-detalhes" style="font-size: 0.78rem; color: #94a3b8;">
              Clique em "Analisar Volume" para consultar os dados remotos.
            </div>
          </div>

          <!-- BLOCO 3: ARMAZENAMENTO LOCAL -->
          <div style="background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 14px; margin-bottom: 14px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
              <div style="font-size: 0.88rem; font-weight: 600; color: #cbd5e1;">
                💾 Armazenamento Local (Navegador)
              </div>
              <button id="admin-btn-recalcular-storage" style="background: #334155; color: #f8fafc; border: 1px solid #475569; padding: 4px 10px; border-radius: 5px; font-size: 0.78rem; cursor: pointer;">🔄 Atualizar</button>
            </div>

            <!-- Barra de Progresso do LocalStorage -->
            <div style="margin-bottom: 12px;">
              <div style="display: flex; justify-content: space-between; font-size: 0.78rem; color: #94a3b8; margin-bottom: 4px;">
                <span id="admin-storage-usado-txt">Uso: calculando...</span>
                <span id="admin-storage-limite-txt">Limite estimado: ~5 MB</span>
              </div>
              <div style="width: 100%; height: 10px; background: #1e293b; border-radius: 5px; overflow: hidden; border: 1px solid #334155;">
                <div id="admin-storage-progresso-barra" style="height: 100%; width: 0%; background: #10b981; transition: width 0.3s ease, background 0.3s ease;"></div>
              </div>
            </div>

            <!-- Tabela detalhada de chaves -->
            <div style="font-size: 0.8rem; font-weight: 600; color: #cbd5e1; margin-bottom: 6px;">Chaves e Caches Armazenados:</div>
            <div id="admin-storage-lista-chaves" style="max-height: 150px; overflow-y: auto; border: 1px solid #334155; border-radius: 6px; background: #1e293b; font-size: 0.78rem;">
              <p style="padding: 10px; color: #94a3b8; margin: 0;">Analisando chaves...</p>
            </div>

            <!-- Ações de Manutenção -->
            <div style="display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap;">
              <button id="admin-btn-limpar-orfaos" style="background: #b45309; color: #fff; border: none; padding: 6px 12px; border-radius: 6px; font-size: 0.78rem; font-weight: 600; cursor: pointer;">
                🧹 Limpar Caches Órfãos / Legados
              </button>
              <button id="admin-btn-backup-storage" style="background: #2563eb; color: #fff; border: none; padding: 6px 12px; border-radius: 6px; font-size: 0.78rem; font-weight: 600; cursor: pointer;">
                📥 Baixar Backup Local (.json)
              </button>
            </div>
            <p id="admin-msg-storage" style="margin: 6px 0 0 0; font-size: 0.78rem;"></p>
          </div>

        </div>

        <!-- ABA: SUPERUSUÁRIOS (MULTI-EMISSORA GLOBAL) -->
        <div id="admin-painel-super" style="display: none;">
          <div style="background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 14px; margin-bottom: 14px;">
            <div style="font-size: 0.88rem; font-weight: 600; color: #fbbf24; margin-bottom: 6px; display: flex; align-items: center; gap: 6px;">
              <span>👑</span> <span>Superusuários do RoteiroHub</span>
            </div>
            <p style="font-size: 0.8rem; color: #94a3b8; margin: 0 0 12px 0; line-height: 1.4;">
              Superusuários possuem acesso irrestrito e automático a <strong>todas as emissoras</strong> cadastradas no sistema, podendo transitar livremente entre elas e gerenciar configurações globais.
            </p>

            <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
              <input id="admin-email-super" type="email" placeholder="email.usuario@ebc.com.br" style="flex: 1; min-width: 220px; background: #1e293b; border: 1px solid #334155; color: #f8fafc; padding: 8px 12px; border-radius: 6px; font-size: 0.85rem;">
              <button id="admin-btn-salvar-super" type="button" style="background: #eab308; color: #0f172a; border: none; padding: 8px 16px; border-radius: 6px; font-size: 0.85rem; font-weight: 700; cursor: pointer;">
                Promover a Superusuário
              </button>
            </div>
            <p id="admin-status-super" style="margin: 8px 0 0 0; font-size: 0.8rem; font-weight: 500;"></p>
          </div>

          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
            <strong style="font-size: 0.86rem; color: #cbd5e1;">Superusuários Ativos</strong>
            <button id="admin-btn-recarregar-super" type="button" style="background: none; border: 0; color: #38bdf8; cursor: pointer; font-size: 0.82rem;">↻ Atualizar</button>
          </div>

          <div id="admin-lista-super" style="border: 1px solid #334155; border-radius: 8px; overflow: hidden; background: #0f172a;">
            <p style="padding: 14px; color: #94a3b8; margin: 0; font-size: 0.85rem;">Carregando superusuários...</p>
          </div>
        </div>

      </div>
    `;

    document.body.appendChild(modal);

    document.getElementById('admin-btn-fechar').onclick = fecharModal;
    modal.onclick = (e) => { if (e.target === modal) fecharModal(); };

    document.getElementById('admin-tab-emissoras').onclick = () => alternarAba('emissoras');
    document.getElementById('admin-tab-editar').onclick = () => alternarAba('editar');
    document.getElementById('admin-tab-membros').onclick = () => alternarAba('membros');
    document.getElementById('admin-btn-recarregar-emissoras').onclick = carregarListaEmissoras;
    document.getElementById('admin-select-emissora-equipe').onchange = (e) => {
      _emissoraSelecionadaId = e.target.value || null;
      carregarMembros();
    };
    document.getElementById('admin-tab-nova').onclick = () => alternarAba('nova');
    document.getElementById('admin-tab-saude').onclick = () => alternarAba('saude');
    const tabSuperBtn = document.getElementById('admin-tab-super');
    if (tabSuperBtn) tabSuperBtn.onclick = () => alternarAba('super');
    const btnSalvarSuper = document.getElementById('admin-btn-salvar-super');
    if (btnSalvarSuper) btnSalvarSuper.onclick = salvarSuperadmin;
    const btnRecarregarSuper = document.getElementById('admin-btn-recarregar-super');
    if (btnRecarregarSuper) btnRecarregarSuper.onclick = carregarSuperadmins;

    document.getElementById('admin-btn-salvar-membro').onclick = salvarMembro;
    document.getElementById('admin-form-nova').onsubmit = (e) => {
      e.preventDefault();
      criarEmissora();
    };

    // Listeners de Edição
    document.getElementById('admin-form-editar').onsubmit = (e) => {
      e.preventDefault();
      salvarEdicaoEmissora();
    };
    document.getElementById('admin-btn-cancelar-edicao').onclick = cancelarEdicaoEmissora;
    document.getElementById('admin-btn-voltar-edicao').onclick = cancelarEdicaoEmissora;

    // Sincronização de cores e preview em tempo real (Edição)
    const edCor = document.getElementById('admin-editar-cor');
    const edCorHex = document.getElementById('admin-editar-cor-hex');
    const edNome = document.getElementById('admin-editar-nome');
    const edLogo = document.getElementById('admin-editar-logo');

    if (edCor && edCorHex) {
      edCor.oninput = () => {
        edCorHex.value = edCor.value;
        atualizarPreviewEdicao();
      };
      edCorHex.oninput = () => {
        if (/^#[0-9a-fA-F]{6}$/.test(edCorHex.value)) {
          edCor.value = edCorHex.value;
        }
        atualizarPreviewEdicao();
      };
    }
    if (edNome) edNome.oninput = atualizarPreviewEdicao;
    if (edLogo) edLogo.oninput = atualizarPreviewEdicao;

    // Sincronização de cores e preview em tempo real (Nova)
    const nvCor = document.getElementById('admin-nova-cor');
    const nvCorHex = document.getElementById('admin-nova-cor-hex');
    const nvNome = document.getElementById('admin-nova-nome');
    const nvLogo = document.getElementById('admin-nova-logo');

    if (nvCor && nvCorHex) {
      nvCor.oninput = () => {
        nvCorHex.value = nvCor.value;
        atualizarPreviewNova();
      };
      nvCorHex.oninput = () => {
        if (/^#[0-9a-fA-F]{6}$/.test(nvCorHex.value)) {
          nvCor.value = nvCorHex.value;
        }
        atualizarPreviewNova();
      };
    }
    if (nvNome) nvNome.oninput = atualizarPreviewNova;
    if (nvLogo) nvLogo.oninput = atualizarPreviewNova;

    // Listeners da aba Saúde
    document.getElementById('admin-btn-ping').onclick = executarPingSupabase;
    document.getElementById('admin-btn-volume-banco').onclick = analisarVolumeBanco;
    document.getElementById('admin-btn-recalcular-storage').onclick = analisarArmazenamentoLocal;
    document.getElementById('admin-btn-limpar-orfaos').onclick = limparCachesOrfaos;
    document.getElementById('admin-btn-backup-storage').onclick = baixarBackupLocalStorage;
  }

  function alternarAba(aba) {
    const tabE = document.getElementById('admin-tab-emissoras');
    const tabEd = document.getElementById('admin-tab-editar');
    const tabM = document.getElementById('admin-tab-membros');
    const tabN = document.getElementById('admin-tab-nova');
    const tabS = document.getElementById('admin-tab-saude');
    const tabSu = document.getElementById('admin-tab-super');
    const painelE = document.getElementById('admin-painel-emissoras');
    const painelEd = document.getElementById('admin-painel-editar');
    const painelM = document.getElementById('admin-painel-membros');
    const painelN = document.getElementById('admin-painel-nova');
    const painelS = document.getElementById('admin-painel-saude');
    const painelSu = document.getElementById('admin-painel-super');

    [tabE, tabEd, tabM, tabN, tabS, tabSu].forEach(t => {
      if (t) {
        t.style.borderBottom = 'none';
        t.style.color = '#94a3b8';
      }
    });
    [painelE, painelEd, painelM, painelN, painelS, painelSu].forEach(p => {
      if (p) p.style.display = 'none';
    });

    if (aba === 'emissoras') {
      tabE.style.borderBottom = '2px solid #38bdf8';
      tabE.style.color = '#38bdf8';
      painelE.style.display = 'block';
      if (tabEd) tabEd.style.display = 'none';
      carregarListaEmissoras();
    } else if (aba === 'editar') {
      if (tabEd) {
        tabEd.style.display = 'inline-block';
        tabEd.style.borderBottom = '2px solid #38bdf8';
        tabEd.style.color = '#38bdf8';
      }
      painelEd.style.display = 'block';
    } else if (aba === 'membros') {
      tabM.style.borderBottom = '2px solid #38bdf8';
      tabM.style.color = '#38bdf8';
      painelM.style.display = 'block';
      carregarMembros();
    } else if (aba === 'nova') {
      tabN.style.borderBottom = '2px solid #10b981';
      tabN.style.color = '#10b981';
      painelN.style.display = 'block';
      atualizarPreviewNova();
    } else if (aba === 'saude') {
      tabS.style.borderBottom = '2px solid #a855f7';
      tabS.style.color = '#a855f7';
      painelS.style.display = 'block';
      carregarDiagnosticoSaude();
    } else if (aba === 'super') {
      if (tabSu) {
        tabSu.style.borderBottom = '2px solid #fbbf24';
        tabSu.style.color = '#fbbf24';
      }
      if (painelSu) painelSu.style.display = 'block';
      carregarSuperadmins();
    }
  }

  async function abrirModal() {
    const modal = document.getElementById('modal-admin-painel');
    if (!modal) return;
    modal.style.display = 'flex';
    await atualizarVisibilidadeBotao();
    await carregarListaEmissoras();
    document.getElementById('admin-subtitulo-emissora').textContent = 'Emissora atual: ' + obterEmissoraAtivaNome();
    alternarAba('emissoras');
  }

  function fecharModal() {
    const modal = document.getElementById('modal-admin-painel');
    if (modal) modal.style.display = 'none';
  }

  // ==========================================
  // PREVIEWS EM TEMPO REAL
  // ==========================================

  function atualizarPreviewEdicao() {
    const nome = document.getElementById('admin-editar-nome')?.value.trim() || 'NOME DA EMISSORA';
    const cor = document.getElementById('admin-editar-cor-hex')?.value.trim() || '#0066cc';
    const logoUrl = document.getElementById('admin-editar-logo')?.value.trim() || '';

    const badge = document.getElementById('admin-editar-preview-badge');
    const img = document.getElementById('admin-editar-preview-img');

    if (badge) {
      badge.textContent = nome.toUpperCase();
      badge.style.background = cor;
    }

    if (img) {
      if (logoUrl) {
        img.src = logoUrl;
        img.style.display = 'inline-block';
        img.onerror = () => { img.style.display = 'none'; };
      } else {
        img.style.display = 'none';
      }
    }
  }

  function atualizarPreviewNova() {
    const nome = document.getElementById('admin-nova-nome')?.value.trim() || 'NOVA EMISSORA';
    const cor = document.getElementById('admin-nova-cor-hex')?.value.trim() || '#0066cc';
    const logoUrl = document.getElementById('admin-nova-logo')?.value.trim() || '';

    const badge = document.getElementById('admin-nova-preview-badge');
    const img = document.getElementById('admin-nova-preview-img');

    if (badge) {
      badge.textContent = nome.toUpperCase();
      badge.style.background = cor;
    }

    if (img) {
      if (logoUrl) {
        img.src = logoUrl;
        img.style.display = 'inline-block';
        img.onerror = () => { img.style.display = 'none'; };
      } else {
        img.style.display = 'none';
      }
    }
  }

  // ==========================================
  // EDIÇÃO DE EMISSORA
  // ==========================================

  function abrirEdicaoEmissora(emissoraId) {
    const e = _emissorasLista.find(item => item.id === emissoraId);
    if (!e) return;

    _emissoraSelecionadaId = emissoraId;

    const idInput = document.getElementById('admin-editar-id');
    const nomeInput = document.getElementById('admin-editar-nome');
    const slugInput = document.getElementById('admin-editar-slug');
    const corInput = document.getElementById('admin-editar-cor');
    const corHexInput = document.getElementById('admin-editar-cor-hex');
    const logoInput = document.getElementById('admin-editar-logo');
    const msg = document.getElementById('admin-msg-editar');

    if (idInput) idInput.value = e.id;
    if (nomeInput) nomeInput.value = e.nome || '';
    if (slugInput) slugInput.value = e.slug || '';
    const cor = e.cor_primaria || '#0066cc';
    if (corInput) corInput.value = cor;
    if (corHexInput) corHexInput.value = cor;
    if (logoInput) logoInput.value = e.logo_url || '';
    if (msg) msg.textContent = '';

    atualizarPreviewEdicao();
    alternarAba('editar');
  }

  function cancelarEdicaoEmissora() {
    alternarAba('emissoras');
  }

  function validarCorELogoEmissora(cor, logoUrl) {
    if (cor && !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(cor)) {
      return `Cor inválida: "${cor}". Use o formato hexadecimal, por exemplo #0066cc.`;
    }
    if (logoUrl && !/^https?:\/\//i.test(logoUrl)) {
      return 'O endereço do logo precisa começar com https://.';
    }
    return null;
  }

  async function salvarEdicaoEmissora() {
    const id = document.getElementById('admin-editar-id')?.value;
    const nome = document.getElementById('admin-editar-nome')?.value.trim();
    const slug = document.getElementById('admin-editar-slug')?.value.trim();
    const cor = document.getElementById('admin-editar-cor-hex')?.value.trim() || '#0066cc';
    const logoUrl = document.getElementById('admin-editar-logo')?.value.trim() || null;
    const msg = document.getElementById('admin-msg-editar');

    if (!id || !nome) {
      if (msg) {
        msg.style.color = '#ef4444';
        msg.textContent = 'O nome da emissora é obrigatório.';
      }
      return;
    }

    // Mesmas regras da migration 026: avisa antes de ir ao banco.
    const erroCampos = validarCorELogoEmissora(cor, logoUrl);
    if (erroCampos) {
      if (msg) {
        msg.style.color = '#ef4444';
        msg.textContent = erroCampos;
      }
      return;
    }

    if (msg) {
      msg.style.color = '#94a3b8';
      msg.textContent = 'Salvando alterações...';
    }

    try {
      const { data, error } = await _supabase.rpc('fn_admin_atualizar_emissora', {
        p_emissora_id: id,
        p_nome: nome,
        p_slug: slug || null,
        p_cor: cor,
        p_logo_url: logoUrl
      });

      if (error) throw error;

      if (msg) {
        msg.style.color = '#10b981';
        msg.textContent = 'Identidade da emissora atualizada com sucesso!';
      }

      // Atualiza o objeto no cache local de emissoras
      const emissoraAtualizada = {
        id: id,
        nome: nome,
        slug: slug,
        cor_primaria: cor,
        logo_url: logoUrl
      };

      if (window.EmissoraContext) {
        if (typeof window.EmissoraContext.atualizarEmissoraNoCache === 'function') {
          window.EmissoraContext.atualizarEmissoraNoCache(emissoraAtualizada);
        }
        const ativaId = window.EmissoraContext.getEmissoraAtivaId();
        if (ativaId === id) {
          if (typeof window.atualizarBrandingEmissora === 'function') {
            window.atualizarBrandingEmissora(emissoraAtualizada);
          }
          if (typeof window.atualizarBrandingPecas === 'function') {
            window.atualizarBrandingPecas(emissoraAtualizada);
          }
          if (typeof window.atualizarBrandingGrade === 'function') {
            window.atualizarBrandingGrade(emissoraAtualizada);
          }
        }
      }

      await carregarListaEmissoras();
      setTimeout(() => alternarAba('emissoras'), 700);

    } catch (err) {
      if (msg) {
        msg.style.color = '#ef4444';
        msg.textContent = 'Erro ao salvar: ' + err.message;
      }
    }
  }

  // ==========================================
  // ABA 3: SAÚDE DO SISTEMA & DIAGNÓSTICO
  // ==========================================

  function carregarDiagnosticoSaude() {
    executarPingSupabase();
    analisarVolumeBanco();
    analisarArmazenamentoLocal();
  }

  async function executarPingSupabase() {
    const statusEl = document.getElementById('admin-saude-conexao-status');
    if (!statusEl) return;

    statusEl.innerHTML = '<span style="color: #38bdf8;">⏳ Testando conexão com Supabase...</span>';

    if (!_supabase) {
      statusEl.innerHTML = '<span style="color: #ef4444;">❌ Cliente Supabase não inicializado.</span>';
      return;
    }

    try {
      const t0 = performance.now();
      const { data, error } = await _supabase
        .from('emissoras')
        .select('id')
        .limit(1);
      const t1 = performance.now();
      const latencia = Math.round(t1 - t0);

      if (error) throw error;

      let corSemaforo = '#10b981'; // verde
      let classificacao = 'Excelente';
      if (latencia > 250 && latencia <= 600) {
        corSemaforo = '#f59e0b'; // amarelo
        classificacao = 'Moderada';
      } else if (latencia > 600) {
        corSemaforo = '#ef4444'; // vermelho
        classificacao = 'Lenta';
      }

      const usuarioEmail = _user?.email || 'Autenticado';
      const emissoraNome = obterEmissoraAtivaNome();
      const emissoraId = obterEmissoraAtivaId() || 'Nenhuma';

      statusEl.innerHTML = `
        <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
          <span style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: ${corSemaforo}; box-shadow: 0 0 6px ${corSemaforo};"></span>
          <span style="font-weight: 600; color: #f8fafc;">Conexão Online:</span>
          <span style="color: ${corSemaforo}; font-weight: 600;">${latencia} ms (${classificacao})</span>
        </div>
        <div style="color: #94a3b8; font-size: 0.76rem;">
          <div>• <strong>Operador:</strong> ${escapeHtml(usuarioEmail)}</div>
          <div>• <strong>Emissora Ativa:</strong> ${escapeHtml(emissoraNome)} <span style="font-family: monospace; font-size: 0.72rem; color: #64748b;">(${emissoraId})</span></div>
          <div>• <strong>Servidor:</strong> Supabase PostgreSQL (REST API OK)</div>
        </div>
      `;

    } catch (err) {
      statusEl.innerHTML = `
        <div style="color: #ef4444; font-weight: 600;">❌ Falha na conexão com Supabase:</div>
        <div style="color: #f87171; font-size: 0.75rem; margin-top: 2px;">${escapeHtml(err.message)}</div>
      `;
    }
  }

  async function analisarVolumeBanco() {
    const elPecas = document.getElementById('admin-metrica-pecas');
    const elProgramas = document.getElementById('admin-metrica-programas');
    const elPayload = document.getElementById('admin-metrica-payload');
    const elOrfaos = document.getElementById('admin-metrica-orfaos');
    const elDetalhes = document.getElementById('admin-saude-banco-detalhes');

    if (!elPecas || !elProgramas || !elPayload || !elOrfaos || !elDetalhes) return;

    const emissoraId = obterEmissoraAtivaId();
    if (!_supabase || !emissoraId) {
      elDetalhes.innerHTML = '<span style="color: #ef4444;">Selecione uma emissora ativa para analisar o banco.</span>';
      return;
    }

    elPecas.textContent = '...';
    elProgramas.textContent = '...';
    elPayload.textContent = '...';
    elOrfaos.textContent = '...';
    elDetalhes.innerHTML = '<span style="color: #38bdf8;">⏳ Consultando volume de registros e payload em nuvem...</span>';

    try {
      // 1. Contagem de Peças da Emissora
      const { count: countPecas, error: errPecas } = await _supabase
        .from('pecas')
        .select('id', { count: 'exact', head: true })
        .eq('emissora_id', emissoraId);

      // 2. Contagem de Programas da Emissora
      const { count: countProgramas, error: errProg } = await _supabase
        .from('programas')
        .select('id', { count: 'exact', head: true })
        .eq('emissora_id', emissoraId);

      // 3. Verificação de Peças Sem Vínculo (emissora_id IS NULL)
      const { count: countOrfaos, error: errOrfaos } = await _supabase
        .from('pecas')
        .select('id', { count: 'exact', head: true })
        .is('emissora_id', null);

      // 4. Estimativa do Payload em user_data
      let tamanhoUserDataKB = '0.0';
      let payloadStatus = 'Sem dados';
      let payloadCor = '#94a3b8';
      let atualizadoEmTxt = 'Nunca';

      const { data: userDataRows, error: errUser } = await _supabase
        .from('user_data')
        .select('updated_at, data')
        .eq('emissora_id', emissoraId)
        .limit(1);

      if (!errUser && userDataRows && userDataRows.length > 0) {
        const row = userDataRows[0];
        const jsonStr = JSON.stringify(row.data || {});
        const bytes = new TextEncoder().encode(jsonStr).length;
        const kb = (bytes / 1024).toFixed(1);
        tamanhoUserDataKB = kb;

        if (bytes > 500 * 1024) {
          payloadStatus = 'Pesado';
          payloadCor = '#ef4444';
        } else if (bytes > 200 * 1024) {
          payloadStatus = 'Moderado';
          payloadCor = '#f59e0b';
        } else {
          payloadStatus = 'Saudável';
          payloadCor = '#10b981';
        }

        if (row.updated_at) {
          atualizadoEmTxt = new Date(row.updated_at).toLocaleString('pt-BR');
        }
      }

      // Renderiza Métricas
      elPecas.textContent = errPecas ? 'Erro' : (countPecas ?? 0);
      elProgramas.textContent = errProg ? 'Erro' : (countProgramas ?? 0);

      elPayload.textContent = `${tamanhoUserDataKB} KB`;
      elPayload.style.color = payloadCor;

      const qtdOrfaos = countOrfaos ?? 0;
      elOrfaos.textContent = qtdOrfaos;
      if (qtdOrfaos > 0) {
        elOrfaos.style.color = '#ef4444';
      } else {
        elOrfaos.style.color = '#10b981';
      }

      // Mensagem explicativa
      let alertaOrfaos = '';
      if (qtdOrfaos > 0) {
        alertaOrfaos = `<div style="color: #ef4444; margin-top: 4px;">⚠️ <strong>Atenção:</strong> Existem ${qtdOrfaos} peças sem emissora vinculada no banco!</div>`;
      } else {
        alertaOrfaos = `<div style="color: #10b981; margin-top: 4px;">✅ Todas as peças estão devidamente vinculadas a emissoras.</div>`;
      }

      elDetalhes.innerHTML = `
        <div>• <strong>Estado do Roteiro em Nuvem:</strong> ${payloadStatus} (${tamanhoUserDataKB} KB) — Último sync: ${escapeHtml(atualizadoEmTxt)}</div>
        ${alertaOrfaos}
      `;

    } catch (err) {
      elDetalhes.innerHTML = `<span style="color: #ef4444;">Erro ao consultar volume do banco: ${escapeHtml(err.message)}</span>`;
    }
  }

  function analisarArmazenamentoLocal() {
    const usadoTxt = document.getElementById('admin-storage-usado-txt');
    const barra = document.getElementById('admin-storage-progresso-barra');
    const listaEl = document.getElementById('admin-storage-lista-chaves');
    if (!usadoTxt || !barra || !listaEl) return;

    let totalBytes = 0;
    const chaves = [];
    const limiteEstimadoBytes = 5 * 1024 * 1024; // 5 MB

    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        const val = localStorage.getItem(key) || '';
        const bytes = (key.length + val.length) * 2;
        totalBytes += bytes;

        const isLegado = key === 'roteiroApp' || key === 'gradeBase_legado';
        const isApp = key.startsWith('roteiroApp_') || key.startsWith('gradeEditor_') || key.startsWith('pecas_') || key.startsWith('programas_');

        chaves.push({
          chave: key,
          bytes: bytes,
          kb: (bytes / 1024).toFixed(1),
          isLegado,
          isApp
        });
      }

      chaves.sort((a, b) => b.bytes - a.bytes);

      const totalKB = (totalBytes / 1024).toFixed(1);
      const totalMB = (totalBytes / (1024 * 1024)).toFixed(2);
      const pct = Math.min(100, (totalBytes / limiteEstimadoBytes) * 100);
      const pctFormatado = pct.toFixed(1);

      usadoTxt.textContent = `Uso: ${totalMB} MB (${totalKB} KB) — ${pctFormatado}% da cota`;
      barra.style.width = `${pct}%`;

      if (pct < 60) {
        barra.style.background = '#10b981'; // verde
      } else if (pct < 85) {
        barra.style.background = '#f59e0b'; // amarelo
      } else {
        barra.style.background = '#ef4444'; // vermelho
      }

      if (chaves.length === 0) {
        listaEl.innerHTML = '<p style="padding: 10px; color: #94a3b8; margin: 0;">Nenhum dado salvo localmente.</p>';
        return;
      }

      listaEl.innerHTML = chaves.map(item => {
        let tag = '';
        if (item.isLegado) {
          tag = '<span style="background: #991b1b; color: #fee2e2; padding: 1px 5px; border-radius: 3px; font-size: 0.7rem; margin-left: 6px;">Órfão/Legado</span>';
        } else if (item.isApp) {
          tag = '<span style="background: #1e3a8a; color: #dbeafe; padding: 1px 5px; border-radius: 3px; font-size: 0.7rem; margin-left: 6px;">App Emissora</span>';
        }

        return `
          <div style="display: flex; justify-content: space-between; align-items: center; padding: 6px 10px; border-bottom: 1px solid #334155;">
            <div style="font-family: monospace; word-break: break-all; max-width: 75%;">
              ${escapeHtml(item.chave)} ${tag}
            </div>
            <div style="font-weight: 600; color: #cbd5e1; white-space: nowrap;">
              ${item.kb} KB
            </div>
          </div>
        `;
      }).join('');

    } catch (e) {
      usadoTxt.textContent = 'Erro ao ler armazenamento: ' + e.message;
    }
  }

  function limparCachesOrfaos() {
    const msg = document.getElementById('admin-msg-storage');
    let removidos = 0;
    let bytesLiberados = 0;

    const chavesParaRemover = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;

      if (key === 'roteiroApp' || key === 'gradeBase_legado') {
        chavesParaRemover.push(key);
      }
    }

    if (chavesParaRemover.length === 0) {
      if (msg) {
        msg.style.color = '#38bdf8';
        msg.textContent = 'Nenhum cache órfão ou legado encontrado. Armazenamento já está limpo!';
      }
      return;
    }

    if (!confirm(`Foram encontrados ${chavesParaRemover.length} cache(s) legados (${chavesParaRemover.join(', ')}). Deseja removê-los? Os dados das emissoras particionadas NÃO serão afetados.`)) {
      return;
    }

    chavesParaRemover.forEach(key => {
      const val = localStorage.getItem(key) || '';
      bytesLiberados += (key.length + val.length) * 2;
      localStorage.removeItem(key);
      removidos++;
    });

    analisarArmazenamentoLocal();

    if (msg) {
      msg.style.color = '#10b981';
      msg.textContent = `Sucesso! ${removidos} chave(s) legadas removidas. ${(bytesLiberados / 1024).toFixed(1)} KB liberados.`;
    }
  }

  function baixarBackupLocalStorage() {
    const dados = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) {
        dados[key] = localStorage.getItem(key);
      }
    }

    const jsonStr = JSON.stringify(dados, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dataHora = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = url;
    a.download = `backup_storage_${dataHora}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    const msg = document.getElementById('admin-msg-storage');
    if (msg) {
      msg.style.color = '#10b981';
      msg.textContent = 'Backup baixado com sucesso!';
    }
  }

  // ==========================================
  // ABA: LISTA DE EMISSORAS E MEMBROS
  // ==========================================

  async function carregarListaEmissoras() {
    const lista = document.getElementById('admin-lista-emissoras');
    const selectEquipe = document.getElementById('admin-select-emissora-equipe');
    if (!lista || !_supabase) return;
    lista.innerHTML = '<p style="padding:14px;color:#94a3b8;margin:0;">Buscando emissoras...</p>';
    try {
      const { data, error } = await _supabase.rpc('fn_admin_listar_emissoras');
      if (error) throw error;
      _emissorasLista = Array.isArray(data) ? data : [];
      if (!_emissoraSelecionadaId || !_emissorasLista.some(e => e.id === _emissoraSelecionadaId)) {
        const ativa = window.EmissoraContext?.getEmissoraAtivaId?.();
        _emissoraSelecionadaId = _emissorasLista.some(e => e.id === ativa) ? ativa : (_emissorasLista[0]?.id || null);
      }
      if (selectEquipe) {
        selectEquipe.innerHTML = _emissorasLista.length
          ? _emissorasLista.map(e => `<option value="${escapeHtml(e.id)}" ${e.id === _emissoraSelecionadaId ? 'selected' : ''}>${escapeHtml(e.nome)}</option>`).join('')
          : '<option value="">Nenhuma emissora vinculada</option>';
      }
      if (!_emissorasLista.length) {
        lista.innerHTML = '<p style="padding:14px;color:#94a3b8;margin:0;">Nenhuma emissora administrada foi encontrada para este usuário.</p>';
        return;
      }
      lista.innerHTML = _emissorasLista.map(e => {
        const cor = e.cor_primaria || '#0066cc';
        const logo = e.logo_url;
        const logoThumb = logo
          ? `<img src="${escapeHtml(logo)}" alt="Logo" style="height:22px;max-width:36px;object-fit:contain;border-radius:3px;background:rgba(255,255,255,0.08);padding:1px 3px;">`
          : '';

        return `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:11px 14px;border-bottom:1px solid #334155;gap:10px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:10px;">
            <span title="Cor: ${escapeHtml(cor)}" style="display:inline-block;width:14px;height:14px;border-radius:3px;background:${escapeHtml(cor)};border:1px solid rgba(255,255,255,0.2);flex-shrink:0;"></span>
            ${logoThumb}
            <div>
              <div style="font-weight:600;color:#f8fafc;display:flex;align-items:center;gap:6px;">
                ${escapeHtml(e.nome)}
              </div>
              <div style="font-size:.75rem;color:#94a3b8;">Slug: ${escapeHtml(e.slug || '—')} · Cor: <span style="font-family:monospace;color:${escapeHtml(cor)}">${escapeHtml(cor)}</span> · ${Number(e.total_membros || 0)} membro(s)</div>
            </div>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="admin-editar-emissora-btn" data-id="${escapeHtml(e.id)}" style="background:#1e293b;border:1px solid #38bdf8;color:#38bdf8;padding:5px 10px;border-radius:6px;cursor:pointer;font-size:0.78rem;font-weight:600;">🎨 Personalizar</button>
            <button class="admin-ver-equipe" data-id="${escapeHtml(e.id)}" style="background:#1e293b;border:1px solid #64748b;color:#cbd5e1;padding:5px 10px;border-radius:6px;cursor:pointer;font-size:0.78rem;">👥 Equipe</button>
          </div>
        </div>`;
      }).join('');

      lista.querySelectorAll('.admin-editar-emissora-btn').forEach(btn => {
        btn.onclick = () => abrirEdicaoEmissora(btn.dataset.id);
      });

      lista.querySelectorAll('.admin-ver-equipe').forEach(btn => {
        btn.onclick = () => {
          _emissoraSelecionadaId = btn.dataset.id;
          if (selectEquipe) selectEquipe.value = _emissoraSelecionadaId;
          alternarAba('membros');
        };
      });
    } catch (err) {
      lista.innerHTML = `<p style="padding:14px;color:#ef4444;margin:0;">Não foi possível listar emissoras: ${escapeHtml(err.message)}. Confirme a migration 016.</p>`;
    }
  }

  async function carregarMembros() {
    const corpo = document.getElementById('admin-corpo-lista-membros');
    const emissoraId = obterEmissoraAtivaId();
    if (!corpo) return;
    if (!_supabase) {
      corpo.innerHTML = '<p style="padding:14px;color:#ef4444;margin:0;">Cliente Supabase não inicializado. Recarregue e entre novamente.</p>';
      return;
    }
    if (!emissoraId) {
      corpo.innerHTML = '<p style="padding:14px;color:#94a3b8;margin:0;">Selecione uma emissora para carregar a equipe.</p>';
      return;
    }

    corpo.innerHTML = '<p style="padding: 12px; color: #94a3b8; margin: 0; font-size: 0.85rem;">Buscando membros...</p>';

    try {
      const { data, error } = await _supabase.rpc('fn_admin_listar_membros', {
        p_emissora_id: emissoraId
      });

      if (error) throw error;
      const membros = Array.isArray(data) ? data : [];

      if (membros.length === 0) {
        corpo.innerHTML = '<p style="padding: 12px; color: #94a3b8; margin: 0; font-size: 0.85rem;">Nenhum membro encontrado.</p>';
        return;
      }

      corpo.innerHTML = membros.map(m => `
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; border-bottom: 1px solid #334155;">
          <div>
            <div style="font-weight: 600; font-size: 0.85rem;">${escapeHtml(m.email)}</div>
            <div style="font-size: 0.75rem; color: #94a3b8; text-transform: uppercase;">Papel: <strong>${escapeHtml(m.papel)}</strong></div>
          </div>
          <button class="admin-remover-membro-btn" data-uid="${m.usuario_id}" style="background: none; border: 1px solid #ef4444; color: #ef4444; border-radius: 4px; padding: 3px 8px; font-size: 0.75rem; cursor: pointer;">Remover</button>
        </div>
      `).join('');

      corpo.querySelectorAll('.admin-remover-membro-btn').forEach(b => {
        b.onclick = () => removerMembro(b.dataset.uid);
      });

    } catch (err) {
      corpo.innerHTML = `<p style="padding: 12px; color: #ef4444; margin: 0; font-size: 0.85rem;">Erro: ${err.message}</p>`;
    }
  }

  async function salvarMembro() {
    const emailInput = document.getElementById('admin-email-membro');
    const papelInput = document.getElementById('admin-papel-membro');
    const msg = document.getElementById('admin-msg-membro');
    const emissoraId = obterEmissoraAtivaId();

    const email = emailInput.value.trim();
    const papel = papelInput.value;

    if (!email) {
      msg.style.color = '#ef4444';
      msg.textContent = 'Informe o e-mail.';
      return;
    }

    msg.style.color = '#94a3b8';
    msg.textContent = 'Salvando...';

    try {
      const { data, error } = await _supabase.rpc('fn_admin_salvar_membro', {
        p_emissora_id: emissoraId,
        p_email: email,
        p_papel: papel
      });

      if (error) throw error;
      if (data && data.ok === false) {
        msg.style.color = '#ef4444';
        msg.textContent = data.mensagem || 'Usuário não encontrado.';
        return;
      }

      msg.style.color = '#10b981';
      msg.textContent = 'Vínculo atualizado com sucesso!';
      emailInput.value = '';
      carregarMembros(emissoraId);
      carregarListaEmissoras();
    } catch (err) {
      msg.style.color = '#ef4444';
      msg.textContent = 'Erro: ' + err.message;
    }
  }

  async function removerMembro(usuarioId) {
    if (!confirm('Deseja realmente remover o acesso deste membro a esta emissora?')) return;

    const emissoraId = obterEmissoraAtivaId();
    try {
      const { error } = await _supabase.rpc('fn_admin_remover_membro', {
        p_emissora_id: emissoraId,
        p_usuario_id: usuarioId
      });

      if (error) throw error;
      carregarMembros(emissoraId);
      carregarListaEmissoras();
    } catch (err) {
      alert('Erro: ' + err.message);
    }
  }

  async function criarEmissora() {
    const nome = document.getElementById('admin-nova-nome').value.trim();
    const slug = document.getElementById('admin-nova-slug').value.trim();
    const cor = document.getElementById('admin-nova-cor-hex')?.value.trim() || document.getElementById('admin-nova-cor').value;
    const logoUrl = document.getElementById('admin-nova-logo')?.value.trim() || null;
    const msg = document.getElementById('admin-msg-nova');

    msg.style.color = '#94a3b8';
    msg.textContent = 'Criando emissora...';

    try {
      let emissoraCriadaId = null;

      // Tenta criar passando o p_logo_url (migration 017)
      try {
        const { data, error } = await _supabase.rpc('fn_admin_criar_emissora', {
          p_nome: nome,
          p_slug: slug || null,
          p_cor: cor,
          p_logo_url: logoUrl
        });
        if (error) throw error;
        emissoraCriadaId = data?.emissora_id;
      } catch (errRPC17) {
        // Fallback: se o banco ainda não aplicou a 017 com 4 params, chama a versão com 3 params
        const { data: data3, error: err3 } = await _supabase.rpc('fn_admin_criar_emissora', {
          p_nome: nome,
          p_slug: slug || null,
          p_cor: cor
        });
        if (err3) throw err3;
        emissoraCriadaId = data3?.emissora_id;

        // Se logo_url foi informado, atualiza em seguida via fn_admin_atualizar_emissora
        if (logoUrl && emissoraCriadaId) {
          const { error: errLogo } = await _supabase.rpc('fn_admin_atualizar_emissora', {
            p_emissora_id: emissoraCriadaId,
            p_nome: nome,
            p_slug: slug || null,
            p_cor: cor,
            p_logo_url: logoUrl
          });
          // A emissora já foi criada; só o logo falhou. Não aborta a criação,
          // mas não esconde o problema (antes o erro era descartado).
          if (errLogo) console.warn('[admin] emissora criada, mas o logo não foi salvo:', errLogo.message || errLogo);
        }
      }

      msg.style.color = '#10b981';
      msg.textContent = `Emissora "${nome}" criada com sucesso! Atualizando lista...`;
      if (emissoraCriadaId) _emissoraSelecionadaId = emissoraCriadaId;
      await carregarListaEmissoras();
      setTimeout(() => alternarAba('emissoras'), 600);

    } catch (err) {
      msg.style.color = '#ef4444';
      msg.textContent = 'Erro: ' + err.message;
    }
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  async function carregarSuperadmins() {
    const lista = document.getElementById('admin-lista-super');
    if (!lista || !_supabase) return;
    lista.innerHTML = '<p style="padding:14px;color:#94a3b8;margin:0;">Carregando superusuários...</p>';
    try {
      const { data, error } = await _supabase.rpc('fn_admin_listar_superadmins');
      if (error) throw error;
      const superadmins = Array.isArray(data) ? data : [];
      if (superadmins.length === 0) {
        lista.innerHTML = '<p style="padding:14px;color:#94a3b8;margin:0;">Nenhum superusuário encontrado.</p>';
        return;
      }
      lista.innerHTML = superadmins.map(s => {
        const ehProprio = _user && _user.email && _user.email.toLowerCase() === (s.email || '').toLowerCase();
        return `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid #334155;gap:10px;flex-wrap:wrap;">
          <div>
            <div style="font-weight:600;color:#f8fafc;display:flex;align-items:center;gap:6px;">
              <span>👑</span> <span>${escapeHtml(s.email)}</span>
              ${ehProprio ? '<span style="font-size:0.7rem;background:#0284c7;color:#fff;padding:1px 6px;border-radius:4px;">Você</span>' : ''}
            </div>
            <div style="font-size:0.75rem;color:#94a3b8;">Cadastrado em: ${s.created_at ? new Date(s.created_at).toLocaleDateString('pt-BR') : '—'}</div>
          </div>
          <div>
            ${!ehProprio ? `<button class="admin-remover-super-btn" data-email="${escapeHtml(s.email)}" style="background:#7f1d1d;border:none;color:#fecaca;padding:5px 10px;border-radius:6px;cursor:pointer;font-size:0.78rem;">Remover</button>` : ''}
          </div>
        </div>`;
      }).join('');

      lista.querySelectorAll('.admin-remover-super-btn').forEach(btn => {
        btn.onclick = () => removerSuperadmin(btn.dataset.email);
      });
    } catch (err) {
      lista.innerHTML = `<p style="padding:14px;color:#ef4444;margin:0;">Erro ao listar: ${escapeHtml(err.message)}</p>`;
    }
  }

  async function salvarSuperadmin() {
    const input = document.getElementById('admin-email-super');
    const status = document.getElementById('admin-status-super');
    if (!input || !status || !_supabase) return;
    const email = input.value.trim();
    if (!email) {
      status.style.color = '#ef4444';
      status.textContent = 'Informe o e-mail do usuário.';
      return;
    }
    status.style.color = '#38bdf8';
    status.textContent = 'Promovendo usuário...';
    try {
      const { data, error } = await _supabase.rpc('fn_admin_adicionar_superadmin', { p_email: email });
      if (error) throw error;
      if (!data || !data.ok) {
        status.style.color = '#ef4444';
        status.textContent = data?.mensagem || 'Não foi possível promover o usuário.';
        return;
      }
      status.style.color = '#10b981';
      status.textContent = `Usuário ${email} promovido a Superusuário (${data.total_emissoras_vinculadas} emissoras vinculadas)!`;
      input.value = '';
      carregarSuperadmins();
      carregarListaEmissoras();
      if (window.EmissoraContext && typeof window.EmissoraContext.carregarEmissoras === 'function') {
        window.EmissoraContext.carregarEmissoras(_supabase, _user?.id);
      }
    } catch (err) {
      status.style.color = '#ef4444';
      status.textContent = 'Erro ao promover: ' + err.message;
    }
  }

  async function removerSuperadmin(email) {
    if (!confirm(`Deseja revogar o privilégio de Superusuário de ${email}?`)) return;
    try {
      const { data, error } = await _supabase.rpc('fn_admin_remover_superadmin', { p_email: email });
      if (error) throw error;
      if (data && data.ok) {
        carregarSuperadmins();
      }
    } catch (err) {
      alert('Erro ao remover: ' + err.message);
    }
  }

  return {
    init: function (supabaseClient, currentUser) {
      _supabase = supabaseClient;
      _user = currentUser;
      renderModal();
      atualizarVisibilidadeBotao();
    },
    atualizarBotao: atualizarVisibilidadeBotao,
    abrir: abrirModal,
    fechar: fecharModal
  };
});
