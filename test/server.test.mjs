import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { app, useCollections } = require('../server.js');
const { FakeCollection } = require('./fake-mongo.cjs');

test('API di sincronizzazione: vince la modifica più recente', async () => {
  useCollections({ songs: new FakeCollection(), libraries: new FakeCollection() });
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const put = (items) => fetch(`${base}/api/sync/songs`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) }).then((r) => r.json());
  try {
    assert.deepEqual(await (await fetch(`${base}/api/status`)).json(), { sync: true, auth: false });
    await put([{ id: 'a', title: 'Uno', content: '[C]ciao', updatedAt: 100 }]);
    await put([{ id: 'a', title: 'Vecchio', content: 'x', updatedAt: 50 }]); // più vecchio: ignorato
    let r = await (await fetch(`${base}/api/sync/songs?since=0`)).json();
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].title, 'Uno');
    const since = r.serverTime;
    await new Promise((res) => setTimeout(res, 5));
    await put([{ id: 'a', title: 'Nuovo', content: '[D]ciao', updatedAt: 200, dirty: 1, extra: 'no' }]);
    r = await (await fetch(`${base}/api/sync/songs?since=${since}`)).json();
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].title, 'Nuovo');
    assert.equal(r.items[0].extra, undefined);
    assert.equal(r.items[0].syncedAt, undefined);
  } finally {
    server.close();
  }
});
