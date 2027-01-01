'use strict';
const assert = require('node:assert/strict');

// Enter through the same correlated Pi response as the production picker.
// Assigning S.models alone leaves the last display list unconfirmed.
function confirmClassicCatalog(w, commands, models) {
  if (w.currentClassicModelCatalog()) {
    w.document.dispatchEvent(new w.CustomEvent('pi-gui:model-catalog-change'));
  }
  w.refreshModelCatalog();
  const request = commands.findLast(c => c.type === 'get_available_models');
  assert.ok(request?.id, 'Classic requested the native catalog');
  w.onResponse({ type: 'response', command: request.type, id: request.id, success: true, data: { models } });
  assert.equal(w.currentClassicModelCatalog(), w.S.models);
  assert.equal(w.S.models.length, models.length);
  return w.S.models;
}

module.exports = { confirmClassicCatalog };
