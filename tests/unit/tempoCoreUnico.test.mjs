// Garante uma regra única de conversão de tempo em todo o sistema.
// src/core/tempoCore.js é a fonte; as cópias de reserva nos módulos antigos
// (usadas só se o tempoCore não estiver carregado) não podem divergir dela.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import TempoCore from '../../src/core/tempoCore.js';
import { timeToSec as timeToSecNormalize } from '../../src/core/normalize.js';
import { timeToSec as timeToSecTime } from '../../src/core/time.js';
import GradeEditorCore from '../../src/core/gradeEditorCore.js';

const CASOS = [
  '01:30:00', '00:05:30', '10:45', '06:00', '23:59:59', '00:13:30:12', '00:26:00;15',
  ' 00:00:30 ', '06:00;00', '', null, undefined, 'abc', '5', '10:xx', 'xx:30:00', '00::10', '1:2:3',
];

function extrairFuncao(arquivo) {
  const src = readFileSync(new URL(`../../${arquivo}`, import.meta.url), 'utf8');
  const ini = src.indexOf('function timeToSec(t) {');
  if (ini < 0) throw new Error(`timeToSec não encontrado em ${arquivo}`);
  let nivel = 0;
  for (let i = src.indexOf('{', ini); i < src.length; i++) {
    if (src[i] === '{') nivel++;
    else if (src[i] === '}' && --nivel === 0) {
      // eslint-disable-next-line no-new-func
      return new Function('window', `${src.slice(ini, i + 1)}; return timeToSec;`)({});
    }
  }
  throw new Error(`timeToSec malformado em ${arquivo}`);
}

const DURACAO = ['app.js', 'src/core/breakDistributor.js', 'src/core/gradeRecorrenciaCore.js'];
const HORARIO = ['grade-editor.js', 'src/core/gradeEditorCore.js', 'src/core/gradeImportador.js', 'src/core/gradeRoteiroSyncCore.js'];

describe('tempoCore: regras canônicas', () => {
  it('duração lê dois segmentos como MM:SS e descarta quadros', () => {
    expect(TempoCore.duracaoParaSeg('10:45')).toBe(645);
    expect(TempoCore.duracaoParaSeg('00:13:30:12')).toBe(810);
    expect(TempoCore.duracaoParaSeg('00:26:00;15')).toBe(1560);
  });
  it('horário lê dois segmentos como HH:MM', () => {
    expect(TempoCore.horarioParaSeg('10:45')).toBe(38700);
    expect(TempoCore.horarioParaSeg('06:00;00')).toBe(21600);
  });
  it('nunca devolve NaN', () => {
    for (const c of CASOS) {
      expect(Number.isFinite(TempoCore.duracaoParaSeg(c))).toBe(true);
      expect(Number.isFinite(TempoCore.horarioParaSeg(c))).toBe(true);
    }
  });
  it('duração é estrita e horário tolerante a segmento inválido', () => {
    expect(TempoCore.duracaoParaSeg('10:xx')).toBe(0);
    expect(TempoCore.horarioParaSeg('10:xx')).toBe(36000);
  });
  it('normalize.js e time.js usam a regra de duração', () => {
    for (const c of CASOS) {
      expect(timeToSecNormalize(c)).toBe(TempoCore.duracaoParaSeg(c));
      expect(timeToSecTime(c)).toBe(TempoCore.duracaoParaSeg(c));
    }
  });
  it('GradeEditorCore.timeToSec usa a regra de horário', () => {
    for (const c of CASOS) expect(GradeEditorCore.timeToSec(c)).toBe(TempoCore.horarioParaSeg(c));
  });
});

describe('cópias de reserva não divergem do tempoCore', () => {
  const salvo = globalThis.TempoCore;
  afterEach(() => { globalThis.TempoCore = salvo; });

  for (const arq of DURACAO) {
    it(`${arq} (duração), com e sem tempoCore carregado`, () => {
      const fn = extrairFuncao(arq);
      for (const c of CASOS) expect(fn(c)).toBe(TempoCore.duracaoParaSeg(c));
      delete globalThis.TempoCore;
      for (const c of CASOS) expect(fn(c)).toBe(TempoCore.duracaoParaSeg(c));
    });
  }
  for (const arq of HORARIO) {
    it(`${arq} (horário), com e sem tempoCore carregado`, () => {
      const fn = extrairFuncao(arq);
      for (const c of CASOS) expect(fn(c)).toBe(TempoCore.horarioParaSeg(c));
      delete globalThis.TempoCore;
      for (const c of CASOS) expect(fn(c)).toBe(TempoCore.horarioParaSeg(c));
    });
  }
});

describe('tempoCore carregado antes dos módulos nas páginas', () => {
  for (const pagina of ['index.html', 'grade-editor.html']) {
    it(pagina, () => {
      const html = readFileSync(new URL(`../../${pagina}`, import.meta.url), 'utf8');
      const iTempo = html.indexOf('src/core/tempoCore.js');
      expect(iTempo).toBeGreaterThan(-1);
      for (const m of ['gradeEditorCore.js', 'gradeRecorrenciaCore.js', 'gradeRoteiroSyncCore.js']) {
        expect(html.indexOf(`src/core/${m}`)).toBeGreaterThan(iTempo);
      }
    });
  }
});

describe('semana guardada considera os 7 dias', () => {
  it('semana montada só no domingo existe', () => {
    expect(GradeEditorCore.semanaTemGradeSalva({ 0: [{ time: '06:00:00' }], 1: [] })).toBe(true);
  });
  it('semana vazia ou ausente não existe', () => {
    expect(GradeEditorCore.semanaTemGradeSalva({ 0: [], 1: [], 6: [] })).toBe(false);
    expect(GradeEditorCore.semanaTemGradeSalva(null)).toBe(false);
  });
  it('grade-editor.js não testa mais só a segunda-feira', () => {
    const js = readFileSync(new URL('../../grade-editor.js', import.meta.url), 'utf8');
    expect(js).not.toMatch(/gradesPorSemana\[\w+\]\[1\]/);
    expect(js).not.toMatch(/blocksByDay\[1\] && blocksByDay\[1\]\.length > 0/);
  });
});

describe('bibliotecas externas com versão fixa', () => {
  for (const pagina of ['index.html', 'grade-editor.html', 'pecas-programas.html']) {
    it(pagina, () => {
      const html = readFileSync(new URL(`../../${pagina}`, import.meta.url), 'utf8');
      const srcs = [...html.matchAll(/<script[^>]+src="(https?:\/\/[^"]+)"/g)].map(m => m[1]);
      expect(srcs.length).toBeGreaterThan(0);
      for (const s of srcs) expect(s).toMatch(/@\d+\.\d+\.\d+|\/\d+\.\d+\.\d+\//);
    });
  }
});
