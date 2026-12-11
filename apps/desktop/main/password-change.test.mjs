/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Change password in the app: the form's rules, the typed channel, and what happens to the session.
// Run: node --test apps/desktop/main/password-change.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import sidecarClient from './sidecar-client.cjs';
import { SPECIAL_CHARACTERS, MIN_LENGTH, PASSWORD_RULES, passwordProblems, changeProblem, refusalText, CHANGED_TEXT } from '../renderer/account/password-rules.js';

const { createSidecarClient } = sidecarClient;
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const GOOD = 'Correct-horse9!';

test('the rules the form shows are the rules the API enforces', () => {
  const api = read('../../api/src/utils/password.ts');
  const special = /if \(!\/\[(.+)\]\/\.test\(password\)\) \{\s+errors\.push\('Password must contain at least one special character'\)/.exec(api);
  assert.ok(special, 'the API still states its special characters as one character class');
  assert.equal(special[1], SPECIAL_CHARACTERS, 'the same special characters');
  assert.match(api, new RegExp(`password\\.length < ${MIN_LENGTH}\\b`), 'the same minimum length');
  for (const cls of ['[A-Z]', '[a-z]', '[0-9]']) assert.ok(api.includes(`!/${cls}/.test(password)`), `the API asks for ${cls}`);
  for (const c of SPECIAL_CHARACTERS) assert.ok(PASSWORD_RULES.includes(c), `the sentence lists ${c}`);
  assert.match(PASSWORD_RULES, /^At least 8 characters, with an upper case letter, a lower case letter, a number and one of these characters:/);
});

test('the form refuses a weak or mistyped new password itself, in plain words', () => {
  assert.deepEqual(passwordProblems(GOOD), []);
  assert.deepEqual(passwordProblems('short1!'), ['at least 8 characters', 'an upper case letter']);
  assert.deepEqual(passwordProblems('alllowercase'), ['an upper case letter', 'a number', 'one of the listed characters']);
  assert.deepEqual(passwordProblems('Has-dash-only9'), ['one of the listed characters'], 'a dash is not one of the API\'s characters');
  assert.equal(changeProblem('', GOOD, GOOD), 'Type your current password.');
  assert.equal(changeProblem('old', '', ''), 'Type a new password.');
  assert.equal(changeProblem('old', GOOD, GOOD + 'x'), 'The two new passwords are not the same.');
  assert.equal(changeProblem('old', 'weakpass', 'weakpass'), 'The new password still needs an upper case letter, a number, one of the listed characters.');
  assert.equal(changeProblem(GOOD, GOOD, GOOD), 'The new password is the same as the current one.');
  assert.equal(changeProblem('old', GOOD, GOOD), null);
});

test('a refusal and the success are said plainly; the success names the stale first-password file', () => {
  assert.equal(refusalText({ status: 400, error: 'Current password is incorrect' }), 'The current password is incorrect. Nothing was changed.');
  assert.equal(refusalText({ status: 429, error: 'Too many login attempts. Please try again later.' }), 'Too many attempts. Wait a few minutes, then try again.');
  assert.equal(refusalText({ status: 400, error: 'newPassword: Password must contain at least one number' }), 'The password was not changed. newPassword: Password must contain at least one number');
  assert.match(CHANGED_TEXT, /signed out on this computer/);
  assert.match(CHANGED_TEXT, /another computer ends within an hour/);
  assert.match(CHANGED_TEXT, /quick sign-in is removed/);
  assert.match(CHANGED_TEXT, /secrets\/owner-password still holds the first password, which no longer works/);
});

// A stand-in API: answers change-password as the real one does (200, or 400 with its error), and records the call.
function fakeApi(answer) {
  const calls = [];
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
        const a = answer(calls.at(-1));
        res.writeHead(a.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(a.json));
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, calls }));
  });
}
const vaultOf = (seed) => { let s = seed; return { load: () => s, save: (v) => { s = v; }, clear: () => { s = null; }, peek: () => s }; };
const SESSION = { accessToken: ['access', 1].join('-'), refreshToken: ['refresh', 1].join('-'), user: { id: 'u1', email: 'owner@example.com' } };

test('the channel sends both passwords once, as the signed-in member, and a success ends the local session', async () => {
  const api = await fakeApi(() => ({ status: 200, json: { success: true, message: 'Password changed successfully' } }));
  try {
    const vault = vaultOf({ ...SESSION });
    const client = createSidecarClient({ port: api.port, vault });
    assert.deepEqual(await client.changePassword('old-one', GOOD), { ok: true });
    assert.deepEqual(api.calls, [{ method: 'POST', url: '/api/auth/change-password', auth: 'Bearer access-1', body: { currentPassword: 'old-one', newPassword: GOOD } }]);
    assert.equal(client.status().loggedIn, false, 'the API signed the account out everywhere, so the local session ends too');
    assert.equal(vault.peek(), null, 'and no token of the old session stays stored');
  } finally { api.srv.close(); }
});

test('REFUSAL: a wrong current password, a weak new one or too many attempts change nothing and keep the session', async () => {
  const answers = [
    { status: 400, json: { success: false, error: 'Current password is incorrect' } },
    { status: 400, json: { success: false, error: 'Validation failed', meta: { errors: ['newPassword: Password must contain at least one number'] } } },
    { status: 429, json: { success: false, error: 'Too many login attempts. Please try again later.' } },
  ];
  const api = await fakeApi(() => answers.shift());
  try {
    const vault = vaultOf({ ...SESSION });
    const client = createSidecarClient({ port: api.port, vault });
    assert.deepEqual(await client.changePassword('wrong', GOOD), { ok: false, status: 400, error: 'Current password is incorrect' });
    assert.deepEqual(await client.changePassword('old-one', 'Weakpass!'), { ok: false, status: 400, error: 'newPassword: Password must contain at least one number' });
    assert.deepEqual(await client.changePassword('old-one', GOOD), { ok: false, status: 429, error: 'Too many login attempts. Please try again later.' });
    assert.equal(client.status().loggedIn, true);
    assert.equal(vault.peek().accessToken, 'access-1');
  } finally { api.srv.close(); }
  // Signed out: nothing is sent at all.
  const none = createSidecarClient({ port: 1, vault: vaultOf(null) });
  assert.equal((await none.changePassword('a', GOOD)).ok, false);
});

test('the window reaches it through a typed channel only, and a success clears this device\'s quick sign-in', () => {
  const main = read('./main.cjs');
  const handler = /ipcMain\.handle\('auth:changePassword', async \(_e, \{ currentPassword, newPassword \} = \{\}\) => \{([\s\S]*?)\n  \}\);/.exec(main);
  assert.ok(handler, 'main registers auth:changePassword');
  assert.match(handler[1], /sidecar\.changePassword\(String\(currentPassword \|\| ''\), String\(newPassword \|\| ''\)\)/);
  assert.match(handler[1], /if \(r\.ok && q && \(!q\.email \|\| q\.email === email\)\) quick\.clear\(\);/, 'never another member\'s quick sign-in');
  assert.match(handler[1], /if \(r\.ok\) await memberSync\(\);/);
  assert.ok(handler[1].indexOf('sidecar.status()') < handler[1].indexOf('sidecar.changePassword('), 'who is signed in is read before the session ends');
  assert.match(read('./preload.cjs'), /changePassword: \(currentPassword, newPassword\) => ipcRenderer\.invoke\('auth:changePassword', \{ currentPassword, newPassword \}\)/);
  const page = read('../renderer/account/account.js');
  assert.match(page, /auth\.changePassword\(current\.value, next\.value\)/, 'the page uses the typed channel');
  assert.equal(/api\('POST', '\/api\/auth\/change-password'/.test(page), false, 'and never the generic passthrough, which refuses the auth surface');
  assert.match(page, /current\.value = ''; next\.value = ''; again\.value = '';/, 'the typed passwords are dropped from the form after the call');
});
