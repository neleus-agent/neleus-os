/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The More page: one line of text and one button that opens the product website in the user's browser.
 *
 * The address is the "website" value of packages/shared/public-contact.json. The page lists nothing, installs
 * nothing and makes no request of its own.
 */
import React from 'react';
import contact from '../../../../../packages/shared/public-contact.json';

export function MorePage() {
  return (
    <div className="ov-more">
      <div className="ov-section-h">More for Neleus</div>
      <p className="muted">Modules and add-ons for Neleus are described on the Neleus website.</p>
      <button className="ov-btn" onClick={() => window.neleus?.openExternal?.(contact.website)}>Open the website</button>
    </div>
  );
}
