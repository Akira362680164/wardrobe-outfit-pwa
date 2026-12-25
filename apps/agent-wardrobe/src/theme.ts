type WardoraTheme = 'light' | 'dark';
const hostThemeAttributes = ['data-theme', 'data-color-scheme', 'data-color-mode'] as const;
function explicitHostTheme(root: HTMLElement): WardoraTheme | undefined {
  // Only conventional public theme markers on ancestors are considered; the
  // app never modifies the embedding host, reads private state, or stores a preference.
  for (let node = root.parentElement; node; node = node.parentElement) {
    for (const attr of hostThemeAttributes) {
      const value = node.getAttribute(attr);
      if (value === 'light' || value === 'dark') return value;
    }
    if (node.classList.contains('dark') !== node.classList.contains('light')) {
      return node.classList.contains('dark') ? 'dark' : 'light';
    }
  }
  return undefined;
}

/** Automatic, scoped system/host theme; updates live when the appearance changes. */
export function bindWardoraTheme(root: HTMLElement): () => void {
  const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : undefined;
  const update = () => {
    const theme = explicitHostTheme(root) ?? (media ? (media.matches ? 'dark' : 'light') : undefined);
    if (theme) root.dataset.wardoraTheme = theme;
    else delete root.dataset.wardoraTheme;
  };
  update();
  // Some native hosts expose a theme marker instead of or ahead of media queries.
  // Observe only theme attributes/classes, never subtree content or styling.
  const observer = new MutationObserver(update);
  for (let node = root.parentElement; node; node = node.parentElement) {
    observer.observe(node, { attributes: true, attributeFilter: [...hostThemeAttributes, 'class'] });
  }
  if (typeof media?.addEventListener === 'function') media.addEventListener('change', update);
  else media?.addListener?.(update);
  return () => {
    observer.disconnect();
    if (typeof media?.removeEventListener === 'function') media.removeEventListener('change', update);
    else media?.removeListener?.(update);
  };
}
