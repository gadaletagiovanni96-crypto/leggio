import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { app, useCollections } = require('../server.js');
const { fakeCollections } = require('./fake-mongo.cjs');

async function withServer(fn) {
  useCollections(fakeCollections());
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const call = async (method, url, body, token) => {
    const r = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  try { await fn(call); } finally { server.close(); }
}

test('account: registrazione, accesso, errori', async () => {
  await withServer(async (call) => {
    assert.deepEqual((await call('GET', '/api/status')).body, { sync: true, accounts: true });
    assert.equal((await call('POST', '/api/auth/register', { email: 'x', password: '12345678' })).status, 400);
    assert.equal((await call('POST', '/api/auth/register', { email: 'a@b.it', password: 'corta' })).status, 400);
    const reg = await call('POST', '/api/auth/register', { email: 'Mario@Esempio.it', password: 'segreta123', name: 'Mario' });
    assert.equal(reg.status, 201);
    assert.equal(reg.body.user.email, 'mario@esempio.it');
    assert.equal(reg.body.user.passwordHash, undefined);
    assert.equal((await call('POST', '/api/auth/register', { email: 'mario@esempio.it', password: 'altra12345' })).status, 409);
    assert.equal((await call('POST', '/api/auth/login', { email: 'mario@esempio.it', password: 'sbagliata' })).status, 401);
    const login = await call('POST', '/api/auth/login', { email: 'MARIO@esempio.it', password: 'segreta123' });
    assert.equal(login.status, 200);
    assert.equal((await call('GET', '/api/auth/me', null, login.body.token)).body.user.name, 'Mario');
    assert.equal((await call('GET', '/api/auth/me', null, 'token-falso')).status, 401);
    await call('POST', '/api/auth/logout', null, login.body.token);
    assert.equal((await call('GET', '/api/auth/me', null, login.body.token)).status, 401);
    assert.equal((await call('GET', '/api/auth/me', null, reg.body.token)).status, 200); // l'altra sessione resta valida
  });
});

test('sincronizzazione: dati separati per utente, vince la modifica più recente', async () => {
  await withServer(async (call) => {
    const a = (await call('POST', '/api/auth/register', { email: 'a@a.it', password: 'password1' })).body.token;
    const b = (await call('POST', '/api/auth/register', { email: 'b@b.it', password: 'password2' })).body.token;
    assert.equal((await call('GET', '/api/sync/songs?since=0')).status, 401);
    await call('PUT', '/api/sync/songs', { items: [{ id: 's1', title: 'Di A', updatedAt: 100 }] }, a);
    await call('PUT', '/api/sync/songs', { items: [{ id: 's1', title: 'Di B (stesso id)', updatedAt: 100 }] }, b);
    await call('PUT', '/api/sync/songs', { items: [{ id: 's1', title: 'Vecchio', updatedAt: 50 }] }, a);
    let r = (await call('GET', '/api/sync/songs?since=0', null, a)).body;
    assert.deepEqual(r.items.map((x) => x.title), ['Di A']);
    assert.equal(r.items[0].userId, undefined);
    assert.deepEqual((await call('GET', '/api/sync/songs?since=0', null, b)).body.items.map((x) => x.title), ['Di B (stesso id)']);
    const since = r.serverTime;
    await new Promise((res) => setTimeout(res, 5));
    await call('PUT', '/api/sync/songs', { items: [{ id: 's1', title: 'Nuovo', updatedAt: 200, extra: 'no' }] }, a);
    r = (await call('GET', `/api/sync/songs?since=${since}`, null, a)).body;
    assert.deepEqual(r.items.map((x) => x.title), ['Nuovo']);
    assert.equal(r.items[0].extra, undefined);
  });
});

test('cambio password chiude le altre sessioni', async () => {
  await withServer(async (call) => {
    const t1 = (await call('POST', '/api/auth/register', { email: 'c@c.it', password: 'password1' })).body.token;
    const t2 = (await call('POST', '/api/auth/login', { email: 'c@c.it', password: 'password1' })).body.token;
    assert.equal((await call('POST', '/api/auth/password', { oldPassword: 'x', newPassword: 'nuovapass1' }, t1)).status, 400);
    assert.equal((await call('POST', '/api/auth/password', { oldPassword: 'password1', newPassword: 'nuovapass1' }, t1)).status, 200);
    assert.equal((await call('GET', '/api/auth/me', null, t2)).status, 401);
    assert.equal((await call('GET', '/api/auth/me', null, t1)).status, 200);
    assert.equal((await call('POST', '/api/auth/login', { email: 'c@c.it', password: 'nuovapass1' })).status, 200);
  });
});
