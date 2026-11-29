// Regressão: <div id="toast"> vira window.toast (acesso nomeado do navegador),
// então `if (window.toast) window.toast(...)` lançava "window.toast is not a function"
// (confirmarEdicaoLote, excluir/ativar/desativar em lote, sugerir duplicados).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../../pecas-programas.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../../pecas-programas.html', import.meta.url), 'utf8');

describe('toast do cadastro', () => {
  it('a página tem o elemento #toast (que sombreia window.toast)', () => {
    expect(html).toContain('id="toast"');
  });
  it('o código não chama window.toast; usa showToast', () => {
    expect(js).not.toMatch(/window\.toast/);
    expect(js).toMatch(/function showToast\(/);
  });
});
