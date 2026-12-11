/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// What setup's last step expects of the database it just set up. An install holds exactly one tenant and
// at least one owner, always. Exactly one user (who is that owner) holds only on the FIRST install: once
// the owner has added people, a re-run (an update, a key rotation) must not fail because they exist.
// Returns null when the counts are right, or the sentence to fail with.
export function installCountsProblem({ groups, users, owners }, { firstInstall }) {
  if (groups !== 1 || owners < 1) {
    return `expected one tenant and at least one owner; found ${groups} tenant(s) and ${owners} owner(s)`;
  }
  if (firstInstall && (users !== 1 || owners !== 1)) {
    return `a first install holds one user, who is the owner; found ${users} user(s) and ${owners} owner(s)`;
  }
  return null;
}

/**
 * Setup's owner step: what to tell the seed about the owner's password.
 *   storedPassword  secrets/owner-password, or undefined
 *   ownerExists     the database already holds a user with the owner's email
 * Returns { pass, write }: pass = 'stored' (seed with secrets/owner-password), 'generate' (seed with a new password,
 * then write it to secrets/owner-password) or 'none' (seed leaves the password alone).
 * A stored password with no owner in the database (a fresh database beside a kept secrets/ folder) seeds the owner
 * WITH the stored password. Without it the seed would make a password of its own that secrets/ never learns, and the
 * owner could not log in with the one setup says is theirs.
 * An owner who is already in the database keeps the password they have, with or without the file: the file holds
 * only the first password, so an owner who changed theirs in the app may well have deleted it, and a later setup
 * run must not answer that by setting a new password.
 */
export function ownerPasswordPlan({ storedPassword, ownerExists }) {
  if (ownerExists) return { pass: 'none', write: false };
  if (storedPassword) return { pass: 'stored', write: false };
  return { pass: 'generate', write: true };
}
