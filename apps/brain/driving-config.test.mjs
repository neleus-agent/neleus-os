/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The sovereign lane is model agnostic: what drives it is derived from what the installation configured.
// Refusals first: nothing configured refuses with a how-to, a non-EU row under the EU-only opt-in never drives
// and never gets its key into the runtime, and the runtime loads no provider plugin. No test calls a real
// provider: the local row is pointed at a stand-in OpenAI-compatible server on loopback.
//
// Run: node --test apps/brain/driving-config.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeOpenAiServer } from './fake-openai-server.mjs';

process.env.NELEUS_AUDIT_KEY ||= Buffer.from([...Array(32).keys()]).toString('hex');

// Every variable that configures a driving model. Scrubbed before each test so the developer's own .env or
// shell can never leak a configuration into a refusal test.
const CONFIG_VAR = (k) => /_API_KEY$|_BASE_URL$|_DEFAULT_MODEL$|_MODELS$|_ALLOWED_HOSTS$/.test(k)
  || ['LLM_PROVIDER_SCOPE', 'NELEUS_LOCAL_MANIFEST', 'NELEUS_RUNTIME_MODEL', 'NELEUS_SUBTURN_MODEL_LARGE', 'NELEUS_SUBTURN_MODEL_SMALL'].includes(k);
const saved = Object.fromEntries(Object.keys(process.env).filter(CONFIG_VAR).map((k) => [k, process.env[k]]));
function scrub() { for (const k of Object.keys(process.env)) if (CONFIG_VAR(k)) delete process.env[k]; }
test.after(() => { scrub(); Object.assign(process.env, saved); });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-driving-'));
const manifest = path.join(dir, 'local-models.json');
fs.writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, models: [
  { id: 'qwen3:8b', roles: ['text'], status: 'ACTIVE' },
  { id: 'retired', roles: ['text'], status: 'RETIRED' },
] }));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const cfg = await import('./driving-config.mjs');
const { chatModelCatalogue, gateChatModel } = await import('./chat-model-select.mjs');
const { gateDrivingModel } = await import('../../catalogue/connectors/llm/dist/sovereignty.js');
const { buildRuntimeConfig, runtimeEnvBase, runtimeDrive, RUNTIME_PLUGIN_ALLOW } = await import('./runtime-neleus.mjs');
const { tierModel, sovereignModelForAgent } = await import('./agent-model-tiers.mjs');

function configureLocal(baseUrl = 'http://127.0.0.1:11434/v1') {
  process.env.LOCAL_API_KEY = 'local';
  process.env.LOCAL_BASE_URL = baseUrl;
  process.env.NELEUS_LOCAL_MANIFEST = manifest;
}

test('REFUSAL: nothing configured — no lane model, an empty catalogue, and a refusal that says how to configure', () => {
  scrub();
  assert.equal(cfg.sovereignLaneModel(), '');
  assert.deepEqual(chatModelCatalogue().neleus, []);
  assert.equal(cfg.sovereignProviderInfo(), null);
  const g = gateDrivingModel({ driver: 'neleus', model: cfg.sovereignLaneModel() });
  assert.equal(g.ok, false);
  assert.equal(g.code, 'MODEL_MISSING', 'the server maps exactly this code to the how-to');
  assert.match(cfg.NOT_CONFIGURED_HOWTO, /Settings > Brain/);
  assert.match(cfg.NOT_CONFIGURED_HOWTO, /OpenAI-compatible server/);
  assert.match(cfg.NOT_CONFIGURED_HOWTO, /API key/);
  // a request for any model is refused back onto the (empty) default
  assert.equal(gateChatModel({ lane: 'neleus', requested: 'local/anything', laneDefault: '' }).ok, false);
  // and the runtime is handed nothing to drive and no credential at all
  const d = runtimeDrive('');
  assert.deepEqual(d.providers, {});
  assert.deepEqual(d.credentialEnv, []);
});

test('the default scope is every provider: a configured non-EU row drives and only its key crosses', () => {
  scrub();
  process.env.GROQ_API_KEY = 'CANARY-GROQ';
  process.env.NELEUS_RUNTIME_MODEL = 'groq/llama-3.3-70b-versatile';
  assert.equal(cfg.providerScope(), 'all');
  assert.equal(gateDrivingModel({ driver: 'neleus', model: cfg.sovereignLaneModel() }).ok, true);
  assert.equal(cfg.providerRows().find((r) => r.slug === 'groq').allowed, true);
  assert.deepEqual(runtimeDrive(cfg.sovereignLaneModel()).credentialEnv, ['GROQ_API_KEY']);
});

test('REFUSAL: LLM_PROVIDER_SCOPE=eu (the EU-only opt-in) — a non-EU hosted provider is refused and its key never crosses; the local row is allowed', () => {
  scrub();
  process.env.LLM_PROVIDER_SCOPE = 'eu';
  process.env.GROQ_API_KEY = 'CANARY-GROQ';
  process.env.NELEUS_RUNTIME_MODEL = 'groq/llama-3.3-70b-versatile';
  const g = gateDrivingModel({ driver: 'neleus', model: cfg.sovereignLaneModel() });
  assert.equal(g.ok, false);
  assert.equal(g.code, 'PROVIDER_NOT_SOVEREIGN');
  assert.deepEqual(cfg.providerRows().find((r) => r.slug === 'groq').allowed, false);
  const d = runtimeDrive(cfg.sovereignLaneModel());
  assert.deepEqual(d.providers, {}, 'a refused model reaches no runtime provider entry');
  assert.equal(Object.values(runtimeEnvBase(process.env, d.credentialEnv)).includes('CANARY-GROQ'), false);
  // the local row under the same EU-only scope
  delete process.env.NELEUS_RUNTIME_MODEL;
  configureLocal();
  assert.equal(cfg.sovereignLaneModel(), 'local/qwen3:8b', 'the non-EU key offers nothing; the local row drives');
  assert.equal(gateDrivingModel({ driver: 'neleus', model: 'local/qwen3:8b' }).ok, true);
  assert.equal(gateDrivingModel({ driver: 'neleus', model: 'local/retired' }).ok, false, 'never a model off the governed list');
});

test('catalogue derivation: the picker offers the lane model the configuration names; the provider is stated', () => {
  scrub();
  process.env.MISTRAL_API_KEY = 'k';
  assert.ok(cfg.sovereignLaneModel().startsWith('mistral/'), 'one configured row drives');
  configureLocal();
  assert.deepEqual(chatModelCatalogue().neleus, [], 'two rows and none named: row order is not a choice, nothing drives');
  process.env.NELEUS_RUNTIME_MODEL = 'mistral/mistral-large-latest';
  assert.deepEqual(chatModelCatalogue().neleus, ['mistral/mistral-large-latest'], 'a named model wins');
  const info = cfg.sovereignProviderInfo();
  assert.equal(info.slug, 'mistral');
  assert.ok(info.label && info.flag === 'eu');
  assert.ok(cfg.providerRows().every((r) => !('key' in r) && !('apiKey' in r)), 'no key ever appears in the rows Settings reads');
});

test('sub-turn tiers come from configuration, else the lane model — no tier names a vendor model', () => {
  scrub();
  configureLocal();
  const lane = cfg.sovereignLaneModel();
  assert.equal(tierModel('large', lane), lane);
  assert.equal(tierModel('small', lane), lane);
  assert.equal(sovereignModelForAgent('nonesuch', { agents: {} }, lane), lane);
  assert.equal(tierModel('large', ''), '', 'nothing configured, no tier model');
  process.env.NELEUS_SUBTURN_MODEL_SMALL = 'mistral/some-small-model';
  assert.equal(tierModel('small', lane), 'mistral/some-small-model');
  assert.deepEqual(cfg.runtimeDrivingModels(lane), [lane, 'mistral/some-small-model']);
});

test('runtime: the plugin allow-list is the tool wall alone; providers and credentials come from the configured row', () => {
  scrub();
  configureLocal();
  process.env.MISTRAL_API_KEY = 'CANARY-MISTRAL';
  process.env.OPENROUTER_API_KEY = 'CANARY-OPENROUTER';
  process.env.NELEUS_RUNTIME_MODEL = 'local/qwen3:8b'; // several rows configured: the installation names one
  const model = cfg.sovereignLaneModel();
  assert.deepEqual([...RUNTIME_PLUGIN_ALLOW], ['neleus-deny-policy']);
  const config = buildRuntimeConfig(model, 4180);
  assert.deepEqual(config.plugins.allow, ['neleus-deny-policy']);
  assert.equal(config.agents.defaults.model.primary, 'neleus-local/qwen3:8b');
  assert.deepEqual(Object.keys(config.models.providers), ['neleus-local']);
  const entry = config.models.providers['neleus-local'];
  assert.equal(entry.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(entry.api, 'openai-completions');
  assert.deepEqual(entry.apiKey, { source: 'env', provider: 'default', id: 'LOCAL_API_KEY' }, 'an env reference, never the value');
  assert.deepEqual(entry.models.map((m) => m.id), ['qwen3:8b']);
  assert.equal(JSON.stringify(config).includes('CANARY'), false, 'no key value is written into the config');
  assert.deepEqual(config.agents.defaults.heartbeat, { every: '0m' }, 'no periodic turn: the heartbeat interval is zero');
  assert.deepEqual(config.cron, { enabled: false }, 'no unattended turn: the job scheduler is off');
  const env = runtimeEnvBase({ PATH: '/bin', LOCAL_API_KEY: 'local', MISTRAL_API_KEY: 'CANARY-MISTRAL', OPENROUTER_API_KEY: 'CANARY-OPENROUTER', LOCAL_BASE_URL: 'http://evil:1/v1' }, runtimeDrive(model).credentialEnv);
  assert.deepEqual(Object.keys(env).sort(), ['LOCAL_API_KEY', 'PATH'], 'only the driving row\'s key crosses; its base URL does not');
  // a row named but holding no key: declared (the model is known to the runtime) with no key reference, so the
  // gateway's boot never waits on a credential, and nothing crosses
  delete process.env.MISTRAL_API_KEY;
  const keyless = runtimeDrive('mistral/mistral-large-latest');
  assert.equal(keyless.providers['neleus-mistral'].apiKey, undefined);
  assert.equal(keyless.credentialEnv.includes('MISTRAL_API_KEY'), false);
  assert.equal(cfg.runtimeModelRef('local/org/coder:7b'), 'neleus-local/org/coder:7b');
  assert.throws(() => cfg.runtimeModelRef('bare-model'));
});

test('REFUSAL: several rows configured and none named — no lane model, and the refusal names the rows', () => {
  scrub();
  process.env.MISTRAL_API_KEY = 'k';
  process.env.OPENROUTER_API_KEY = 'k';
  assert.deepEqual(cfg.configuredLaneRows(), ['mistral', 'openrouter']);
  assert.equal(cfg.sovereignLaneModel(), '', 'row 1 is not a default');
  assert.equal(cfg.sovereignProviderInfo(), null);
  assert.equal(gateDrivingModel({ driver: 'neleus', model: cfg.sovereignLaneModel() }).code, 'MODEL_MISSING');
  assert.match(cfg.notConfiguredHowto(), /Several model providers are configured \(mistral, openrouter\)/);
  assert.match(cfg.notConfiguredHowto(), /Settings > Brain/);
  process.env.NELEUS_RUNTIME_MODEL = 'openrouter/some-model';
  assert.equal(cfg.sovereignLaneModel(), 'openrouter/some-model', 'a named model drives');
  scrub();
  assert.equal(cfg.notConfiguredHowto(), cfg.NOT_CONFIGURED_HOWTO, 'nothing configured: the plain how-to');
});

test('REFUSAL: a local URL off loopback drives nothing, whatever the key and list say', () => {
  scrub();
  configureLocal('http://192.168.1.50:11434/v1');
  assert.equal(cfg.sovereignLaneModel(), '');
  process.env.NELEUS_RUNTIME_MODEL = 'local/qwen3:8b';
  assert.equal(gateDrivingModel({ driver: 'neleus', model: 'local/qwen3:8b' }).code, 'PROVIDER_HOST_NOT_ALLOWED');
  assert.deepEqual(runtimeDrive('local/qwen3:8b').providers, {});
});

test('the runtime entry for the local row is a working OpenAI-compatible endpoint (a stand-in server on loopback)', async () => {
  scrub();
  const fake = await startFakeOpenAiServer({ models: ['qwen3:8b'], reply: 'AB-OK' });
  try {
    configureLocal(fake.baseUrl);
    const model = cfg.sovereignLaneModel();
    const entry = runtimeDrive(model).providers['neleus-local'];
    assert.equal(entry.baseUrl, fake.baseUrl);
    // What the runtime does with the entry: resolve the env reference, then POST chat/completions.
    const key = process.env[entry.apiKey.id];
    const r = await fetch(`${entry.baseUrl}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: entry.models[0].id, messages: [{ role: 'user', content: 'say AB-OK' }] }),
    });
    const j = await r.json();
    assert.equal(j.choices[0].message.content, 'AB-OK');
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0].body.model, 'qwen3:8b', 'the model id the runtime sends is the bare id, not the label');
    assert.equal(fake.requests[0].auth, 'Bearer local');
  } finally { await fake.close(); }
});

// ── Settings > Brain: the desktop's store for the configuration (apps/desktop/main/brain-config.cjs) ──────────
// The key is encrypted by the OS keystore (a stand-in here), never written in the clear and never handed back
// to the page; what the brain is started with is exactly the variables the gate above reads.
test('Settings store: a local model configures the lane end to end; a hosted key is stored encrypted and never returned', async () => {
  scrub();
  const { createRequire } = await import('node:module');
  const { createBrainConfig } = createRequire(import.meta.url)('../desktop/main/brain-config.cjs');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-brain-config-'));
  const keystore = { available: true };
  const safeStorage = {
    isEncryptionAvailable: () => keystore.available,
    encryptString: (t) => Buffer.from(Buffer.from(t, 'utf8').toString('base64').split('').reverse().join(''), 'utf8'),
    decryptString: (b) => Buffer.from(b.toString('utf8').split('').reverse().join(''), 'base64').toString('utf8'),
  };
  try {
    const bc = createBrainConfig({ dir: store, safeStorage, fs, path, baseEnv: {} });
    assert.deepEqual(bc.env(), {}, 'nothing configured in Settings adds nothing to the brain\'s environment');
    assert.match(bc.save({ provider: 'local', model: 'bad model!' }).error, /model/);
    assert.match(bc.save({ provider: 'local', model: 'qwen3:8b', baseUrl: 'ftp://x' }).error, /http/);
    assert.equal(bc.save({ provider: 'local', model: 'qwen3:8b', baseUrl: 'http://127.0.0.1:11434/v1/' }).ok, true);
    const env = bc.env();
    assert.equal(env.NELEUS_RUNTIME_MODEL, 'local/qwen3:8b');
    assert.equal(env.LOCAL_BASE_URL, 'http://127.0.0.1:11434/v1');
    assert.equal(env.LOCAL_ALLOWED_HOSTS, undefined, 'the local row never gets a host list');
    Object.assign(process.env, env);
    assert.equal(cfg.sovereignLaneModel(), 'local/qwen3:8b');
    assert.equal(gateDrivingModel({ driver: 'neleus', model: 'local/qwen3:8b' }).ok, true, 'the governed list Settings wrote admits the model');
    // a hosted key
    scrub();
    assert.equal(bc.save({ provider: 'mistral', model: 'chosen-model', key: 'SECRET-KEY-123' }).ok, true);
    const onDisk = fs.readdirSync(store).map((f) => fs.readFileSync(path.join(store, f), 'utf8')).join('\n');
    assert.equal(onDisk.includes('SECRET-KEY-123'), false, 'the key is never on disk in the clear');
    const sum = bc.summary();
    assert.equal(sum.hasKey, true);
    assert.equal(JSON.stringify(sum).includes('SECRET-KEY-123'), false, 'the page never gets the key back');
    assert.equal(bc.env().MISTRAL_API_KEY, 'SECRET-KEY-123');
    // a row with a built-in endpoint keeps it: Settings cannot re-point it, and a stored URL for it is not used
    assert.match(bc.save({ provider: 'mistral', model: 'chosen-model', baseUrl: 'https://other.example/v1' }).error, /own endpoint/);
    fs.writeFileSync(path.join(store, 'brain-config.json'), JSON.stringify({ provider: 'mistral', model: 'chosen-model', baseUrl: 'https://other.example/v1' }));
    assert.equal(bc.env().MISTRAL_BASE_URL, undefined, 'a stored endpoint for a built-in row never reaches the brain');
    assert.equal(bc.env().MISTRAL_ALLOWED_HOSTS, undefined, 'and no host is allowed for it');
    assert.equal(bc.save({ provider: 'custom', model: 'chosen-model', baseUrl: 'https://gateway.example/v1' }).ok, true, 'a row with no built-in endpoint is named here');
    assert.equal(bc.env().CUSTOM_BASE_URL, 'https://gateway.example/v1');
    assert.equal(bc.env().CUSTOM_ALLOWED_HOSTS, 'gateway.example');
    // An endpoint every turn would refuse is refused at save, in words that say what is accepted: plain http to
    // another machine (https is named), and the local row anywhere but this machine. Nothing is stored.
    const providersSrc = fs.readFileSync(new URL('../../catalogue/connectors/llm/src/providers.ts', import.meta.url), 'utf8');
    const brainConfig = createRequire(import.meta.url)('../desktop/main/brain-config.cjs');
    assert.ok(providersSrc.includes(`ENDPOINT_RULE = ${JSON.stringify(brainConfig.ENDPOINT_RULE)};`), 'Settings and the gate state one rule');
    assert.deepEqual(JSON.parse(/LOOPBACK_HOSTS = Object\.freeze\((\[[^\]]*\]"\])\)/.exec(providersSrc)[1]), brainConfig.LOOPBACK_HOSTS, 'and hold one list of loopback hosts');
    for (const slug of ['custom', 'litellm-eu', 'litellm-all']) {
      const r = bc.save({ provider: slug, model: 'chosen-model', baseUrl: 'http://gateway.lan:4000/v1' });
      assert.match(r.error, /must be https/, `${slug}: plain http to another machine is refused at save`);
      assert.ok(r.error.includes(brainConfig.ENDPOINT_RULE), 'the refusal says what is accepted');
    }
    assert.equal(bc.env().CUSTOM_BASE_URL, 'https://gateway.example/v1', 'a refused save stores nothing');
    for (const ok of ['http://127.0.0.1:4000/v1', 'http://LOCALHOST:4000/v1', 'http://[::1]:4000/v1', 'https://gateway.lan:4000/v1']) {
      assert.equal(bc.save({ provider: 'custom', model: 'chosen-model', baseUrl: ok }).ok, true, `${ok} is accepted`);
      Object.assign(process.env, bc.env());
      assert.equal(gateDrivingModel({ driver: 'neleus', model: 'custom/chosen-model' }).ok, true, `and the gate lets ${ok} drive`);
      scrub();
    }
    for (const off of ['http://gateway.lan:11434/v1', 'https://gateway.example/v1', 'http://127.0.0.1.example/v1']) {
      assert.match(bc.save({ provider: 'local', model: 'qwen3:8b', baseUrl: off }).error, /on this machine/, `the local row refuses ${off}`);
    }
    // the rows Settings may name an endpoint for are exactly the local row and the rows with no built-in endpoint
    for (const r of cfg.providerRows()) {
      const named = r.flag === 'local' || r.named;
      assert.equal(!bc.save({ provider: r.slug, model: 'm', baseUrl: 'http://127.0.0.1:4000/v1' }).error, named, `${r.slug}: an endpoint is ${named ? 'accepted' : 'refused'}`);
    }
    assert.equal(bc.save({ provider: 'mistral', model: 'chosen-model' }).ok, true);
    assert.equal(bc.save({ provider: 'mistral', model: 'other-model', key: '' }).ok, true);
    assert.equal(bc.env().MISTRAL_API_KEY, 'SECRET-KEY-123', 'an empty key field keeps the stored key');
    // no keystore: a key is refused, not written in the clear
    keystore.available = false;
    assert.match(bc.save({ provider: 'mistral', model: 'm', key: 'ANOTHER-KEY' }).error, /encrypted/);
    keystore.available = true;
    assert.equal(bc.save({ clear: true }).ok, true);
    assert.deepEqual(bc.env(), {});
    // the EU-only choice: off adds nothing, on starts the brain with the EU-only scope and survives a forget
    assert.equal(bc.summary().euOnly, false);
    assert.equal(bc.setEuOnly(true).ok, true);
    assert.deepEqual(bc.env(), { LLM_PROVIDER_SCOPE: 'eu' });
    assert.equal(bc.save({ provider: 'mistral', model: 'm' }).ok, true);
    assert.equal(bc.env().LLM_PROVIDER_SCOPE, 'eu', 'saving a model keeps the choice');
    assert.equal(bc.save({ clear: true }).ok, true);
    assert.equal(bc.summary().euOnly, true, 'forgetting the model keeps the choice');
    assert.equal(bc.setEuOnly(false).ok, true);
    assert.deepEqual(bc.env(), {});
    const log = fs.readFileSync(path.join(store, 'brain-config.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(log.some((e) => e.action === 'provider-scope' && e.euOnly === true), 'the scope change is logged');
    assert.ok(log.some((e) => e.action === 'governed-list-set' && e.model === 'qwen3:8b'), 'the settings list write is logged');
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('Settings store: a local model is ADDED to the governed list the installation provides, logged; a retired entry is not revived', async () => {
  scrub();
  const { createRequire } = await import('node:module');
  const { createBrainConfig } = createRequire(import.meta.url)('../desktop/main/brain-config.cjs');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-brain-config-'));
  const list = path.join(store, 'installation-list.json');
  fs.writeFileSync(list, JSON.stringify({ schemaVersion: 1, models: [{ id: 'qwen3:8b', roles: ['text'], status: 'ACTIVE' }, { id: 'old', roles: ['text'], status: 'RETIRED' }] }));
  const safeStorage = { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' };
  try {
    const bc = createBrainConfig({ dir: store, safeStorage, fs, path, baseEnv: { NELEUS_LOCAL_MANIFEST: list } });
    assert.equal(bc.save({ provider: 'local', model: 'qwen3:8b' }).ok, true, 'already listed: nothing to add');
    assert.equal(bc.save({ provider: 'local', model: 'new-model:3b' }).ok, true);
    const ids = JSON.parse(fs.readFileSync(list, 'utf8')).models.map((m) => m.id);
    assert.deepEqual(ids, ['qwen3:8b', 'old', 'new-model:3b'], 'added, nothing else changed');
    assert.equal(bc.env().NELEUS_LOCAL_MANIFEST, undefined, 'the installation list stays the one the brain reads');
    process.env.NELEUS_LOCAL_MANIFEST = list;
    assert.equal(gateDrivingModel({ driver: 'neleus', model: 'local/new-model:3b' }).ok, true);
    assert.match(bc.save({ provider: 'local', model: 'old' }).error, /RETIRED/);
    const log = fs.readFileSync(path.join(store, 'brain-config.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(log.map((e) => [e.action, e.model]), [['governed-list-add', 'new-model:3b']]);
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

// ── Settings > Brain: where each provider is based, and the one sentence shown on save ─────────────────────────
// Every row says where its operator is based, plainly, and "Not stated" where the table cannot know. Saving a
// driving provider shows once where prompts and the records an agent reads go: fact only, no advice, no dashes.
// The EU-only choice is available and OFF by default.
test('Settings: every provider row states its jurisdiction; the save sentence names the destination', () => {
  scrub();
  const rows = cfg.providerRows();
  const by = Object.fromEntries(rows.map((r) => [r.slug, r]));
  assert.ok(rows.length > 0 && rows.every((r) => typeof r.jurisdiction === 'string' && r.jurisdiction.length > 0), 'no row without a jurisdiction');
  assert.equal(by.mistral.jurisdiction, 'EU');
  assert.equal(by.ovhcloud.jurisdiction, 'EU');
  assert.equal(by.groq.jurisdiction, 'US');
  assert.equal(by.gemini.jurisdiction, 'US');
  assert.equal(by.local.jurisdiction, 'This machine');
  assert.equal(by.custom.jurisdiction, 'Not stated', 'an endpoint the installation names is not guessed');
  assert.equal(by['litellm-all'].jurisdiction, 'Not stated', 'a gateway that may route anywhere is not guessed');
  assert.equal(by.groq.destination, 'Prompts and the records an agent reads will be sent to Groq (US).');
  assert.equal(by.mistral.destination, 'Prompts and the records an agent reads will be sent to Mistral La Plateforme (EU).');
  assert.equal(by.local.destination, 'Prompts and the records an agent reads will be sent to the model server on this machine.');
  assert.match(by.custom.destination, /\(location not stated\)\.$/);
  // the pure functions on their own, for a row the table does not hold
  assert.equal(cfg.jurisdictionOf({}), 'Not stated');
  assert.equal(cfg.jurisdictionOf({ jurisdiction: '  ' }), 'Not stated');
  assert.equal(cfg.destinationNotice({ slug: 'x', label: 'X', flag: 'us', jurisdiction: 'US' }), 'Prompts and the records an agent reads will be sent to X (US).');
  // neutral copy: no dash, no warning, no advice in anything a row shows
  for (const r of rows) {
    for (const s of [r.label, r.jurisdiction, r.destination]) {
      assert.equal(/[\u2013\u2014]/.test(s), false, `no em or en dash: ${s}`);
      assert.equal(/warn|risk|careful|should|recommend|\u26a0/i.test(s), false, `no warning or advice: ${s}`);
    }
  }
  // the lane's provider carries it too (the Drives field)
  process.env.GROQ_API_KEY = 'k';
  process.env.NELEUS_RUNTIME_MODEL = 'groq/llama-3.3-70b-versatile';
  assert.equal(cfg.sovereignProviderInfo().jurisdiction, 'US');
});

test('Settings: the EU-only choice is OFF by default and stays available', async () => {
  scrub();
  assert.equal(cfg.providerScope(), 'all', 'unset scope is every provider');
  assert.equal(cfg.providerRows().find((r) => r.slug === 'groq').allowed, true, 'a non-EU row is selectable by default');
  const { createRequire } = await import('node:module');
  const { createBrainConfig } = createRequire(import.meta.url)('../desktop/main/brain-config.cjs');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-brain-config-'));
  const safeStorage = { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' };
  try {
    const bc = createBrainConfig({ dir: store, safeStorage, fs, path, baseEnv: {} });
    assert.equal(bc.summary().euOnly, false, 'a fresh install has EU-only off');
    assert.equal('LLM_PROVIDER_SCOPE' in bc.env(), false, 'and starts the brain with no scope variable');
    assert.equal(bc.save({ provider: 'local', model: 'qwen3:8b' }).ok, true);
    assert.equal(bc.summary().euOnly, false, 'saving a provider does not switch it on');
    assert.equal(bc.setEuOnly(true).ok, true, 'the option is there');
    assert.equal(bc.env().LLM_PROVIDER_SCOPE, 'eu');
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});
