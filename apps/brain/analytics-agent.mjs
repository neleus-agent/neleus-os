/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The agent the brain's analytics-read window acts as: NELEUS_ANALYTICS_ACTING_AGENT when the installation
// names one, else Neleus. ONE definition, read at call time, so the connector the brain starts, the in-process
// reads and the broker's audit note can never name different agents for the same read.
export const analyticsActingAgent = (env = process.env) => env.NELEUS_ANALYTICS_ACTING_AGENT || 'Neleus';
