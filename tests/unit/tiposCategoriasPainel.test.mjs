import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import Painel from '../../src/ui/tipos-categorias-painel.js';
import EmissoraContext from '../../src/core/emissoraContext.js';
import csv from '../../src/core/csvImportador.js';

const EMI = '00000000-0000-0000-0000-000000000001';

describe('TiposCategoriasPainel — helpers', () => {
  it('normaliza códigos', () => {
    expect(Painel.normalizarCodigo(' chamada ágil-1 ')).toBe('CHAMADA_AGIL_1');
  });
  it('valida type', () => {
    expect(Painel.validarTipo({ codigo: 'X', nome: 'a' }, 'criar', [])).toMatch(/Código inválido/);
    expect(Painel.validarTipo({ codigo: 'ABC', nome: ' ' }, 'criar', [])).toMatch(/nome/);
    expect(Painel.validarTipo({ codigo: 'ABC', nome: 'a' }, 'criar', [{ codigo: 'ABC' }])).toMatch(/Já existe/);
    expect(Painel.validarTipo({ codigo: 'ABC', nome: 'a' }, 'editar', [{ codigo: 'ABC' }])).toBeNull();
  });
  it('valida categoria e reserva as padrão', () => {
    expect(Painel.validarCategoria({ codigo: 'RCOM', nome: 'x' }, 'criar', [])).toMatch(/padrão do sistema/);
    expect(Painel.validarCategoria({ codigo: '1AB', nome: 'x' }, 'criar', [])).toMatch(/Código inválido/);
    expect(Painel.validarCategoria({ codigo: 'NOVA', nome: 'Nova' }, 'criar', [])).toBeNull();
  });
  it('mensagem de em uso', () => {
    expect(Painel.mensagemEmUso({ pecas: 2, programas: 1 })).toMatch(/2 peça\(s\) e 1 programa\(s\)/);
  });
});

describe('TiposCategoriasPainel — RPCs', () => {
  it('salvarTipo envia parâmetros normalizados', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { codigo: 'NOVO' }, error: null });
    await Painel.salvarTipo({ rpc }, EMI, { codigo: 'novo', nome: ' Novo ', cor: 'zzz', eh_interprograma: 1 }, 'criar');
    expect(rpc).toHaveBeenCalledWith('fn_tipo_peca_salvar', expect.objectContaining({
      p_emissora_id: EMI, p_codigo: 'NOVO', p_nome: 'Novo', p_cor: '#64748b',
      p_eh_interprograma: true, p_modo: 'criar',
    }));
  });
  it('propaga erro do banco', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'negado' } });
    await expect(Painel.excluirCategoria({ rpc }, EMI, 'X')).rejects.toMatchObject({ message: 'negado' });
  });
  it('excluir devolve em_uso sem lançar', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { ok: false, motivo: 'em_uso', pecas: 3 }, error: null });
    const r = await Painel.excluirTipo({ rpc }, EMI, 'X');
    expect(r.ok).toBe(false);
  });
});

describe('EmissoraContext — categorias', () => {
  it('carrega, cacheia e força recarga', async () => {
    const q = { select: () => q, eq: () => q, order: () => q, then: undefined };
    let n = 0;
    q.order = () => { n++; return n % 2 === 1 ? q : Promise.resolve({ data: [{ codigo: 'A', nome: 'A', ativo: true }], error: null }); };
    const client = { from: vi.fn(() => q) };
    const r1 = await EmissoraContext.carregarCategoriasEmissora(client, 'e1');
    expect(r1).toHaveLength(1);
    await EmissoraContext.carregarCategoriasEmissora(client, 'e1');
    expect(client.from).toHaveBeenCalledTimes(1);
    await EmissoraContext.carregarCategoriasEmissora(client, 'e1', { forcar: true });
    expect(client.from).toHaveBeenCalledTimes(2);
  });
  it('tabela ausente → lista vazia', async () => {
    const client = { from: () => { throw new Error('x'); } };
    expect(await EmissoraContext.carregarCategoriasEmissora(client, 'e2')).toEqual([]);
  });
});

describe('Importador — resolverCategoria', () => {
  const cats = [{ codigo: 'SAZONAL', nome: 'Sazonal Especial', ativo: true }, { codigo: 'OFF', nome: 'Off', ativo: false }];
  it('casa por código ou nome sem acento/caixa', () => {
    expect(csv.resolverCategoria('sazonal especial', cats)).toBe('SAZONAL');
    expect(csv.resolverCategoria('Sazonal', cats)).toBe('SAZONAL');
  });
  it('ignora inativas e desconhecidas', () => {
    expect(csv.resolverCategoria('off', cats)).toBe('off');
    expect(csv.resolverCategoria('', cats)).toBe('');
  });
});

describe('Integração estática', () => {
  const html = readFileSync(new URL('../../pecas-programas.html', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../../pecas-programas.js', import.meta.url), 'utf8');
  it('html carrega o painel e tem o botão', () => {
    expect(html).toContain('src/ui/tipos-categorias-painel.js');
    expect(html).toContain('id="btn-tipos-categorias"');
  });
  it('catMeta e sidebar consideram categorias da emissora', () => {
    expect(js).toContain('categoriasEmissora.find');
    expect(js).toContain('categoriasAtivasEmissora().some');
  });
});
