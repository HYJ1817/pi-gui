'use strict';

// jsdom exposes custom-property references rather than the final paint. Walk
// the actual theme cascade; this checks alias wiring, not pixels or contrast.
function resolvedToken(win, name, seen = new Set()) {
  if (seen.has(name)) throw new Error('cyclic_theme_token');
  const value = win.getComputedStyle(win.document.documentElement).getPropertyValue(name).trim();
  if (!value) throw new Error('missing_theme_token: ' + name);
  const dependencies = new Set(seen).add(name);
  return value.replace(/var\(\s*(--[\w-]+)\s*\)/g, (_, dependency) => resolvedToken(win, dependency, dependencies));
}

module.exports = { resolvedToken };
