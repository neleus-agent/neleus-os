/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The brain's model configuration as the user sets it in Settings > Brain: which provider row drives the
// sovereign lane, which model, the endpoint where the row needs one, and the row's key.
//
// Two files in the app's own data folder. `brain-config.json` holds what is not secret (row, model, endpoint).
// `brain-keys.enc` holds the keys, encrypted by the operating system's keystore (Electron safeStorage); when the
// keystore is unavailable a key is REFUSED rather than written in the clear. Nothing here decides policy: the
// brain is started with the matching variables (env()) and its own gate still decides whether the row may
// drive (provider scope, host allow-list, loopback pin, governed local list). A local model the user names
// here is written to a governed list in the same folder, or, when the installation provides its own list
// (NELEUS_LOCAL_MANIFEST), added to that list: the owner naming the model here is the governance act. Every
// change to a governed list is appended to `brain-config.log` in the same folder.
//
// `euOnly` is the installation's choice to use EU providers only (and this machine). Off, every provider row
// may be used; on, the brain is started with LLM_PROVIDER_SCOPE=eu. Forgetting the model keeps that choice.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MODEL_RE = /^[\w./:-]{1,120}$/;

// The rows whose endpoint the installation names: the local row and the rows with no built-in endpoint. Every
// other row has a built-in endpoint, and Settings cannot move it: a row's label and jurisdiction describe that
// endpoint, so a different one under the same label would be a false statement about where the data goes.
const NAMED_ENDPOINT_ROWS = new Set(['local', 'litellm-eu', 'litellm-all', 'custom']);

// The connector's own two constants (catalogue/connectors/llm/src/providers.ts: LOOPBACK_HOSTS, ENDPOINT_RULE),
// repeated because this file is CommonJS in the desktop's main process; a test holds the two copies equal.
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
const ENDPOINT_RULE = 'Accepted: http on this machine (127.0.0.1, localhost or [::1]), or https for a hosted provider.';

const envPrefix = (slug) => slug.toUpperCase().replace(/-/g, '_');

function parseHttpUrl(s) {
  try {
    const u = new URL(String(s));
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u : null;
  } catch { return null; }
}

/**
 * @param {{ dir: string, safeStorage: { isEncryptionAvailable(): boolean, encryptString(s: string): Buffer, decryptString(b: Buffer): string },
 *           fs: typeof import('node:fs'), path: typeof import('node:path'), baseEnv?: Record<string, string|undefined> }} deps
 */
function createBrainConfig({ dir, safeStorage, fs, path, baseEnv = process.env }) {
  const CONFIG = () => path.join(dir, 'brain-config.json');
  const KEYS = () => path.join(dir, 'brain-keys.enc');
  const LOCAL_LIST = () => path.join(dir, 'local-models.json');
  const LOG = () => path.join(dir, 'brain-config.log');

  function audit(entry) {
    try { fs.appendFileSync(LOG(), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n'); } catch {}
  }

  /** Add `model` to the installation's governed list for the text role; null on success, else an error sentence. */
  function addToInstallationList(file, model) {
    let list;
    try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return `The governed list of local models (${file}) could not be read, so the model was not added.`; }
    if (list?.schemaVersion !== 1 || !Array.isArray(list.models)) return `The governed list of local models (${file}) is not a list this app can add to.`;
    const hit = list.models.find((x) => x && x.id === model);
    if (hit && ['PLANNED', 'ACTIVE'].includes(String(hit.status)) && Array.isArray(hit.roles) && hit.roles.includes('text')) return null;
    if (hit) return `"${model}" is on the governed list with status ${hit.status} or without the text role; change it there.`;
    list.models.push({ id: model, roles: ['text'], status: 'ACTIVE', source: 'settings', addedAt: new Date().toISOString() });
    fs.writeFileSync(file, JSON.stringify(list, null, 2));
    audit({ action: 'governed-list-add', list: 'installation', file, model });
    return null;
  }

  function readConfig() {
    try { const c = JSON.parse(fs.readFileSync(CONFIG(), 'utf8')); return c && typeof c === 'object' ? c : {}; } catch { return {}; }
  }
  function readKeys() {
    try {
      if (!safeStorage.isEncryptionAvailable()) return {};
      const k = JSON.parse(safeStorage.decryptString(fs.readFileSync(KEYS())));
      return k && typeof k === 'object' ? k : {};
    } catch { return {}; }
  }
  function writeKeys(keys) {
    fs.mkdirSync(dir, { recursive: true });
    if (!Object.keys(keys).length) { try { fs.unlinkSync(KEYS()); } catch {} return; }
    fs.writeFileSync(KEYS(), safeStorage.encryptString(JSON.stringify(keys)), { mode: 0o600 });
  }

  /** What Settings shows: never a key, only whether the row holds one. */
  function summary() {
    const c = readConfig();
    const keys = readKeys();
    return {
      provider: c.provider || null, model: c.model || null, baseUrl: c.baseUrl || null,
      hasKey: !!(c.provider && keys[c.provider]), keystore: safeStorage.isEncryptionAvailable(),
      governedList: baseEnv.NELEUS_LOCAL_MANIFEST ? 'installation' : 'settings',
      euOnly: c.euOnly === true,
    };
  }

  /**
   * Save a configuration. `key` replaces the row's key when given (an empty string keeps the stored one);
   * `clear: true` forgets the configuration and every stored key (the EU-only choice stays). Returns { ok } or { error }.
   */
  function save({ provider, model, baseUrl, key, clear } = {}) {
    if (clear) {
      const euOnly = readConfig().euOnly === true;
      try { fs.unlinkSync(CONFIG()); } catch {}
      try { fs.unlinkSync(KEYS()); } catch {}
      if (euOnly) { try { fs.writeFileSync(CONFIG(), JSON.stringify({ euOnly: true }, null, 2)); } catch {} }
      return { ok: true };
    }
    const slug = String(provider || '').trim().toLowerCase();
    if (!SLUG_RE.test(slug)) return { error: 'Pick a provider.' };
    const m = String(model || '').trim();
    if (!MODEL_RE.test(m)) return { error: 'Name the model (letters, digits and . / : - _ only).' };
    let url = null;
    if (baseUrl != null && String(baseUrl).trim()) {
      const u = parseHttpUrl(String(baseUrl).trim());
      if (!u) return { error: 'The endpoint must be an http(s) URL, for example http://127.0.0.1:11434/v1.' };
      if (!NAMED_ENDPOINT_ROWS.has(slug)) return { error: 'This provider has its own endpoint, which cannot be changed here. To use another endpoint, pick the "OpenAI-compatible endpoint" row.' };
      // What the brain's gate refuses before every turn is refused here, at save, in the same words (the
      // connector's hostRefusal): the local row off this machine, and plain http to another machine.
      const loopback = LOOPBACK_HOSTS.includes(u.hostname.toLowerCase());
      if (slug === 'local' && !loopback) return { error: 'The local row is the model server on this machine: its endpoint must be on 127.0.0.1, localhost or [::1]. For a server on another machine, pick the "OpenAI-compatible endpoint" row and give its https address.' };
      if (u.protocol !== 'https:' && !loopback) return { error: `An endpoint on another machine must be https, so the key and the prompts do not travel unencrypted. ${ENDPOINT_RULE}` };
      url = u.toString().replace(/\/+$/, '');
    }
    const k = typeof key === 'string' ? key.trim() : '';
    if (/[\r\n]/.test(k) || k.length > 1000) return { error: 'That key does not look like an API key.' };
    const keys = readKeys();
    if (k) {
      if (!safeStorage.isEncryptionAvailable()) return { error: 'This system offers no encrypted store for the key, so it was not saved.' };
      keys[slug] = k;
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      writeKeys(keys);
      if (slug === 'local' && baseEnv.NELEUS_LOCAL_MANIFEST) {
        const listErr = addToInstallationList(baseEnv.NELEUS_LOCAL_MANIFEST, m);
        if (listErr) return { error: listErr };
      } else if (slug === 'local') {
        fs.writeFileSync(LOCAL_LIST(), JSON.stringify({ schemaVersion: 1, models: [{ id: m, roles: ['text'], status: 'ACTIVE', source: 'settings' }] }, null, 2));
        audit({ action: 'governed-list-set', list: 'settings', file: LOCAL_LIST(), model: m });
      }
      fs.writeFileSync(CONFIG(), JSON.stringify({ provider: slug, model: m, baseUrl: url, ...(readConfig().euOnly === true ? { euOnly: true } : {}) }, null, 2));
    } catch (e) { return { error: `Could not save: ${e.code || e.message}` }; }
    return { ok: true };
  }

  /** Use EU providers only (and this machine), or every provider row. Kept beside the model configuration. */
  function setEuOnly(on) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const c = readConfig();
      if (on === true) c.euOnly = true; else delete c.euOnly;
      fs.writeFileSync(CONFIG(), JSON.stringify(c, null, 2));
    } catch (e) { return { error: `Could not save: ${e.code || e.message}` }; }
    audit({ action: 'provider-scope', euOnly: on === true });
    return { ok: true };
  }

  /**
   * The variables the brain is started with, on top of its own environment. Empty when nothing is
   * configured here, so an installation configured through .env keeps working untouched.
   */
  function env() {
    const c = readConfig();
    const scope = c.euOnly === true ? { LLM_PROVIDER_SCOPE: 'eu' } : {};
    const slug = String(c.provider || '');
    if (!SLUG_RE.test(slug) || !MODEL_RE.test(String(c.model || ''))) return scope;
    const P = envPrefix(slug);
    const keys = readKeys();
    const out = { ...scope, NELEUS_RUNTIME_MODEL: `${slug}/${c.model}`, [`${P}_DEFAULT_MODEL`]: c.model };
    const key = keys[slug] || (slug === 'local' ? 'local' : '');
    if (key) out[`${P}_API_KEY`] = key;
    if (c.baseUrl && NAMED_ENDPOINT_ROWS.has(slug)) {
      out[`${P}_BASE_URL`] = c.baseUrl;
      // A row with no built-in endpoint needs its host allowed; the user naming the endpoint here is that act.
      // The local row ignores host lists (its destination is loopback, whatever the URL says).
      const u = parseHttpUrl(c.baseUrl);
      if (slug !== 'local' && u) out[`${P}_ALLOWED_HOSTS`] = u.host.toLowerCase();
    }
    if (slug === 'local' && !baseEnv.NELEUS_LOCAL_MANIFEST) out.NELEUS_LOCAL_MANIFEST = LOCAL_LIST();
    return out;
  }

  return { summary, save, setEuOnly, env };
}

module.exports = { createBrainConfig, LOOPBACK_HOSTS, ENDPOINT_RULE };
