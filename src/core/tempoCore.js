// src/core/tempoCore.js
// Fonte única de conversão de tempo "HH:MM:SS" -> segundos.
//
// Há DUAS leituras legítimas para um valor com só dois segmentos, e é por
// isso que o sistema tinha várias cópias divergentes de timeToSec:
//   - duracaoParaSeg: DURAÇÃO de peça/bloco. "MM:SS" ("10:45" = 645 s).
//     Usada no Roteiro, no distribuidor de breaks e nas filas de episódios.
//   - horarioParaSeg: HORÁRIO na grade. "HH:MM" ("10:45" = 38700 s).
//     Usada no Editor de Grade, no importador e na sincronização Grade→Roteiro.
//
// Regras comuns:
//   - aceita ":" ou ";" como separador e descarta quadros de timecode
//     ("HH:MM:SS:FF" / drop-frame "HH:MM:SS;FF");
//   - valor vazio, nulo ou com um único segmento devolve 0;
//   - nunca devolve NaN (NaN envenenava totais e horários do roteiro).
// Duração é estrita (segmento inválido => 0, como o Roteiro sempre fez);
// horário é tolerante por segmento (segmento inválido conta como 0, como a
// Grade sempre fez), para não mudar o resultado de grades já importadas.
//
// Os módulos antigos mantêm uma cópia de reserva com exatamente esta regra
// (para funcionar mesmo carregados sozinhos nos testes); o teste
// tests/unit/tempoCoreUnico.test.mjs garante que nenhuma cópia diverge daqui.

(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  if (root) root.TempoCore = lib;
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  function segmentos(t) {
    if (t === null || t === undefined || t === '') return null;
    const partes = String(t).trim().split(/[:;]/).slice(0, 3);
    return partes.length >= 2 ? partes : null;
  }

  function duracaoParaSeg(t) {
    const partes = segmentos(t);
    if (!partes) return 0;
    const n = partes.map(p => (String(p).trim() === '' ? NaN : Number(p)));
    if (n.some(x => !Number.isFinite(x))) return 0;
    if (n.length === 3) return n[0] * 3600 + n[1] * 60 + n[2];
    return n[0] * 60 + n[1];
  }

  function horarioParaSeg(t) {
    const partes = segmentos(t);
    if (!partes) return 0;
    const n = partes.map(p => Number(p) || 0);
    if (n.length === 3) return n[0] * 3600 + n[1] * 60 + n[2];
    return n[0] * 3600 + n[1] * 60;
  }

  return { duracaoParaSeg, horarioParaSeg };
});
