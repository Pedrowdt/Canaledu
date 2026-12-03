// Edição em lote: o campo "Alterar Categoria" deve listar as categorias da
// emissora ativa. Antes ele era fixo no HTML com as categorias do Canal
// Educação, e uma categoria criada para a TVBI não aparecia.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../pecas-programas.js', import.meta.url), 'utf8');
const pegar = (inicio, fim) => src.slice(src.indexOf(inicio), src.indexOf(fim, src.indexOf(inicio)));
const catsSrc = pegar('const CATS = {', 'const HAS_KILL');
const fnSrc = pegar('function opcoesCategoriaLote(', 'function preencherSelectCategoriasLote(');
const preencherSrc = pegar('function preencherSelectCategoriasLote(', '/** Mostra/esconde os campos de função');

function load(emissora, categorias) {
  return new Function('EmissoraContext', `
    ${catsSrc}
    const escapeHtml = s => String(s);
    const categoriasAtivasEmissora = () => ${JSON.stringify(categorias)}.filter(c => c.ativo !== false);
    ${fnSrc}
    ${preencherSrc}
    return { opcoesCategoriaLote, preencherSelectCategoriasLote };
  `)({ getEmissoraAtiva: () => emissora });
}

describe('Edição em lote — categorias por emissora', () => {
  it('TVBI lista a categoria criada para ela e não as do Canal Educação', () => {
    const { preencherSelectCategoriasLote } = load({ slug: 'tvbi' }, [{ codigo: 'CH_ESP', nome: 'Chamada especial' }, { codigo: 'OLD', nome: 'Inativa', ativo: false }]);
    const sel = { innerHTML: '', value: 'x' };
    preencherSelectCategoriasLote(sel);
    expect(sel.innerHTML).toContain('value="CH_ESP"');
    expect(sel.innerHTML).not.toContain('CHAMADA_QUENTE');
    expect(sel.innerHTML).not.toContain('value="OLD"');
    expect(sel.value).toBe('');
  });

  it('Canal Educação mantém as categorias fixas e soma as criadas no painel', () => {
    const { opcoesCategoriaLote } = load({ slug: 'canal-educacao' }, []);
    const codigos = opcoesCategoriaLote(true, [{ codigo: 'NOVA', nome: 'Nova' }, { codigo: 'MANUT', nome: 'Duplicada' }]).map(c => c.codigo);
    expect(codigos).toEqual(['CHAMADA_QUENTE', 'RCOM', 'RPOL', 'INTGOV', 'MANUT', 'BUSSOLA', 'NOVA']);
  });

  it('emissora sem categorias próprias mostra orientação em vez das do Canal Educação', () => {
    const { preencherSelectCategoriasLote } = load({ slug: 'tvbi' }, []);
    const sel = { innerHTML: '', value: '' };
    preencherSelectCategoriasLote(sel);
    expect(sel.innerHTML).toContain('Nenhuma categoria cadastrada');
    expect(sel.innerHTML).not.toContain('BUSSOLA');
  });
});
