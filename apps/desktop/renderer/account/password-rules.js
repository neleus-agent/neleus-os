/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The rules a new password must meet, as the API enforces them (apps/api/src/utils/password.ts and the
// change-password validator), stated once for the "Change password" form: the sentence the form shows and the
// check it runs before it sends anything. Pure, so a test holds these rules equal to the API's.

export const SPECIAL_CHARACTERS = '!@#$%^&*(),.?":{}|<>';
export const MIN_LENGTH = 8;

export const PASSWORD_RULES = `At least ${MIN_LENGTH} characters, with an upper case letter, a lower case letter, a number and one of these characters: ${SPECIAL_CHARACTERS.split('').join(' ')}`;

/** What `password` still lacks, in plain words; an empty list when it meets the rules. */
export function passwordProblems(password) {
  const p = String(password ?? '');
  const lacks = [];
  if (p.length < MIN_LENGTH) lacks.push(`at least ${MIN_LENGTH} characters`);
  if (!/[A-Z]/.test(p)) lacks.push('an upper case letter');
  if (!/[a-z]/.test(p)) lacks.push('a lower case letter');
  if (!/[0-9]/.test(p)) lacks.push('a number');
  if (![...p].some((c) => SPECIAL_CHARACTERS.includes(c))) lacks.push('one of the listed characters');
  return lacks;
}

/**
 * The form's own check before anything is sent: null when the three fields may go to the API, else the sentence
 * to show. The API checks again; this only spares a round trip and a counted attempt.
 */
export function changeProblem(current, next, again) {
  if (!current) return 'Type your current password.';
  if (!next) return 'Type a new password.';
  if (next !== again) return 'The two new passwords are not the same.';
  const lacks = passwordProblems(next);
  if (lacks.length) return `The new password still needs ${lacks.join(', ')}.`;
  if (next === current) return 'The new password is the same as the current one.';
  return null;
}

/** The sentence for a refusal the API gave ({ status, error }). */
export function refusalText(r) {
  if (r && r.status === 429) return 'Too many attempts. Wait a few minutes, then try again.';
  if (r && /current password is incorrect/i.test(String(r.error || ''))) return 'The current password is incorrect. Nothing was changed.';
  return 'The password was not changed. ' + ((r && r.error) || '');
}

export const CHANGED_TEXT = 'Your password is changed. This account is now signed out on this computer, and its quick sign-in is removed. A session on another computer ends within an hour. Sign in again with the new password. If this is the account setup created, the file secrets/owner-password still holds the first password, which no longer works.';
