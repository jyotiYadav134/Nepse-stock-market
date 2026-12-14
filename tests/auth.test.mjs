import test from 'node:test';
import assert from 'node:assert/strict';
import { createToken, hashPassword, validatePassword, verifyPassword, verifyToken } from '../backend/auth.mjs';

test('password hashes are salted and verifiable', () => {
  const first = hashPassword('SecurePass9');
  const second = hashPassword('SecurePass9');
  assert.notEqual(first, second);
  assert.equal(verifyPassword('SecurePass9', first), true);
  assert.equal(verifyPassword('wrong', first), false);
  assert.equal(validatePassword('SecurePass9'), true);
  assert.equal(validatePassword('weak'), false);
});

test('signed tokens reject tampering', () => {
  const secret = 'a-test-secret-with-at-least-thirty-two-characters';
  const token = createToken({ id: 7, email: 'user@example.com', role: 'user', name: 'User' }, secret);
  assert.equal(verifyToken(token, secret).sub, 7);
  assert.equal(verifyToken(`${token}x`, secret), null);
});
