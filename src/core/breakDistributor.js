// =====================================================
// DISTRIBUIÇÃO INTELIGENTE DE BREAKS, CHAMADAS E INTERPROGRAMAS
// GNU GPL v3 · Canal Educação / MEC · 2026
// =====================================================
(function (global) {
  'use strict';

  function timeToSec(t) {
    const T = (typeof globalThis !== 'undefined' && globalThis.TempoCore) || null;
    if (T && typeof T.duracaoParaSeg === 'function') return T.duracaoParaSeg(t);
    // Reserva idêntica a src/core/tempoCore.js#duracaoParaSeg (ver tempoCoreUnico.test.mjs).
    if (t === null || t === undefined || t === '') return 0;
    const parts = String(t).trim().split(/[:;]/).slice(0, 3).map(p => (String(p).trim() === '' ? NaN : Number(p)));
    if (parts.length < 2 || parts.some(p => !Number.isFinite(p))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return parts[0] * 60 + parts[1];
  }

  function secToTime(s) {
    if (s == null || isNaN(s) || s < 0) return '00:00:00';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    return [h, m, sec].map(n => String(n).padStart(2, '0')).join(':');
  }

  
  const PROGRAM_TYPES = new Set(["PGM", "RPRO", "GPRO", "IPRO"]);
  const CHAMADA_TYPES = new Set(["ECHM", "ECHE", "GCHM", "CH", "CHAMADA_QUENTE", "CHAMADA"]);
  const INTERPROGRAMA_TYPES = new Set([
    "EINT", "EINS", "GGV", "GINS", "PROMO", "INTERPRO", "INTERPROGRAMA", "PROGRAMAETE", "PROGRAMETE"
  ]);
  const VINHETA_TYPES = new Set(["EVNH", "GVNH", "VH", "VINHETA"]);
  const COMERCIAL_TYPES = new Set(["ECOM", "RCOM", "RPOL"]);

  function isProgramType(type) {
    return PROGRAM_TYPES.has(String(type || "").toUpperCase());
  }

  function isChamadaType(type) {
    return CHAMADA_TYPES.has(String(type || "").toUpperCase());
  }

  function isInterprogramaType(type) {
    return INTERPROGRAMA_TYPES.has(String(type || "").toUpperCase());
  }

  function isVinhetaType(type) {
    return VINHETA_TYPES.has(String(type || "").toUpperCase());
  }

  function isComercialType(type) {
    return COMERCIAL_TYPES.has(String(type || "").toUpperCase());
  }

  function isBreakOrPieceType(type) {
    return isChamadaType(type) || isInterprogramaType(type) || isVinhetaType(type) || isComercialType(type);
  }

  function normalizeKey(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();
  }

  function extractTheme(p) {
    if (!p) return '';
    if (p.programaRelacionado) return normalizeKey(p.programaRelacionado);
    if (p.programa_relacionado) return normalizeKey(p.programa_relacionado);
    const desc = normalizeKey(p.descricao || '');
    return desc
      .replace(/^(PGM|VH\s+A\s+SEGUIR|VH\s+VC\s+ESTA\s+ASSISTINDO|CHAMADA|INTERPROGRAMA|VT)\s*/i, '')
      .replace(/\s*-\s*(T\s*\d+|EP\s*\d+|BL\s*\d+).*$/i, '')
      .trim();
  }

  function isValidadeExpired(val) {
    if (!val) return false;
    const match = String(val).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!match) return false;
    const [, d, m, y] = match;
    const exp = new Date(Number(y), Number(m) - 1, Number(d), 23, 59, 59);
    return exp.getTime() < Date.now();
  }

  function calcGcd(a, b) {
    while (b) {
      const t = b;
      b = a % b;
      a = t;
    }
    return a;
  }

  function findCombinationForDuration(pecas, targetSec, maxItems = 4) {
    if (!pecas || !pecas.length || targetSec <= 0) return null;

    // Agrupa peças válidas por duração em segundos
    const byDur = new Map();
    for (let i = 0; i < pecas.length; i++) {
      const s = timeToSec(pecas[i].tempo);
      if (s > 0 && s <= targetSec) {
        let list = byDur.get(s);
        if (!list) {
          list = [];
          byDur.set(s, list);
        }
        list.push(pecas[i]);
      }
    }

    if (byDur.size === 0) return null;

    // Ordena durações únicas em ordem decrescente para favorecer peças maiores e permitir poda forte
    const uniqueDurs = Array.from(byDur.keys()).sort((a, b) => b - a);

    // Verificação matemática de MDC: se targetSec não é divisível pelo MDC de todas as durações,
    // nenhuma soma de peças pode atingir targetSec (retorno instantâneo)
    let g = uniqueDurs[0];
    for (let i = 1; i < uniqueDurs.length; i++) {
      g = calcGcd(g, uniqueDurs[i]);
      if (g === 1) break;
    }
    if (targetSec % g !== 0) return null;

    // Ordena peças dentro de cada duração pelo score decrescente e limita a maxItems (poda de acervo)
    for (const [dur, list] of byDur.entries()) {
      if (list.length > 1) {
        list.sort((a, b) => {
          const scA = a._score != null ? a._score : (a.peso != null ? Number(a.peso) : 5);
          const scB = b._score != null ? b._score : (b.peso != null ? Number(b.peso) : 5);
          if (scA !== scB) return scB - scA;
          const codeA = String(a.code || '');
          const codeB = String(b.code || '');
          return codeA < codeB ? 1 : (codeA > codeB ? -1 : 0);
        });
      }
      if (list.length > maxItems) {
        list.length = maxItems;
      }
    }

    // Se existe uma peça única com a duração exata, retorna imediatamente a de maior score
    if (byDur.has(targetSec)) {
      return [byDur.get(targetSec)[0]];
    }
    if (maxItems <= 1) return null;

    let bestDurs = null;
    let bestComboScore = -Infinity;
    let steps = 0;
    const MAX_STEPS = 5000;

    function getComboScore(durs) {
      let sum = 0;
      const counts = new Map();
      for (const d of durs) {
        const used = counts.get(d) || 0;
        const item = byDur.get(d)[used];
        if (item) {
          const sc = item._score != null ? item._score : (item.peso != null ? Number(item.peso) : 5);
          sum += sc;
        }
        counts.set(d, used + 1);
      }
      return sum;
    }

    function search(startIndex, currentCombo, currentSum) {
      if (++steps > MAX_STEPS) return;

      if (currentSum === targetSec) {
        const sc = getComboScore(currentCombo);
        if (sc > bestComboScore) {
          bestComboScore = sc;
          bestDurs = [...currentCombo];
        }
        return;
      }

      const remainingSlots = maxItems - currentCombo.length;
      if (remainingSlots <= 0) return;

      // Poda: mesmo usando a maior duração disponível para todos os slots restantes, não alcança targetSec
      const maxPossible = currentSum + remainingSlots * uniqueDurs[startIndex];
      if (maxPossible < targetSec) return;

      for (let i = startIndex; i < uniqueDurs.length; i++) {
        const dur = uniqueDurs[i];

        // Poda decrescente: se mesmo preenchendo todos os slots restantes com dur não alcança targetSec,
        // nenhum dos próximos (que são menores ou iguais) alcançará.
        if (currentSum + remainingSlots * dur < targetSec) break;

        if (currentSum + dur <= targetSec) {
          // Conta quantas vezes dur já foi usado no combo
          let usedCount = 0;
          for (let j = 0; j < currentCombo.length; j++) {
            if (currentCombo[j] === dur) usedCount++;
          }

          if (usedCount < byDur.get(dur).length) {
            currentCombo.push(dur);
            search(i, currentCombo, currentSum + dur);
            currentCombo.pop();
          }
        }
      }
    }

    search(0, [], 0);

    if (!bestDurs) return null;

    // Reconstrói as peças reais distintas a partir das durações encontradas
    const result = [];
    const durUsageCount = new Map();
    for (const d of bestDurs) {
      const used = durUsageCount.get(d) || 0;
      const peca = byDur.get(d)[used];
      durUsageCount.set(d, used + 1);
      result.push(peca);
    }

    return result;
  }

  function normalizeDia(d) {
    return String(d || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  }

  const DIAS_SEMANA_ABREV = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];

  function isPecaDoDia(p, dow) {
    if (dow == null) return true;
    const dias = p?.dias || [];
    if (!dias.length) return true;
    return dias.map(normalizeDia).includes(DIAS_SEMANA_ABREV[dow]);
  }

  const PESOS_FINALIDADE = {
    estreia: 10,
    promocional: 7,
    comercial: 6,
    vinhetas: 5,
    calhau: 5
  };

  function parseDateToYMD(str) {
    if (!str) return null;
    const s = String(str).trim();
    if (s.includes('/')) {
      const parts = s.split('/');
      if (parts.length === 3) {
        const d = parts[0].padStart(2, '0');
        const m = parts[1].padStart(2, '0');
        const y = parts[2].length === 2 ? '20' + parts[2] : parts[2];
        return `${y}-${m}-${d}`;
      }
    } else if (s.includes('-')) {
      const parts = s.split('-');
      if (parts.length === 3) {
        if (parts[0].length === 4) return s;
        const d = parts[0].padStart(2, '0');
        const m = parts[1].padStart(2, '0');
        const y = parts[2].length === 2 ? '20' + parts[2] : parts[2];
        return `${y}-${m}-${d}`;
      }
    }
    return null;
  }

  function diffDays(dateA, dateB) {
    const ymdA = parseDateToYMD(dateA);
    const ymdB = parseDateToYMD(dateB);
    if (!ymdA || !ymdB) return null;
    const tA = new Date(ymdA + 'T00:00:00Z').getTime();
    const tB = new Date(ymdB + 'T00:00:00Z').getTime();
    return Math.round((tB - tA) / (1000 * 60 * 60 * 24));
  }

  function calcularScorePeca(p, dataRoteiro, countExibicoes = 0) {
    let score = null;
    if (p.peso != null && !isNaN(Number(p.peso))) {
      score = Number(p.peso);
    } else {
      const fin = String(p.tipoFinalidade || p.finalidade || p.tag || '').trim().toLowerCase();
      score = PESOS_FINALIDADE[fin] ?? 5;
    }

    const dataAlvo = p.dataAlvo || p.dataExibicao || p.dataEstreia;
    if (dataAlvo && dataRoteiro) {
      const dDias = diffDays(dataRoteiro, dataAlvo);
      if (dDias !== null) {
        if (dDias === 0) score += 15;
        else if (dDias === 1) score += 8;
        else if (dDias === 2) score += 4;
        else if (dDias >= 3 && dDias <= 7) score += 1;
        else if (dDias < 0) score -= 30;
      }
    }

    score -= (Number(countExibicoes || 0) * 3);
    return score;
  }

  function distribuirPecasNosBreaks(roteiro, pecas, options = {}) {
    const dateStr = options.date ? String(options.date).trim() : null;
    const startSec = Number(options.startSec) || 21600;
    const regras = options.regras || {};
    const dow = options.dow != null ? Number(options.dow) : (options.date ? new Date(options.date).getDay() : null);

    const intervaloChamada = Number(regras.breakIntervaloMinChamada ?? 90) * 60;
    const intervaloInterprograma = Number(regras.breakIntervaloMinInterprograma ?? 120) * 60;
    const intervaloComercial = Number(regras.breakIntervaloMinComercial ?? 60) * 60;
    const antiAdjacenciaTema = regras.breakAntiAdjacenciaTema !== false;
    const preencherGaps = regras.breakPreencherGaps !== false;

    const pecasAtivas = (pecas || []).filter(p => {
      if (p.ativo === false || p.ativo === 'false') return false;
      if (isValidadeExpired(p.validade)) return false;
      if (dow != null && !isPecaDoDia(p, dow)) return false;
      return true;
    });

    const exibições = {};
    const lastSeenSec = {};
    const outRoteiro = [];
    const alocacoes = [];
    const slotsNaoPreenchidos = [];
    let cumSec = startSec;

    let chamadasPreenchidas = 0;
    let interprogramasPreenchidos = 0;
    let gapsResolvidos = 0;
    let slotsVaziosRestantes = 0;

    let prevAllocatedTheme = null;
    let prevAllocatedType = null;

        function findSurroundingProgramTheme(idx) {
      for (let i = idx - 1; i >= 0; i--) {
        const item = roteiro[i];
        if (isProgramType(item.type) || (!item.type?.startsWith("__") && !isBreakOrPieceType(item.type))) {
          return extractTheme(item);
        }
      }
      for (let i = idx + 1; i < roteiro.length; i++) {
        const item = roteiro[i];
        if (isProgramType(item.type) || (!item.type?.startsWith("__") && !isBreakOrPieceType(item.type))) {
          return extractTheme(item);
        }
      }
      return null;
    }

    function isEligible(p, currentSec, neighborProgTheme) {
      const pTheme = extractTheme(p);

      if (antiAdjacenciaTema) {
        if (prevAllocatedTheme && pTheme && prevAllocatedTheme === pTheme) {
          return false;
        }
        if (neighborProgTheme && pTheme && neighborProgTheme === pTheme) {
          return false;
        }
      }

      if (isComercialType(p.type) && isComercialType(prevAllocatedType)) {
        return false;
      }

      let minIntervalo = 0;
      if (isChamadaType(p.type)) minIntervalo = intervaloChamada;
      else if (isInterprogramaType(p.type)) minIntervalo = intervaloInterprograma;
      else if (isComercialType(p.type)) minIntervalo = intervaloComercial;

      const last = lastSeenSec[p.code];
      if (last != null && (currentSec - last) < minIntervalo) {
        return false;
      }

      return true;
    }

    function pickBestPeca(candidates, currentSec, neighborProgTheme) {
      const eligible = candidates.filter(p => isEligible(p, currentSec, neighborProgTheme));
      if (eligible.length === 0) return null;
      eligible.sort((a, b) => {
        const countA = exibições[a.code] || 0;
        const countB = exibições[b.code] || 0;
        const scoreA = calcularScorePeca(a, dateStr, countA);
        const scoreB = calcularScorePeca(b, dateStr, countB);
        if (scoreA !== scoreB) {
          return scoreB - scoreA; // maior score primeiro
        }
        const durA = timeToSec(a.tempo);
        const durB = timeToSec(b.tempo);
        if (durA !== durB) {
          return durB - durA;
        }
        return String(b.code || '').localeCompare(String(a.code || ''), undefined, { numeric: true });
      });
      return eligible[0];
    }
    
    for (let i = 0; i < roteiro.length; i++) {
      const it = { ...roteiro[i] };
      const isGap = it.code === '__GAP__' || it.type === '__GAP__';
      const isSlot = it.type === '__SLOT__';

      if (isGap) {
        if (!preencherGaps) {
          outRoteiro.push(it);
          cumSec += timeToSec(it.tempo);
          continue;
        }

        const gapSec = timeToSec(it.tempo);
        if (gapSec <= 0) {
          outRoteiro.push(it);
          continue;
        }

        const neighborTheme = findSurroundingProgramTheme(i);
        const comboCandidates = pecasAtivas
          .filter(p => isEligible(p, cumSec, neighborTheme))
          .map(p => ({
            ...p,
            _score: calcularScorePeca(p, dateStr, exibições[p.code] || 0)
          }));
        const combo = findCombinationForDuration(comboCandidates, gapSec);

        if (combo && combo.length > 0) {
          combo.forEach(peca => {
            const pSec = timeToSec(peca.tempo);
            const pTheme = extractTheme(peca);
            const pScore = peca._score != null ? peca._score : calcularScorePeca(peca, dateStr, exibições[peca.code] || 0);

            const itemLimpo = { ...peca };
            delete itemLimpo._score;

            outRoteiro.push({
              ...itemLimpo,
              horario: secToTime(cumSec)
            });
            alocacoes.push({
              horario: secToTime(cumSec),
              code: peca.code,
              descricao: peca.descricao,
              tempo: peca.tempo,
              type: peca.type,
              score: pScore,
              origem: peca._origem || 'pecas',
              tipoAlocacao: 'gap'
            });
            exibições[peca.code] = (exibições[peca.code] || 0) + 1;
            lastSeenSec[peca.code] = cumSec;
            prevAllocatedTheme = pTheme;
            prevAllocatedType = peca.type;
            cumSec += pSec;
          });
          gapsResolvidos++;
        } else {
          slotsNaoPreenchidos.push({
            tipo: 'gap',
            descricao: it.descricao || '[ AJUSTE DE GRADE ]',
            horario: secToTime(cumSec),
            tempo: it.tempo,
            targetType: 'COMBINACAO',
            candidatosTotais: comboCandidates.length,
            motivoRecusa: comboCandidates.length === 0
              ? 'Nenhuma peça ativa elegível respeitando anti-adjacência e intervalos'
              : 'Nenhuma combinação de peças com duração exata para o tempo do gap'
          });
          outRoteiro.push(it);
          cumSec += gapSec;
        }
      } else if (isSlot) {
        const descUpper = String(it.descricao || '').toUpperCase();
        let targetKind = 'chamada';
        let targetType = 'ECHM';
        if (descUpper.includes('INTERPROGRAMA') || descUpper.includes('PROMO') || descUpper.includes('INSTITUCIONAL') || descUpper.includes('GOVERNO')) {
          targetKind = 'interprograma';
          targetType = 'EINT';
        } else if (descUpper.includes('COMERCIAL')) {
          targetKind = 'comercial';
          targetType = 'ECOM';
        }

        const candidates = pecasAtivas.filter(p => {
          if (targetKind === 'chamada') return isChamadaType(p.type);
          if (targetKind === 'interprograma') return isInterprogramaType(p.type);
          if (targetKind === 'comercial') return isComercialType(p.type);
          return p.type === targetType;
        });

        const neighborTheme = findSurroundingProgramTheme(i);
        const alocada = pickBestPeca(candidates, cumSec, neighborTheme);

        if (alocada) {
          const durSec = timeToSec(alocada.tempo);
          const pTheme = extractTheme(alocada);
          const pScore = calcularScorePeca(alocada, dateStr, exibições[alocada.code] || 0);

          const itemLimpo = { ...alocada };
          delete itemLimpo._score;

          outRoteiro.push({
            ...itemLimpo,
            horario: secToTime(cumSec)
          });
          alocacoes.push({
            horario: secToTime(cumSec),
            code: alocada.code,
            descricao: alocada.descricao,
            tempo: alocada.tempo,
            type: alocada.type,
            score: pScore,
            origem: alocada._origem || 'pecas',
            tipoAlocacao: targetKind === 'chamada' ? 'chamada' : (targetKind === 'interprograma' ? 'interprograma' : 'break')
          });
          exibições[alocada.code] = (exibições[alocada.code] || 0) + 1;
          lastSeenSec[alocada.code] = cumSec;
          prevAllocatedTheme = pTheme;
          prevAllocatedType = alocada.type;

          if (targetKind === 'chamada') chamadasPreenchidas++;
          else interprogramasPreenchidos++;

          cumSec += durSec;
        } else {
          slotsVaziosRestantes++;
          slotsNaoPreenchidos.push({
            tipo: 'slot',
            descricao: it.descricao || '[ BREAK ]',
            horario: secToTime(cumSec),
            tempo: it.tempo,
            targetType,
            candidatosTotais: candidates.length,
            motivoRecusa: candidates.length === 0
              ? 'Nenhuma peça ativa deste tipo cadastrada'
              : 'Peças disponíveis bloqueadas por intervalo mínimo ou anti-adjacência'
          });
          outRoteiro.push(it);
          cumSec += timeToSec(it.tempo);
        }
      } else {
        outRoteiro.push(it);
        cumSec += timeToSec(it.tempo);
        if (isProgramType(it.type) || (!it.type?.startsWith('__') && !isBreakOrPieceType(it.type))) {
          const progTheme = extractTheme(it);
          if (progTheme) prevAllocatedTheme = progTheme;
          prevAllocatedType = it.type;
        }
      }
    }

    return {
      roteiro: outRoteiro,
      resultado: {
        chamadasPreenchidas,
        interprogramasPreenchidos,
        gapsResolvidos,
        slotsVaziosRestantes,
        totalAlocado: chamadasPreenchidas + interprogramasPreenchidos + gapsResolvidos,
        alocacoes,
        slotsNaoPreenchidos
      }
    };
  }

  const api = {
    distribuirPecasNosBreaks,
    isProgramType,
    isChamadaType,
    isInterprogramaType,
    isVinhetaType,
    isComercialType,
    findCombinationForDuration,
    isValidadeExpired,
    extractTheme,
    calcularScorePeca
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof global !== 'undefined') {
    global.BreakDistributor = api;
  }
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this));
