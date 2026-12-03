// src/core/time.js
// Mantido por compatibilidade: a regra vive em src/core/tempoCore.js.
import TempoCore from './tempoCore.js';

export function timeToSec(t) {
  return TempoCore.duracaoParaSeg(t);
}
