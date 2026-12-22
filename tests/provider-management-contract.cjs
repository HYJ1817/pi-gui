const assert = require('node:assert/strict');
const { test } = require('node:test');

const connection = { baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions' };
const draft = { providerId: 'fixture', authMode: 'none', displayName: 'Fixture', connection,
  modelPatches: [{ modelId: 'm', operation: 'upsert', set: { contextWindow: 1000, maxTokens: 100 } }],
  selectedModelIds: ['m'], modelOrder: ['m'], enabled: true };
const req = { requestId: 'request-1', expectedRevision: 'revision-1', draft };

test('client metadata headers are bounded literals with canonical names, never credential or transport overrides', async () => {
  const { validateConnection } = await import('../public/provider-management/contract.js');
  assert.deepEqual(validateConnection({ ...connection, headers: { 'user-agent': 'codex_cli_rs/0.1.0', ORIGINATOR: 'codex_cli_rs' } }).headers,
    { 'User-Agent': 'codex_cli_rs/0.1.0', Originator: 'codex_cli_rs' });
  for (const headers of [null, [], { Authorization: 'HEADER_SENTINEL' }, { Cookie: 'HEADER_SENTINEL' },
    { Host: 'fixture.invalid' }, { 'x-api-key': 'HEADER_SENTINEL' }, { Origin: 'https://fixture.invalid' },
    { 'User-Agent': 'a', 'user-agent': 'b' }, { Originator: 'x\r\nAuthorization: HEADER_SENTINEL' },
    { Originator: '!command' }, { Originator: '$SECRET' }, { Originator: 'client/${SECRET}' }, { Originator: 'x'.repeat(257) }, { Originator: '' }]) {
    assert.throws(() => validateConnection({ ...connection, headers }), error =>
      error.code === 'invalid_request' && Boolean(error.fieldErrors?.headers) && !JSON.stringify(error).includes('HEADER_SENTINEL'));
  }
});

test('strict drafts preserve safe model fields and reject secret or invalid data without reflection', async () => {
  const { validateProviderRequest } = await import('../public/provider-management/contract.js');
  assert.deepEqual(validateProviderRequest('drafts', req), req);
  for (const edit of [
    { providerId: '__proto__' }, { connection: { ...connection, baseUrl: 'https://user:SECRET@fixture.invalid' } },
    { apiKey: 'SECRET' }, { modelOrder: ['m', 'm'] }, { selectedModelIds: ['other'] },
    { modelPatches: [{ modelId: 'm', operation: 'upsert', set: { reasoning: true }, unsetFields: ['reasoning'] }] },
    { modelPatches: [{ modelId: 'm', operation: 'upsert', set: { maxTokens: -1 } }] },
    { modelPatches: [{ modelId: 'm', operation: 'upsert', set: { contextWindow: 50, maxTokens: 60 } }] },
  ]) {
    assert.throws(() => validateProviderRequest('drafts', { ...req, draft: { ...draft, ...edit } }),
      error => error.code === 'invalid_request' && !JSON.stringify(error).includes('SECRET'));
  }
});

test('native OAuth metadata drafts allow null connection only for the matching existing identity', async () => {
  const { validateProviderRequest } = await import('../public/provider-management/contract.js');
  const native = { providerId: 'native-fixture', serviceId: 'native-fixture', authMode: 'oauth', displayName: 'Fixture account',
    connection: null, modelPatches: [], selectedModelIds: ['model-a'], modelOrder: ['model-a'], enabled: true };
  const request = { requestId: 'native-draft-1', expectedRevision: 'revision-1', serviceId: 'native-fixture', draft: native };
  assert.deepEqual(validateProviderRequest('drafts', request), request);
  for (const edit of [
    { authMode: 'none' }, { modelPatches: [{ modelId: 'model-a', operation: 'remove' }] },
    { piRegistrationReference: '$PI_CUSTOM' }, { confirmBuiltinOverride: true }, { providerId: 'other' },
  ]) {
    assert.throws(() => validateProviderRequest('drafts', { ...request, draft: { ...native, ...edit } }), { code: 'invalid_request' });
  }
  assert.throws(() => validateProviderRequest('drafts', { ...request, serviceId: 'other' }), { code: 'invalid_request' });
  assert.throws(() => validateProviderRequest('drafts', { ...request, draft: { ...native, serviceId: 'other' } }), { code: 'invalid_request' });
  assert.throws(() => validateProviderRequest('drafts', { ...request, draft: { ...native, selectedModelIds: ['model-a'], modelOrder: [] } }), { code: 'invalid_request' });
  assert.throws(() => validateProviderRequest('drafts', { ...request, draft: { ...draft, connection: null } }), { code: 'invalid_request' },
    'ordinary API-key/provider drafts cannot use a null connection');
});

test('only explicit credential staging inputs may carry literal key material', async () => {
  const { validateCredentialFrame, validateProviderRequest, providerManagementCapabilities } = await import('../public/provider-management/contract.js');
  const frame = { type: 'provider-credential', action: 'capability', requestId: 'r', backendEpoch: 'b' };
  assert.deepEqual(validateCredentialFrame(frame), frame);
  assert.throws(() => validateCredentialFrame({ ...frame, input: '$SECRET' }), { code: 'invalid_request' });
  for (const action of ['prepare', 'stage', 'clear-stage', 'authorize-target', 'status', 'cancel']) {
    assert.throws(() => validateCredentialFrame({ ...frame, action }), { code: 'invalid_request' });
  }
  assert.throws(() => validateProviderRequest('commit', { requestId: 'r', expectedRevision: 'e', action: 'delete', serviceId: 'fixture', input: '$SECRET' }), { code: 'invalid_request' });
  const caps = providerManagementCapabilities({ rawKeyInput: true, privateDesktopBridge: true });
  assert.equal(caps.rawKeyInput, false);
  assert.equal(caps.privateDesktopBridge, false);
  assert.deepEqual(caps.discoveryModes, []);
});

test('inline credential contract keeps secrets out of clear, discard and other operations', async () => {
  const { validateProviderRequest } = await import('../public/provider-management/contract.js');
  const request = { requestId: 'inline-request', draftId: 'inline-draft', draftRevision: 1, mode: 'set', input: '$INLINE_SENTINEL' };
  assert.deepEqual(validateProviderRequest('credential-stage', request), request);
  assert.equal(validateProviderRequest('credential-stage', { ...request, confirmOAuth: true }).confirmOAuth, true);
  for (const mode of ['clear', 'discard']) {
    const { input, ...safe } = { ...request, mode };
    assert.deepEqual(validateProviderRequest('credential-stage', safe), safe);
    assert.throws(() => validateProviderRequest('credential-stage', { ...safe, input }), { code: 'invalid_request' });
  }
  for (const edit of [
    { mode: 'discard', input: undefined, confirmOAuth: true },
    { mode: 'set', input: '' }, { input: 'x\nINLINE_SENTINEL' }, { input: 'x\0INLINE_SENTINEL' },
    { input: '密'.repeat(2731) }, { input: 'x'.repeat(8193) }, { confirmOAuth: false },
    { credentialState: 'saved' }, { requestId: '' }, { draftRevision: 0 },
  ]) {
    assert.throws(() => validateProviderRequest('credential-stage', { ...request, ...edit }), error =>
      error.code === 'invalid_request' && !JSON.stringify(error).includes('INLINE_SENTINEL'));
  }
  const { input, ...discard } = { ...request, mode: 'discard', confirmOAuth: true };
  assert.throws(() => validateProviderRequest('credential-stage', discard), { code: 'invalid_request' });
  assert.equal(validateProviderRequest('credential-stage', { ...request, input: 'x'.repeat(8192) }).input.length, 8192);
});

test('connection validation preserves target path distinctions', async () => {
  const { validateConnection } = await import('../public/provider-management/contract.js');
  const { targetChanged } = await import('../server/provider-config-records.js');
  const withTrailingSlash = validateConnection({ ...connection, baseUrl: connection.baseUrl + '/' });
  assert.equal(withTrailingSlash.baseUrl, connection.baseUrl + '/');
  assert.equal(targetChanged(connection, withTrailingSlash), true);
});
