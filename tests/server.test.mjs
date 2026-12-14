import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../backend/server.mjs';

test('API health, registration, login, and model discovery', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'nepse-test-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'frontend'), { recursive: true });
  mkdirSync(join(root, 'models', 'lstm', 'TEST'), { recursive: true });
  mkdirSync(join(root, 'models', 'arima', 'TEST'), { recursive: true });
  writeFileSync(join(root, 'frontend', 'index.html'), '<h1>Test</h1>');
  writeFileSync(join(root, 'models', 'lstm', 'TEST', 'LSTM_model.keras'), 'placeholder');
  writeFileSync(join(root, 'models', 'arima', 'TEST', 'ARIMA_model.pkl'), 'placeholder');
  const { server } = createApp({ rootDir: root, tokenSecret: 'test-secret-with-at-least-thirty-two-characters' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const health = await fetch(`${base}/api/health`).then((response) => response.json());
  assert.equal(health.status, 'ok'); assert.equal(health.models, 1);

  const registration = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Test User', email: 'test@example.com', password: 'SecurePass9' }) });
  assert.equal(registration.status, 201);
  const auth = await registration.json(); assert.equal(auth.user.role, 'user'); assert.ok(auth.token);

  const companies = await fetch(`${base}/api/companies`, { headers: { authorization: `Bearer ${auth.token}` } });
  const registry = await companies.json(); assert.equal(companies.status, 200); assert.deepEqual(registry.companies[0], { symbol: 'TEST', lstm: true, arima: true });
});
