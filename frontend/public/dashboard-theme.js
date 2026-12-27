// The dashboard sends its theme when the page loads, when it changes and when asked: light or dark, and the colors,
// corners and fonts of its own. What it doesn't send stays as /.swell/ui/v1/dashboard.css has it.
const root = document.documentElement;
const fonts = document.createElement('link');
fonts.rel = 'stylesheet';

function show({ scheme, ui = {} }) {
  root.dataset.theme = scheme;
  // Nothing of the theme before stays
  root.style.cssText = '';
  root.style.colorScheme = scheme;
  for (const [name, value] of Object.entries(ui.tokens ?? {})) root.style.setProperty(`--swell-dashboard-${name}`, value);

  if (!ui.fonts?.startsWith('https://fonts.googleapis.com/')) fonts.remove();
  else if (!fonts.isConnected || fonts.href !== ui.fonts) {
    fonts.href = ui.fonts;
    document.head.append(fonts);
  }
}

window.addEventListener('message', ({ source, data }) => {
  // Only the page around this one, the dashboard
  if (source === window.parent && data?.type === 'swell:theme') show(data);
});
window.parent.postMessage({ type: 'swell:theme:get' }, '*');
