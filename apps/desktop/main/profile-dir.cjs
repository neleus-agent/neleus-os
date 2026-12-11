/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The app's profile folder, one per install.
//
// The desktop keeps the stored session, quick sign-in, the window state and the model configuration in its
// profile folder (Electron's userData). By default that is one folder per operating-system user for every
// copy of the app, so a second install on the same account would greet with the first install's member and
// offer that member's quick sign-in. So setup records a profile name of its own in the install's `.env`
// (NELEUS_PROFILE) when it writes that file, and the app uses the folder of that name. An install whose
// `.env` names none keeps the default folder: nothing it already stored is moved or dropped.
//
// No Electron here: the two functions are pure, so a test drives them, and setup (ESM) imports them too.
'use strict';

const PREFIX = 'neleus-';
// A folder name, never a path: lower-case letters, digits and dashes, 3 to 63 characters.
const NAME_RE = /^[a-z0-9][a-z0-9-]{2,62}$/;
// Names Windows keeps for devices, which cannot be folders there.
const DEVICE_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

/** A new profile name for an install: the product name and 12 random hex characters. */
function newProfileName(randomBytes = require('node:crypto').randomBytes) {
  return PREFIX + randomBytes(6).toString('hex');
}

/** The recorded value as a folder name, or null when it is empty or not a plain folder name. */
function profileFolder(value) {
  const v = String(value ?? '').trim();
  return NAME_RE.test(v) && !DEVICE_RE.test(v) ? v : null;
}

module.exports = { newProfileName, profileFolder };
