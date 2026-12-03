// Importação do CSV de programas do Notion no Roteiro.
// Regressão do caso do Canal Educação: uma coluna de caixa de seleção do
// Notion ("Yes"/"No") na 2ª posição fazia a descrição virar "No", o título
// cair no lugar do tempo (programa com 00:01:00), linhas sem duração
// sumirem sem aviso e o banco de programas ser sobrescrito com esses dados.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const coreSrc = readFileSync(new URL('../../src/core/notionCsvCore.js', import.meta.url), 'utf8');
const appSrc = readFileSync(new URL('../../app.js', import.meta.url), 'utf8').replace(/\ninit\(\);\s*$/, '\n');

function loadCore() {
  const g = {};
  new Function('window', 'globalThis', coreSrc).call(g, g, g);
  return g.NotionCsvCore;
}

function loadApp(programas = []) {
  const g = { addEventListener() {}, removeEventListener() {} };
  g.window = g;
  new Function('window', 'globalThis', coreSrc).call(g, g, g);
  const ls = { getItem: () => null, setItem() {}, removeItem() {} };
  const fakeEl = { style: {}, classList: { add() {}, remove() {}, toggle() {} }, textContent: '', innerHTML: '', value: '', appendChild() {} };
  const document = { querySelectorAll: () => [], querySelector: () => fakeEl, getElementById: () => fakeEl, createElement: () => fakeEl, body: fakeEl };
  const confirm = () => { throw new Error('confirm() não deveria ser chamado aqui'); };
  const factory = new Function('window', 'globalThis', 'localStorage', 'document', 'confirm', 'EmissoraContext', 'GRADE_BASE',
    `${appSrc}
    const __toasts = [];
    toast = (m, t) => __toasts.push([m, t]);
    renderAll = () => {}; renderWeekSelector = () => {}; renderProgramas = () => {}; renderPecasSidebar = () => {};
    scheduleBlockAlerts = () => {}; saveState = () => {}; injectPecasFixas = () => {};
    buildRoteiroFromPrograms = (p) => p.map(x => ({ ...x }));
    return { importNotionCSV, state, toasts: __toasts };`);
  const app = factory.call(g, g, g, ls, document, confirm, { getEmissoraAtivaId: () => '00000000-0000-0000-0000-000000000001' }, { gradeByDay: {}, gradeOrderByDay: {} });
  app.state.programas = programas.map(p => ({ ...p }));
  app.state.roteiro = [];
  return app;
}

describe('NotionCsvCore — colunas pelo nome do cabeçalho', () => {
  const C = loadCore();

  it('coluna de caixa de seleção antes do título não vira descrição', () => {
    const csv = 'CODE,Ao Vivo,TITLE,DURATION\n9001,No,ADOLESCENTES E O MUNDO DIGITAL,00:28:30\n';
    const r = C.lerCsvProgramas(csv, ',');
    expect(r.programas).toEqual([{ code: '9001', descricao: 'ADOLESCENTES E O MUNDO DIGITAL', tempo: '00:28:30', midia: '0OMN', type: 'RPRO' }]);
  });

  it('aceita colunas em qualquer ordem e nomes em português', () => {
    const csv = 'Duração;Título;Código\n00:13:00;PROGRAMA A;7001\n';
    const r = C.lerCsvProgramas(csv, ';');
    expect(r.programas[0]).toMatchObject({ code: '7001', descricao: 'PROGRAMA A', tempo: '00:13:00' });
  });

  it('mantém compatibilidade com o arquivo antigo lido por posição', () => {
    const csv = 'CODE,Name,Dur\n5001,PROGRAMA B,26:00\n';
    const r = C.lerCsvProgramas(csv, ',');
    expect(r.programas[0]).toMatchObject({ code: '5001', descricao: 'PROGRAMA B', tempo: '00:26:00' });
  });

  it('respeita quebra de linha dentro de aspas', () => {
    const csv = 'CODE,TITLE,DURATION\n1,"PROGRAMA\nCOM QUEBRA",00:10:00\n2,OUTRO,00:05:00\n';
    const r = C.lerCsvProgramas(csv, ',');
    expect(r.programas.map(p => [p.code, p.descricao])).toEqual([['1', 'PROGRAMA COM QUEBRA'], ['2', 'OUTRO']]);
  });

  it('duração vazia usa o tempo do cadastro; sem cadastro, entra com 00:01:00 e é listada', () => {
    const csv = 'CODE,TITLE,DURATION\n10,COM CADASTRO,\n11,SEM CADASTRO,\n';
    const r = C.lerCsvProgramas(csv, ',', { bancoProgramas: [{ code: '10', descricao: 'X', tempo: '00:27:10' }] });
    expect(r.programas.map(p => p.tempo)).toEqual(['00:27:10', '00:01:00']);
    expect(r.tempoDoBanco).toEqual(['10']);
    expect(r.semTempo).toEqual([{ code: '11', descricao: 'SEM CADASTRO' }]);
    expect(r.paraBanco).toEqual([]);
  });

  it('descrição "Yes"/"No" usa a do cadastro; sem cadastro, a linha é ignorada e reportada', () => {
    const csv = 'CODE,TITLE,DURATION\n20,No,00:10:00\n21,Yes,00:10:00\n';
    const r = C.lerCsvProgramas(csv, ',', { bancoProgramas: [{ code: '20', descricao: 'PROGRAMA OFICIAL', tempo: '00:10:00' }] });
    expect(r.programas).toHaveLength(1);
    expect(r.programas[0].descricao).toBe('PROGRAMA OFICIAL');
    expect(r.descricaoDoBanco).toEqual(['20']);
    expect(r.semDescricao).toEqual(['21']);
  });

  it('normaliza durações com frames e o formato 0000:29.00', () => {
    expect(C.normalizarDuracao('00:28:30:12')).toBe('00:28:30');
    expect(C.normalizarDuracao('00:28:30;12')).toBe('00:28:30');
    expect(C.normalizarDuracao('0000:29.00')).toBe('00:00:29');
    expect(C.normalizarDuracao('0000:05,00')).toBe('00:00:05');
    expect(C.normalizarDuracao('28:30')).toBe('00:28:30');
    expect(C.normalizarDuracao('PROGRAMA X')).toBeNull();
    expect(C.normalizarDuracao('')).toBeNull();
    expect(C.normalizarDuracao('00:00:00')).toBeNull();
  });

  it('reconhece cabeçalho com CODE fora da 1ª coluna', () => {
    expect(C.ehCabecalhoDeProgramas('Ao Vivo,CODE,TITLE,DURATION', ',')).toBe(true);
    expect(C.ehCabecalhoDeProgramas('Programa;Horário', ';')).toBe(false);
  });

  it('erro claro quando não há coluna CODE', () => {
    expect(C.lerCsvProgramas('TITLE,DURATION\nA,00:10:00\n', ',').erro).toMatch(/CODE/);
  });
});

describe('importNotionCSV (app.js) — não estraga o banco de programas', () => {
  it('reproduz o caso do operador: coluna "Ao Vivo" não grava "No" no cadastro', () => {
    const app = loadApp([{ code: '9001', descricao: 'ADOLESCENTES E O MUNDO DIGITAL', tempo: '00:28:30', midia: '0OMN', type: 'RPRO' }]);
    app.importNotionCSV('CODE,Ao Vivo,TITLE,DURATION\n9001,No,ADOLESCENTES E O MUNDO DIGITAL,00:28:30\n9002,Yes,REPORTER ECO,00:26:00\n', ',');
    expect(app.state.roteiro.map(i => [i.code, i.descricao, i.tempo])).toEqual([
      ['9001', 'ADOLESCENTES E O MUNDO DIGITAL', '00:28:30'],
      ['9002', 'REPORTER ECO', '00:26:00'],
    ]);
    expect(app.state.programas.find(p => p.code === '9001').descricao).toBe('ADOLESCENTES E O MUNDO DIGITAL');
    expect(app.state.programas.some(p => p.descricao === 'No' || p.descricao === 'Yes')).toBe(false);
  });

  it('linha sem duração não apaga o tempo cadastrado e o operador é avisado', () => {
    const app = loadApp([{ code: '30', descricao: 'PROGRAMA C', tempo: '00:27:00', midia: '0OMN', type: 'RPRO' }]);
    app.importNotionCSV('CODE,TITLE,DURATION\n30,PROGRAMA C,\n31,PROGRAMA NOVO,\n', ',');
    expect(app.state.roteiro.map(i => i.tempo)).toEqual(['00:27:00', '00:01:00']);
    expect(app.state.programas.find(p => p.code === '30').tempo).toBe('00:27:00');
    expect(app.state.programas.some(p => p.code === '31')).toBe(false);
    expect(app.toasts.some(([m, t]) => t === 'error' && m.includes('31'))).toBe(true);
  });
});
