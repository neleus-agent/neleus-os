/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Spreadsheet/CSV cell sanitisation — formula (CSV) injection defence. No DB.
 */
import { describe, it, expect } from 'vitest';
import { neutralizeFormula, csvField, xlsxCell } from '../../utils/cellSanitizer';

describe('neutralizeFormula', () => {
  it.each(['=cmd', '+1+1', '-2', '@SUM(A1)', '\tfoo', '\rbar'])(
    'prefixes a leading-trigger value (%j) with a single quote',
    (input) => {
      expect(neutralizeFormula(input)).toBe(`'${input}`);
    }
  );

  it('leaves a safe value untouched', () => {
    expect(neutralizeFormula('Acme Corp')).toBe('Acme Corp');
    expect(neutralizeFormula('a=b')).toBe('a=b'); // trigger not first → safe
    expect(neutralizeFormula('')).toBe('');
  });
});

describe('csvField', () => {
  it('neutralises a formula AND keeps it unquoted when no CSV-special chars', () => {
    expect(csvField('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
  });

  it('neutralises a bare formula', () => {
    expect(csvField('=1+1')).toBe(`'=1+1`);
  });

  it('RFC-4180-quotes commas, quotes, and newlines', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('he said "hi"')).toBe('"he said ""hi"""');
    expect(csvField('line1\nline2')).toBe('"line1\nline2"');
  });

  it('handles null/undefined/number/object', () => {
    expect(csvField(null)).toBe('');
    expect(csvField(undefined)).toBe('');
    expect(csvField(42)).toBe('42');
    expect(csvField({ a: 1 })).toBe('"{""a"":1}"');
  });

  it('neutralises a negative-number-looking string (defence over data fidelity)', () => {
    // A genuine negative number arrives as type number, not string, so this only fires on text.
    expect(csvField('-1, DROP')).toBe(`"'-1, DROP"`);
  });
});

describe('xlsxCell', () => {
  it('neutralises a leading trigger and passes safe strings through', () => {
    expect(xlsxCell('=cmd|calc')).toBe(`'=cmd|calc`);
    expect(xlsxCell('Normal name')).toBe('Normal name');
  });

  it('coerces null/undefined to empty string', () => {
    expect(xlsxCell(null)).toBe('');
    expect(xlsxCell(undefined)).toBe('');
  });
});
