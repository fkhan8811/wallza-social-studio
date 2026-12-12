import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

// Exercise the actual provider with transport and unrelated framework dependencies stubbed.
const path = process.argv[2] || 'libraries/nestjs-libraries/src/integrations/social/dev.to.provider.ts';
const source = readFileSync(path, 'utf8')
  .replace(/import[\s\S]*?from ['"][^'"]+['"];\n/g, '')
  .replace(/^  @Tool.*\n/gm, '')
  .replace('export class DevToProvider', 'class DevToProvider');
const js = stripTypeScriptTypes(source) + '\nthis.Provider = DevToProvider;';
function provider(fetch) {
  const context = vm.createContext({
    Buffer, fetch, SocialAbstract: class {}, DevToSettingsDto: class {},
    dayjs: () => ({ add: () => ({ unix: () => 100 }), unix: () => 0 }),
  });
  vm.runInContext(js, context);
  return new context.Provider();
}
const code = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
test('rejects malformed credential payload without a request', async () => {
  const p = provider(() => { throw new Error('must not request'); });
  assert.equal(await p.authenticate({ code: 'not-json' }), 'Invalid credentials');
  for (const apiKey of ['', '  ', null, 42]) {
    assert.equal(await p.authenticate({ code: code({ apiKey }) }), 'Invalid credentials');
  }
});
test('rejects revoked keys and API failures even with profile-like bodies', async () => {
  for (const status of [401, 403, 429, 500]) {
    const p = provider(async () => ({ ok: false, status, json: async () => ({ id: 1, name: 'Wallza', username: 'wallza' }) }));
    assert.equal(await p.authenticate({ code: code({ apiKey: 'test-key' }) }), 'Invalid credentials');
  }
});
test('rejects missing or malformed account identities', async () => {
  for (const body of [{}, { id: 0, name: 'x', username: 'x' }, { id: 1, name: 'x' }, { id: 1, name: 'x', username: ' ' }]) {
    const p = provider(async () => ({ ok: true, json: async () => body }));
    assert.equal(await p.authenticate({ code: code({ apiKey: 'test-key' }) }), 'Invalid credentials');
  }
});
test('handles network and invalid JSON failures', async () => {
  for (const fetch of [async () => { throw new Error('offline'); }, async () => ({ ok: true, json: async () => { throw new Error('bad JSON'); } })]) {
    assert.equal(await provider(fetch).authenticate({ code: code({ apiKey: 'test-key' }) }), 'Invalid credentials');
  }
});
test('connects a valid profile using normalized key and string account ID', async () => {
  const p = provider(async (url, options) => {
    assert.equal(url, 'https://dev.to/api/users/me');
    assert.equal(options.headers['api-key'], 'test-key');
    return { ok: true, json: async () => ({ id: 123, name: 'Wallza', username: 'wallza', profile_image: null }) };
  });
  const result = await p.authenticate({ code: code({ apiKey: ' test-key ' }) });
  assert.equal(result.id, '123');
  assert.equal(result.accessToken, 'test-key');
  assert.equal(result.username, 'wallza');
  assert.equal(result.picture, '');
});
