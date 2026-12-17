// Exportação XLSX e busca por tempo no módulo Peças e Programas.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../../pecas-programas.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../../pecas-programas.html', import.meta.url), 'utf8');

describe('busca por tempo', () => {
  it('o filtro de busca considera p.tempo além de code, descricao e type', () => {
    expect(js).toMatch(/\(p\.tempo\|\|''\)\.toLowerCase\(\)\.includes\(q\)/);
  });
  it('o placeholder menciona tempo', () => {
    expect(html).toContain('Buscar código, descrição, type ou tempo…');
  });
});

describe('exportação XLSX', () => {
  it('há botão e função exportXLSX usando a lib XLSX já carregada', () => {
    expect(html).toContain('onclick="exportXLSX()"');
    expect(js).toContain('function exportXLSX()');
    expect(js).toContain('XLSX.writeFile');
  });
});
