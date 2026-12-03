// src/core/gradeCompartilhadaCore.js
// Grade Semanal ÚNICA por emissora (migration 027).
//
// Antes a grade ficava em user_data (uma por operador) e os blocos ricos
// (codes, tempos, episódios) e o histórico de semanas só no navegador de
// quem montou. Agora cada semana é uma linha de grade_semanal
// (emissora_id + semana_inicio) e as filas/cursores ficam em
// grade_estado_emissora, ambas protegidas por RLS por emissora.
//
// Concorrência: cada semana tem `versao`. Quem salva envia a versão que
// carregou; se outro operador salvou antes, o banco recusa com
// "conflito_versao" e a tela pergunta se deve sobrescrever.
//
// Compatível com banco sem a migration 027: as funções devolvem
// { indisponivel: true } e o Editor segue gravando só em user_data.

(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  if (root) root.GradeCompartilhadaCore = lib;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  const TABELA_SEMANAS = 'grade_semanal';
  const TABELA_ESTADO = 'grade_estado_emissora';
  const SEMANAS_PASSADAS = 8;   // quantas semanas anteriores à atual são baixadas
  const LIMITE_SEMANAS = 30;

  function textoErro(err) {
    if (!err) return '';
    return [err.message, err.details, err.hint, err.code].filter(Boolean).join(' ');
  }

  function tabelaAusente(err) {
    if (!err) return false;
    const t = textoErro(err);
    return err.code === '42P01' || err.code === 'PGRST205' ||
      /(grade_semanal|grade_estado_emissora)/i.test(t) && /(does not exist|schema cache|not find)/i.test(t);
  }

  function ehConflitoVersao(err) {
    return !!err && /conflito_versao/i.test(textoErro(err));
  }

  function paraErro(err) {
    const e = new Error(err.message || err.details || err.code || 'erro no servidor');
    e.supabase = err;
    return e;
  }

  function semanaTemDias(blocos) {
    if (!blocos || typeof blocos !== 'object') return false;
    for (let d = 0; d <= 6; d++) if (Array.isArray(blocos[d]) && blocos[d].length) return true;
    return false;
  }

  function dataISO(d) {
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  function inicioJanela(hoje) {
    const d = hoje instanceof Date ? new Date(hoje.getTime()) : new Date();
    d.setDate(d.getDate() - 7 * (SEMANAS_PASSADAS + 1));
    return dataISO(d);
  }

  async function carregarSemanas(client, emissoraId, opcoes = {}) {
    if (!client || !emissoraId) return { ok: false, indisponivel: true, linhas: [] };
    const desde = opcoes.desde || inicioJanela(opcoes.hoje);
    const r = await client.from(TABELA_SEMANAS)
      .select('semana_inicio, blocos, publicada, versao, atualizado_em, atualizado_por_email')
      .eq('emissora_id', emissoraId)
      .gte('semana_inicio', desde)
      .order('semana_inicio', { ascending: false })
      .limit(LIMITE_SEMANAS);
    if (r && r.error) {
      if (tabelaAusente(r.error)) return { ok: false, indisponivel: true, linhas: [] };
      return { ok: false, erro: paraErro(r.error), linhas: [] };
    }
    return { ok: true, linhas: (r && r.data) || [] };
  }

  /**
   * Coloca as semanas da nuvem no objeto local (mesma chave do localStorage).
   * A nuvem vence, exceto quando a semana local tem gravação pendente
   * (salva neste navegador mas recusada pela nuvem): aí o trabalho local fica.
   */
  function mesclarSemanasNoSaved(saved, linhas) {
    const alvo = saved || {};
    if (!alvo.gradesPorSemana) alvo.gradesPorSemana = {};
    if (!alvo.gradesPorSemanaMeta) alvo.gradesPorSemanaMeta = {};
    if (!alvo.gradesPublicadasPorSemana) alvo.gradesPublicadasPorSemana = {};
    const resumo = { aplicadas: 0, mantidasLocais: [] };

    (linhas || []).forEach(linha => {
      const chave = linha && linha.semana_inicio ? String(linha.semana_inicio).slice(0, 10) : null;
      if (!chave || !semanaTemDias(linha.blocos)) return;
      const meta = alvo.gradesPorSemanaMeta[chave] || {};
      if (meta.pendente && semanaTemDias(alvo.gradesPorSemana[chave])) {
        meta.versaoRemota = Number(linha.versao) || 0;
        alvo.gradesPorSemanaMeta[chave] = meta;
        resumo.mantidasLocais.push(chave);
        return;
      }
      alvo.gradesPorSemana[chave] = linha.blocos;
      alvo.gradesPorSemanaMeta[chave] = {
        versao: Number(linha.versao) || 0,
        atualizadoEm: linha.atualizado_em || null,
        atualizadoPorEmail: linha.atualizado_por_email || null,
        pendente: false,
      };
      if (linha.publicada && typeof linha.publicada === 'object') {
        alvo.gradesPublicadasPorSemana[chave] = { info: linha.publicada, blocks: linha.blocos };
      } else {
        delete alvo.gradesPublicadasPorSemana[chave];
      }
      resumo.aplicadas++;
    });

    // A publicação mais recente da emissora passa a ser a referência do
    // aviso "grade atualizada, sincronize o roteiro", mesmo que tenha sido
    // feita por outro operador.
    let maisRecente = null;
    Object.keys(alvo.gradesPublicadasPorSemana).forEach(chave => {
      const item = alvo.gradesPublicadasPorSemana[chave];
      const versao = item && item.info ? Number(item.info.versao) || 0 : 0;
      if (versao && (!maisRecente || versao > maisRecente.versao)) maisRecente = { versao, item };
    });
    const versaoLocal = alvo.gradePublicadaInfo ? Number(alvo.gradePublicadaInfo.versao) || 0 : 0;
    if (maisRecente && maisRecente.versao > versaoLocal) {
      alvo.gradePublicadaInfo = maisRecente.item.info;
      alvo.gradePublicadaBlocksByDay = maisRecente.item.blocks;
    }
    return resumo;
  }

  async function lerVersaoRemota(client, emissoraId, semanaInicio) {
    const r = await client.from(TABELA_SEMANAS)
      .select('versao, atualizado_em, atualizado_por_email')
      .eq('emissora_id', emissoraId)
      .eq('semana_inicio', semanaInicio)
      .maybeSingle();
    if (r && r.error) return null;
    return (r && r.data) || null;
  }

  /**
   * Grava uma semana. `versaoBase` é a versão que este navegador carregou
   * (0 para semana nova). Devolve { ok, versao } ou { conflito } ou
   * { indisponivel } ou { erro }.
   */
  async function salvarSemana(client, params = {}) {
    const { emissoraId, semanaInicio, blocos, publicada = null, versaoBase = 0, email = null } = params;
    if (!client || !emissoraId || !semanaInicio) return { ok: false, indisponivel: true };
    const r = await client.from(TABELA_SEMANAS)
      .upsert({
        emissora_id: emissoraId,
        semana_inicio: semanaInicio,
        blocos: blocos || {},
        publicada,
        versao: Number(versaoBase) || 0,
        atualizado_por_email: email,
      }, { onConflict: 'emissora_id,semana_inicio' })
      .select('versao, atualizado_em')
      .single();
    if (r && r.error) {
      if (tabelaAusente(r.error)) return { ok: false, indisponivel: true };
      if (ehConflitoVersao(r.error)) {
        const remoto = await lerVersaoRemota(client, emissoraId, semanaInicio);
        return {
          ok: false,
          conflito: {
            versao: remoto ? Number(remoto.versao) || 0 : null,
            atualizadoEm: remoto ? remoto.atualizado_em : null,
            atualizadoPorEmail: remoto ? remoto.atualizado_por_email : null,
          },
        };
      }
      return { ok: false, erro: paraErro(r.error) };
    }
    return { ok: true, versao: Number(r && r.data && r.data.versao) || 1, atualizadoEm: r && r.data ? r.data.atualizado_em : null };
  }

  async function carregarEstado(client, emissoraId) {
    if (!client || !emissoraId) return { ok: false, indisponivel: true };
    const r = await client.from(TABELA_ESTADO)
      .select('recorrencia, atualizado_em')
      .eq('emissora_id', emissoraId)
      .maybeSingle();
    if (r && r.error) {
      if (tabelaAusente(r.error)) return { ok: false, indisponivel: true };
      return { ok: false, erro: paraErro(r.error) };
    }
    return { ok: true, recorrencia: r && r.data ? r.data.recorrencia : null };
  }

  async function salvarEstado(client, emissoraId, recorrencia, email = null) {
    if (!client || !emissoraId) return { ok: false, indisponivel: true };
    const r = await client.from(TABELA_ESTADO)
      .upsert({ emissora_id: emissoraId, recorrencia: recorrencia || {}, atualizado_por_email: email },
        { onConflict: 'emissora_id' });
    if (r && r.error) {
      if (tabelaAusente(r.error)) return { ok: false, indisponivel: true };
      return { ok: false, erro: paraErro(r.error) };
    }
    return { ok: true };
  }

  return {
    TABELA_SEMANAS,
    TABELA_ESTADO,
    tabelaAusente,
    ehConflitoVersao,
    inicioJanela,
    carregarSemanas,
    mesclarSemanasNoSaved,
    salvarSemana,
    carregarEstado,
    salvarEstado,
  };
});
