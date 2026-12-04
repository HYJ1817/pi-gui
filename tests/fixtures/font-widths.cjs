'use strict';

// jsdom has no native font metrics. Supply advances and two distinct fallback
// faces so the same production probes run without depending on the host fonts.
module.exports = function installFontWidths(window, families) {
  window.HTMLCanvasElement.prototype.getContext = () => ({
    font: '',
    measureText(glyph) {
      const [, family] = this.font.match(/px '([^']+)'/) || [];
      const font = families[family];
      const fallback = this.font.endsWith('monospace') ? 40 : 21 + glyph.codePointAt(0) % 13;
      const ascii = glyph >= ' ' && glyph <= '~';
      const width = ascii ? font?.width : font?.symbols?.[glyph];
      return { width: (typeof width === 'function' ? width(glyph, this.font) : width) ?? fallback };
    }
  });
};
