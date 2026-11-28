// Store visual preferences on this device. Camera and session data stay separate.
(() => {
  for (const [setting, fallback] of [['style', 'filament'], ['colour', 'amber']]) {
    const buttons = [...document.querySelectorAll('[data-' + setting + ']')];
    const key = 'heart-sync-' + setting;
    function apply(value) {
      if (!buttons.some(button => button.dataset[setting] === value)) value = fallback;
      document.body.dataset[setting] = value;
      for (const button of buttons) button.setAttribute('aria-pressed', button.dataset[setting] === value);
      if (setting === 'style') {
        for (const image of document.querySelectorAll('.heart-art')) image.src = 'heart-' + value + '.webp';
      }
    }
    let initial = fallback;
    try { initial = localStorage.getItem(key) || fallback; } catch {}
    apply(initial);
    for (const button of buttons) button.addEventListener('click', () => {
      const value = button.dataset[setting];
      apply(value);
      try { localStorage.setItem(key, value); } catch {}
    });
  }
})();
