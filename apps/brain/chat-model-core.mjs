/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The core's driving-model catalogue as the renderer knows it before the brain answers: empty. A pure module
// with no imports, so the desktop renderer can load it (a renderer cannot import Node builtins). The sovereign
// lane preselects no model; the brain derives its catalogue from what the installation configured
// (driving-config.mjs, chat-model-select.mjs) and states it in its /api/health answer.
export const CORE_CHAT_MODEL_CATALOGUE = {
  neleus: [],
};
