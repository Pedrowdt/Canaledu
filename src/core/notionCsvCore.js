/**
 * notionCsvCore — leitura do CSV de programas exportado do Notion (ou de
 * planilhas no mesmo formato) para o Roteiro.
 *
 * Por que existe: o importador antigo lia as colunas pela POSIÇÃO
 * (1ª = CODE, 2ª = descrição, 3ª = tempo). Bastava alguém criar ou mover
 * uma coluna no Notion — por exemplo uma caixa de seleção "Ao Vivo", que o
 * Notion exporta como "Yes"/"No" — para a descrição virar "No", o título
 * cair no lugar do tempo e o programa entrar com 00:01:00. Linhas com
 * duração vazia sumiam sem aviso, e descrições com quebra de linha
 * partiam o registro em dois. Pior: o banco de programas era sobrescrito
 * com esses dados ruins.
 *
 * Este módulo é puro (sem DOM/estado) e funciona no navegador
 * (window.NotionCsvCore) e no Node (require/import nos testes).
 */
(function (root, factory) {
  const api = factory();
  if (root) root.NotionCsvCore = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TEMPO_PADRAO = '00:01:00';

  // Nomes aceitos para cada coluna (comparados sem acento, maiúsculos,
  // sem espaços/pontuação nas pontas).
  const ALIASES = {
    code: ['CODE', 'CODIGO', 'COD', 'CODIGO MAM', 'MAM'],
    descricao: ['TITLE', 'TITULO', 'DESCRICAO', 'DESCRIPTION', 'DESC', 'PROGRAMA', 'NOME', 'NAME', 'EPISODIO'],
    tempo: ['DURATION', 'DURACAO', 'TEMPO', 'TIME', 'DUR'],
    type: ['TYPE', 'TIPO'],
  };

  // Valores típicos de colunas de caixa de seleção do Notion / planilhas.
  const VALORES_BOOLEANOS = new Set(['YES', 'NO', 'SIM', 'NAO', 'TRUE', 'FALSE', 'VERDADEIRO', 'FALSO', 'X', '✓', '✔', '☐', '☑']);

  function normalizarRotulo(s) {
    return String(s == null ? '' : s)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/^[\s"'\uFEFF]+|[\s"':]+$/g, '')
      .replace(/\s+/g, ' ')
      .toUpperCase();
  }

  function unquote(s) {
    if (s == null) return '';
    return String(s).trim().replace(/^"([\s\S]*)"$/, '$1').trim();
  }

  /** Divide o texto em registros respeitando aspas: uma quebra de linha
   *  dentro de um campo entre aspas NÃO encerra o registro. */
  function dividirRegistros(texto) {
    const registros = [];
    let atual = '';
    let emAspas = false;
    const t = String(texto || '');
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (ch === '"') {
        if (emAspas && t[i + 1] === '"') { atual += '""'; i++; continue; }
        emAspas = !emAspas;
        atual += ch;
      } else if ((ch === '\n' || ch === '\r') && !emAspas) {
        if (ch === '\r' && t[i + 1] === '\n') i++;
        registros.push(atual);
        atual = '';
      } else if ((ch === '\n' || ch === '\r') && emAspas) {
        if (ch === '\r' && t[i + 1] === '\n') i++;
        atual += ' ';
      } else {
        atual += ch;
      }
    }
    if (atual !== '') registros.push(atual);
    return registros;
  }

  /** Divide um registro em campos respeitando aspas. */
  function dividirCampos(linha, sep) {
    const out = [];
    let cur = '';
    let emAspas = false;
    for (let i = 0; i < linha.length; i++) {
      const ch = linha[i];
      if (ch === '"') {
        if (emAspas && linha[i + 1] === '"') { cur += '"'; i++; }
        else emAspas = !emAspas;
      } else if (ch === sep && !emAspas) {
        out.push(cur); cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  /** Converte a duração para HH:MM:SS. Aceita HH:MM:SS, H:MM:SS, MM:SS,
   *  descarta frames (":FF", ";FF", ".FF", ",FF") e o formato de
   *  exportação "0000:29.00" (minutos:segundos.frames). Devolve null se
   *  não der para interpretar. */
  function normalizarDuracao(valor) {
    let v = unquote(valor);
    if (!v) return null;
    let h = 0, m = 0, s = 0;
    let mt;
    if ((mt = v.match(/^(\d{1,2}):(\d{2}):(\d{2})(?:[:;.,]\d{1,3})?$/))) {
      h = +mt[1]; m = +mt[2]; s = +mt[3];
    } else if ((mt = v.match(/^(\d{1,4}):(\d{2})(?:[;.,]\d{1,3})?$/))) {
      m = +mt[1]; s = +mt[2];
    } else {
      return null;
    }
    if (s > 59 || (h > 0 && m > 59)) return null;
    let total = h * 3600 + m * 60 + s;
    if (total <= 0) return null;
    const hh = Math.floor(total / 3600); total -= hh * 3600;
    const mm = Math.floor(total / 60);
    const ss = total - mm * 60;
    const p = n => String(n).padStart(2, '0');
    return `${p(hh)}:${p(mm)}:${p(ss)}`;
  }

  function descricaoValida(d) {
    if (!d) return false;
    const n = normalizarRotulo(d);
    if (!n) return false;
    if (VALORES_BOOLEANOS.has(n)) return false;
    if (normalizarDuracao(d)) return false; // um tempo no lugar do título
    return true;
  }

  /** Descobre em que coluna está cada campo pelo nome do cabeçalho. */
  function mapearCabecalho(campos) {
    const rotulos = campos.map(normalizarRotulo);
    const mapa = {};
    Object.keys(ALIASES).forEach(chave => {
      const idx = rotulos.findIndex(r => ALIASES[chave].includes(r));
      mapa[chave] = idx;
    });
    // Compatibilidade: arquivo antigo cujo cabeçalho começa com CODE mas usa
    // outros nomes nas colunas seguintes — mantém a leitura por posição só
    // para o que não foi encontrado pelo nome, e só se a posição estiver livre.
    const usados = new Set(Object.values(mapa).filter(i => i >= 0));
    if (mapa.code < 0 && rotulos[0] && rotulos[0].startsWith('CODE')) { mapa.code = 0; usados.add(0); }
    if (mapa.descricao < 0 && campos.length > 1 && !usados.has(1)) { mapa.descricao = 1; usados.add(1); mapa._descricaoPorPosicao = true; }
    if (mapa.tempo < 0 && campos.length > 2 && !usados.has(2)) { mapa.tempo = 2; usados.add(2); mapa._tempoPorPosicao = true; }
    return mapa;
  }

  /** Diz se a linha de cabeçalho é de um CSV de programas (tem coluna CODE
   *  em qualquer posição). */
  function ehCabecalhoDeProgramas(linhaCabecalho, sep) {
    const campos = dividirCampos(String(linhaCabecalho || ''), sep || ',');
    return campos.some(c => ALIASES.code.includes(normalizarRotulo(c)));
  }

  /**
   * Lê o CSV e devolve os programas prontos para o roteiro, sem tocar em
   * estado nenhum.
   * @param {string} texto  CSV a partir da linha de cabeçalho
   * @param {string} sep    separador (',', ';' ou '\t')
   * @param {{ bancoProgramas?: Array, sanitizar?: Function }} opts
   * @returns {{
   *   programas: Array,           // na ordem do arquivo, para o roteiro
   *   paraBanco: Array,           // só os que vieram completos e válidos
   *   semTempo: Array,            // [{code, descricao}] sem duração utilizável (entraram com 00:01:00)
   *   tempoDoBanco: Array,        // codes cujo tempo veio do cadastro
   *   descricaoDoBanco: Array,    // codes cuja descrição veio do cadastro
   *   semDescricao: Array,        // codes sem descrição nem no arquivo nem no cadastro (ignorados)
   *   mapa: object, erro?: string
   * }}
   */
  function lerCsvProgramas(texto, sep, opts) {
    sep = sep || ',';
    opts = opts || {};
    const sanitizar = typeof opts.sanitizar === 'function' ? opts.sanitizar : (s => s);
    const banco = new Map();
    (opts.bancoProgramas || []).forEach(p => { if (p && p.code != null) banco.set(String(p.code).trim(), p); });

    const vazio = { programas: [], paraBanco: [], semTempo: [], tempoDoBanco: [], descricaoDoBanco: [], semDescricao: [], mapa: {} };
    const registros = dividirRegistros(String(texto || '').replace(/^\uFEFF/, ''));
    let iCab = registros.findIndex(r => r.replace(/[,"\t;\s]/g, '').length > 0);
    if (iCab < 0) return Object.assign(vazio, { erro: 'Arquivo vazio' });

    const mapa = mapearCabecalho(dividirCampos(registros[iCab], sep));
    if (mapa.code < 0) return Object.assign(vazio, { mapa, erro: 'Coluna CODE não encontrada no cabeçalho' });

    const out = Object.assign({}, vazio, { mapa });
    const pega = (campos, idx) => (idx >= 0 ? unquote(campos[idx]) : '');

    for (let i = iCab + 1; i < registros.length; i++) {
      const linha = registros[i];
      if (!linha || !linha.replace(/[,"\t;\s]/g, '')) continue;
      const campos = dividirCampos(linha, sep);
      const code = pega(campos, mapa.code);
      if (!code) continue;
      const doBanco = banco.get(code);

      let descricao = sanitizar(pega(campos, mapa.descricao).replace(/\s+/g, ' '));
      const descArquivoOk = descricaoValida(descricao);
      if (!descArquivoOk) {
        if (doBanco && descricaoValida(doBanco.descricao)) {
          descricao = doBanco.descricao;
          out.descricaoDoBanco.push(code);
        } else {
          out.semDescricao.push(code);
          continue;
        }
      }

      let tempo = normalizarDuracao(pega(campos, mapa.tempo));
      const tempoArquivoOk = !!tempo;
      if (!tempoArquivoOk) {
        const tBanco = doBanco ? normalizarDuracao(doBanco.tempo) : null;
        if (tBanco) {
          tempo = tBanco;
          out.tempoDoBanco.push(code);
        } else {
          tempo = TEMPO_PADRAO;
          out.semTempo.push({ code, descricao });
        }
      }

      const prog = { code, descricao, tempo, midia: '0OMN', type: 'RPRO' };
      out.programas.push(prog);
      if (descArquivoOk && tempoArquivoOk) out.paraBanco.push(Object.assign({}, prog));
    }
    return out;
  }

  return {
    TEMPO_PADRAO,
    dividirRegistros,
    dividirCampos,
    normalizarDuracao,
    descricaoValida,
    mapearCabecalho,
    ehCabecalhoDeProgramas,
    lerCsvProgramas,
  };
});
