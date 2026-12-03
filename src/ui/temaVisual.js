// =====================================================================
// Tema visual compartilhado entre os módulos (Roteiro, Grade, Peças e
// Programas). Usa a mesma chave do Roteiro (`roteiroTheme`) e as mesmas
// classes no <body> (`theme-night`, `theme-sunset`...), então trocar o tema
// em qualquer tela vale para todas — inclusive em outra aba já aberta.
// Telas que já definem setTheme/loadTheme (Roteiro e Grade) não são
// sobrescritas: este arquivo só preenche quem ainda não tem.
// =====================================================================
(function (global) {
  'use strict';
  const THEME_KEY = 'roteiroTheme';
  const THEMES = ['day', 'night', 'sunset', 'cozy', 'hicontrast', 'destaque'];

  function normalizarTema(nome) {
    return THEMES.includes(nome) ? nome : 'day';
  }

  function aplicarTema(nome, doc) {
    const d = doc || global.document;
    const tema = normalizarTema(nome);
    if (!d || !d.body) return tema;
    THEMES.forEach((t) => d.body.classList.remove('theme-' + t));
    if (tema !== 'day') d.body.classList.add('theme-' + tema);
    const sel = d.getElementById('theme-selector');
    if (sel && sel.value !== tema) sel.value = tema;
    return tema;
  }

  function lerTemaSalvo() {
    try { return normalizarTema(global.localStorage.getItem(THEME_KEY)); }
    catch (_) { return 'day'; }
  }

  function setTheme(nome) {
    const tema = aplicarTema(nome);
    try { global.localStorage.setItem(THEME_KEY, tema); } catch (_) { /* sem localStorage */ }
    return tema;
  }

  function loadTheme() {
    const tema = lerTemaSalvo();
    const d = global.document;
    if (d && !d.body) {
      d.addEventListener('DOMContentLoaded', () => aplicarTema(tema), { once: true });
    } else {
      aplicarTema(tema);
    }
    return tema;
  }

  const api = { THEME_KEY, THEMES, normalizarTema, aplicarTema, lerTemaSalvo, setTheme, loadTheme };
  global.RoteiroTema = api;

  if (typeof global.document === 'undefined') return; // ambiente de teste (Node)

  if (typeof global.setTheme !== 'function') global.setTheme = setTheme;
  if (typeof global.loadTheme !== 'function') global.loadTheme = loadTheme;

  // Mesmo tema em todas as abas: trocar no Roteiro atualiza Peças e Grade abertas.
  global.addEventListener('storage', (ev) => {
    if (ev.key === THEME_KEY) aplicarTema(ev.newValue);
  });

  loadTheme();
})(typeof window !== 'undefined' ? window : globalThis);
