/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Every first-party Postgres connection that carries a role password authenticates with SCRAM (SHA-256) only, and
// counts as connected only after the server has proved, in the SCRAM final message, that it holds the role's
// verifier. "Something accepts TCP on the database port" is not an identity: the server picks the auth method,
// and pg answers a cleartext request with the password itself and an MD5 request with a replayable hash of it.
// A listener that is not the database (another local account that bound the port first) would collect either.
// So: a cleartext or MD5 request is refused before anything derived from the password is sent, a server that
// reports ready without a completed SCRAM exchange (trust, or an impostor skipping auth) is refused, and the
// socket is closed in every refused case.
//
// Mechanism: pg 8.x binds its auth handlers per connection from prototype methods, so a subclass of the pg
// module's own Client replaces them. Pass the pg module the caller already resolves (the API's, setup's), so the
// class matches the Pool and adapter that construct it. A guard test drives every first-party path against a fake
// server and a real SCRAM one.
'use strict';

const tls = require('node:tls');

const REFUSED_CODE = 'NELEUS_PG_AUTH_REFUSED';
const PROVEN = Symbol('neleus.scramProven');
const byBase = new WeakMap();

function refusal(what) {
  const e = new Error(`the database server asked for ${what}; Neleus signs in to its database with SCRAM (SHA-256) only, so nothing was sent and the connection was closed. If this is your own database server, its pg_hba.conf must use scram-sha-256 for host connections`);
  e.code = REFUSED_CODE;
  return e;
}

function refuse(client, what) {
  client._handleErrorEvent(refusal(what));
  try { client.connection.stream.destroy(); } catch { /* already closed */ }
}

/** The pg module's Client, restricted to SCRAM (SHA-256) with a verified server signature. One class per pg copy. */
function scramOnlyClient(pg) {
  const Base = pg && pg.Client;
  if (typeof Base !== 'function') throw new TypeError('scramOnlyClient needs the pg module');
  if (byBase.has(Base)) return byBase.get(Base);
  class ScramOnlyClient extends Base {
    constructor(config) {
      super(config);
      // A verifying TLS connection checks the certificate against the host this client dials. pg names the host
      // to TLS only when it is a DNS name, so for an IP address Node would check the name "localhost" instead.
      const ssl = this.connection && this.connection.ssl;
      if (ssl && typeof ssl === 'object' && ssl.rejectUnauthorized !== false && !ssl.checkServerIdentity) {
        const host = this.host;
        ssl.checkServerIdentity = (_name, cert) => tls.checkServerIdentity(host, cert);
      }
    }
    _handleAuthCleartextPassword() { refuse(this, 'a cleartext password'); }
    _handleAuthMD5Password() { refuse(this, 'an MD5 password hash'); }
    _handleAuthSASLFinal(msg) {
      const started = !!this.saslSession;
      super._handleAuthSASLFinal(msg);
      // pg clears the session only after the server signature verified. A wrong signature is an impostor: pg
      // reports the error, and the socket is closed here as well.
      if (started && this.saslSession === null) this[PROVEN] = true;
      else { try { this.connection.stream.destroy(); } catch { /* already closed */ } }
    }
    _handleReadyForQuery(msg) {
      if (this._connecting && !this[PROVEN]) {
        if (!this._connectionError) refuse(this, 'no password check at all (no SCRAM (SHA-256) proof from the server)');
        return undefined;
      }
      return super._handleReadyForQuery(msg);
    }
  }
  byBase.set(Base, ScramOnlyClient);
  return ScramOnlyClient;
}

/** A pg Pool (or PrismaPg) config whose connections are all SCRAM-only. */
function scramOnlyPoolConfig(pg, config) {
  return { ...config, Client: scramOnlyClient(pg) };
}

module.exports = { REFUSED_CODE, scramOnlyClient, scramOnlyPoolConfig };
