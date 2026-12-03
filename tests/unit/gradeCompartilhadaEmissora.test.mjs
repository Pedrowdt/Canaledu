// Grade Semanal única por emissora (migration 027).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import Core from '../../src/core/gradeCompartilhadaCore.js';
import GradeRoteiroSyncCore from '../../src/core/gradeRoteiroSyncCore.js';

const EM = '00000000-0000-0000-0000-000000000001';
const BLOCOS = { 1: [{ time: '06:00:00', program: { title: 'PGM', code: 'C1', tempo: '00:26:00' } }] };
const INFO = { versao: 200, dataInicio: '2026-12-07', dataFim: '2026-12-13', rotuloCompleto: 'Semana 50' };

// Cliente Supabase falso: registra a chamada e devolve respostas em fila.
function clienteFalso(respostas) {
  const chamadas = [];
  const fila = [...respostas];
  const client = {
    chamadas,
    from(tabela) {
      const c = { tabela, ops: [] };
      chamadas.push(c);
      const b = new Proxy({}, {
        get(_, op) {
          if (op === 'then') {
            const r = fila.shift() || { data: null, error: null };
            return (res, rej) => Promise.resolve(r).then(res, rej);
          }
          return (...args) => { c.ops.push([op, ...args]); return b; };
        },
      });
      return b;
    },
  };
  return client;
}

describe('carregar e mesclar semanas', () => {
  it('banco sem a migration 027 é tratado como indisponível, sem erro', async () => {
    const client = clienteFalso([{ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.grade_semanal' in the schema cache" } }]);
    const r = await Core.carregarSemanas(client, EM);
    expect(r.indisponivel).toBe(true);
    expect(r.erro).toBeUndefined();
  });

  it('filtra pela emissora ativa', async () => {
    const client = clienteFalso([{ data: [], error: null }]);
    await Core.carregarSemanas(client, EM);
    const ops = client.chamadas[0].ops;
    expect(client.chamadas[0].tabela).toBe('grade_semanal');
    expect(ops).toContainEqual(['eq', 'emissora_id', EM]);
  });

  it('a nuvem vence e a publicação de outro operador chega ao Roteiro', () => {
    const saved = { gradesPorSemana: { '2026-12-07': { 1: [{ time: '06:00:00' }] } } };
    const r = Core.mesclarSemanasNoSaved(saved, [{ semana_inicio: '2026-12-07', blocos: BLOCOS, publicada: INFO, versao: 3, atualizado_por_email: 'op2@x' }]);
    expect(r.aplicadas).toBe(1);
    expect(saved.gradesPorSemana['2026-12-07']).toEqual(BLOCOS);
    expect(saved.gradesPorSemanaMeta['2026-12-07']).toMatchObject({ versao: 3, pendente: false, atualizadoPorEmail: 'op2@x' });
    expect(saved.gradesPublicadasPorSemana['2026-12-07'].info).toEqual(INFO);
    expect(saved.gradePublicadaInfo).toEqual(INFO);
  });

  it('semana local com gravação pendente não é atropelada', () => {
    const local = { 1: [{ time: '07:00:00', program: { title: 'LOCAL' } }] };
    const saved = { gradesPorSemana: { '2026-12-07': local }, gradesPorSemanaMeta: { '2026-12-07': { versao: 2, pendente: true } } };
    const r = Core.mesclarSemanasNoSaved(saved, [{ semana_inicio: '2026-12-07', blocos: BLOCOS, versao: 3 }]);
    expect(r.mantidasLocais).toEqual(['2026-12-07']);
    expect(saved.gradesPorSemana['2026-12-07']).toEqual(local);
    expect(saved.gradesPorSemanaMeta['2026-12-07'].versao).toBe(2);
  });

  it('linha sem dias preenchidos é ignorada', () => {
    const saved = {};
    Core.mesclarSemanasNoSaved(saved, [{ semana_inicio: '2026-12-07', blocos: {}, versao: 1 }]);
    expect(saved.gradesPorSemana['2026-12-07']).toBeUndefined();
  });
});

describe('salvar semana com controle de versão', () => {
  it('envia a versão carregada e devolve a nova', async () => {
    const client = clienteFalso([{ data: { versao: 4, atualizado_em: '2026-12-03T14:00:00Z' }, error: null }]);
    const r = await Core.salvarSemana(client, { emissoraId: EM, semanaInicio: '2026-12-07', blocos: BLOCOS, versaoBase: 3, email: 'a@x' });
    expect(r).toMatchObject({ ok: true, versao: 4 });
    const upsert = client.chamadas[0].ops.find(o => o[0] === 'upsert');
    expect(upsert[1]).toMatchObject({ emissora_id: EM, semana_inicio: '2026-12-07', versao: 3, atualizado_por_email: 'a@x' });
    expect(upsert[2]).toEqual({ onConflict: 'emissora_id,semana_inicio' });
  });

  it('conflito de versão devolve quem alterou e a versão atual', async () => {
    const client = clienteFalso([
      { data: null, error: { code: 'P0001', message: 'conflito_versao: a semana 2026-12-07 foi alterada por outro operador (versão atual 5).' } },
      { data: { versao: 5, atualizado_em: '2026-12-03T13:59:00Z', atualizado_por_email: 'op2@x' }, error: null },
    ]);
    const r = await Core.salvarSemana(client, { emissoraId: EM, semanaInicio: '2026-12-07', blocos: BLOCOS, versaoBase: 3 });
    expect(r.ok).toBe(false);
    expect(r.conflito).toMatchObject({ versao: 5, atualizadoPorEmail: 'op2@x' });
  });

  it('outros erros chegam como Error, não são engolidos', async () => {
    const client = clienteFalso([{ data: null, error: { code: '42501', message: 'new row violates row-level security policy' } }]);
    const r = await Core.salvarSemana(client, { emissoraId: EM, semanaInicio: '2026-12-07', blocos: BLOCOS });
    expect(r.ok).toBe(false);
    expect(r.erro).toBeInstanceOf(Error);
  });
});

describe('Roteiro usa a grade publicada da emissora', () => {
  it('encontra a semana pela vigência, mesmo sem publicação local', () => {
    const saved = { gradesPublicadasPorSemana: { '2026-12-07': { info: INFO, blocks: BLOCOS } } };
    const r = GradeRoteiroSyncCore.selecionarGradeParaData('2026-12-08', 1, saved);
    expect(r.fonte).toBe('publicada_emissora');
    expect(r.blocks).toEqual(BLOCOS[1]);
  });
  it('fora da vigência mantém a regra anterior', () => {
    const saved = { gradesPublicadasPorSemana: { '2026-12-07': { info: INFO, blocks: BLOCOS } }, gradePublicadaInfo: INFO };
    const r = GradeRoteiroSyncCore.selecionarGradeParaData('2026-12-20', 0, saved);
    expect(r.dentroDaSemana).toBe(false);
  });
});

describe('integração nas telas', () => {
  const editor = readFileSync(new URL('../../grade-editor.js', import.meta.url), 'utf8');
  const cloud = readFileSync(new URL('../../cloud-sync.js', import.meta.url), 'utf8');
  it('Editor carrega a grade da emissora ao abrir e grava ao salvar', () => {
    expect(editor).toMatch(/await carregarGradeCompartilhada\(saved, emissoraId\)/);
    expect(editor).toMatch(/persistirGradeCompartilhada\(saved, emissoraId, gradeBlocksByDay/);
    expect(editor).toMatch(/confirm\(`Esta semana foi alterada por/);
  });
  it('Roteiro baixa as semanas da emissora no boot e preserva o cache local', () => {
    expect(cloud).toMatch(/GradeCompartilhadaCore\.carregarSemanas\(supabaseClient, emissoraAtivaId\)/);
    expect(cloud).toMatch(/merged\.gradesPublicadasPorSemana = localRaw\.gradesPublicadasPorSemana/);
  });
  it('páginas carregam o módulo', () => {
    for (const p of ['index.html', 'grade-editor.html']) {
      expect(readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')).toContain('src/core/gradeCompartilhadaCore.js');
    }
  });
});
