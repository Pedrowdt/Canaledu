// O seletor de esquema de cores do Roteiro também vale em Peças e Programas
// (e continua na Grade), com a mesma chave `roteiroTheme` e as mesmas
// classes no <body>: trocar em uma tela vale para todas.
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const ler = (f) => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const temaSrc = ler('src/ui/temaVisual.js');
const TEMAS = ['day', 'night', 'sunset', 'cozy', 'hicontrast', 'destaque'];

function montar(temaSalvo) {
  const dom = new JSDOM('<!DOCTYPE html><body><select id="theme-selector">' +
    TEMAS.map((t) => `<option value="${t}">${t}</option>`).join('') + '</select></body>',
    { runScripts: 'outside-only', url: 'http://localhost/' });
  if (temaSalvo) dom.window.localStorage.setItem('roteiroTheme', temaSalvo);
  dom.window.eval(temaSrc);
  return dom.window;
}

describe('Tema visual compartilhado entre módulos', () => {
  let w;
  beforeEach(() => { w = montar('night'); });

  it('aplica o tema salvo pelo Roteiro ao abrir a tela', () => {
    expect(w.document.body.classList.contains('theme-night')).toBe(true);
    expect(w.document.getElementById('theme-selector').value).toBe('night');
  });

  it('setTheme troca a classe, salva na mesma chave e sincroniza o seletor', () => {
    w.setTheme('cozy');
    expect(w.document.body.className).toBe('theme-cozy');
    expect(w.localStorage.getItem('roteiroTheme')).toBe('cozy');
    expect(w.document.getElementById('theme-selector').value).toBe('cozy');
    w.setTheme('day');
    expect(w.document.body.className).toBe('');
  });

  it('tema desconhecido volta para Dia', () => {
    w.setTheme('xpto');
    expect(w.document.body.className).toBe('');
    expect(w.localStorage.getItem('roteiroTheme')).toBe('day');
  });

  it('troca feita em outra aba é aplicada aqui', () => {
    w.dispatchEvent(new w.StorageEvent('storage', { key: 'roteiroTheme', newValue: 'sunset' }));
    expect(w.document.body.classList.contains('theme-sunset')).toBe(true);
  });

  it('não sobrescreve setTheme de telas que já têm o seu (Roteiro e Grade)', () => {
    const dom = new JSDOM('<!DOCTYPE html><body></body>', { runScripts: 'outside-only', url: 'http://localhost/' });
    dom.window.eval('window.setTheme = function propria() {};');
    dom.window.eval(temaSrc);
    expect(dom.window.setTheme.name).toBe('propria');
  });
});

describe('Peças e Programas — seletor de cores', () => {
  const html = ler('pecas-programas.html');

  it('carrega o tema compartilhado e mostra o mesmo seletor do Roteiro', () => {
    expect(html).toContain('<script src="src/ui/temaVisual.js"></script>');
    const sel = html.slice(html.indexOf('<select id="theme-selector"'), html.indexOf('</select>', html.indexOf('<select id="theme-selector"')));
    expect(sel).toContain('onchange="setTheme(this.value)"');
    TEMAS.forEach((t) => expect(sel).toContain(`value="${t}"`));
  });

  it('tem estilos para todos os temas escuros/alternativos', () => {
    TEMAS.filter((t) => t !== 'day').forEach((t) => expect(html).toContain(`body.theme-${t}`));
  });

  it('as opções batem com as do Roteiro e da Grade', () => {
    const opcoes = (src) => {
      const i = src.indexOf('id="theme-selector"');
      return [...src.slice(i, src.indexOf('</select>', i)).matchAll(/value="([a-z]+)"/g)].map((m) => m[1]);
    };
    expect(opcoes(html)).toEqual(opcoes(ler('index.html')));
    expect(opcoes(html)).toEqual(opcoes(ler('grade-editor.html')));
  });
});
