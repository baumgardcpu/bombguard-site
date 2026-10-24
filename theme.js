// BombGuard App — v1.0.3.0
// Light / dark look for the hub pages. Light is the default; dark is the
// BombGuard house style and one tap away on the sun/moon switch. The choice is
// per device (localStorage) and applied as <html data-theme>, which theme.css
// and each page's light overrides key on. Same behaviour as BogeyBomb's
// src/lib/theme.js (the reference implementation).
//
// Loaded as a plain blocking <script> in <head> so the theme is set before
// first paint. The switch is filled into any [data-theme-switch] element.
(function () {
  const KEY = 'bombguard-theme';
  const BAR_COLOR = { light: '#F4F5F7', dark: '#1A1A2E' };

  function readTheme() {
    try {
      return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light';
    } catch (_) {
      return 'light';
    }
  }

  function applyTheme(theme) {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme; // native form controls and scrollbars follow
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', BAR_COLOR[theme]);
  }

  function saveTheme(theme) {
    try {
      localStorage.setItem(KEY, theme);
    } catch (_) {
      // Per-device preference only; fine to lose.
    }
  }

  const SVG = 'width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
  const OPTIONS = [
    ['light', 'Light theme', `<svg ${SVG}><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`],
    ['dark', 'Dark theme', `<svg ${SVG}><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>`]
  ];

  function renderSwitch(el) {
    el.classList.add('theme-switch');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Colour theme');
    el.innerHTML = OPTIONS.map(([t, label, icon]) =>
      `<button type="button" data-theme-option="${t}" aria-label="${label}" title="${label}">${icon}</button>`
    ).join('');
    el.addEventListener('click', e => {
      const btn = e.target.closest('[data-theme-option]');
      if (!btn) return;
      const theme = btn.dataset.themeOption;
      applyTheme(theme);
      saveTheme(theme);
      syncSwitches();
    });
  }

  function syncSwitches() {
    const current = document.documentElement.dataset.theme;
    document.querySelectorAll('[data-theme-option]').forEach(btn => {
      const on = btn.dataset.themeOption === current;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  applyTheme(readTheme());

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-theme-switch]').forEach(renderSwitch);
    syncSwitches();
  });

  // Another tab changed the theme: follow it.
  window.addEventListener('storage', e => {
    if (e.key !== KEY) return;
    applyTheme(readTheme());
    syncSwitches();
  });
})();
