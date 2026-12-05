import { describe, expect, it } from 'vitest';

import { safeRedirect } from './safeRedirect';

describe('safeRedirect', () => {
  it('passes ordinary in-app paths through', () => {
    expect(safeRedirect('/timeline')).toBe('/timeline');
    expect(safeRedirect('/asset/crypto-flr')).toBe('/asset/crypto-flr');
    expect(safeRedirect('/history?range=1y')).toBe('/history?range=1y');
    expect(safeRedirect('/basis#lots')).toBe('/basis#lots');
  });

  it('decodes before validating, so encoding cannot smuggle a target past it', () => {
    expect(safeRedirect('%2Ftimeline')).toBe('/timeline');
    // The dangerous case: `//evil` hidden behind percent-encoding.
    expect(safeRedirect('%2F%2Fevil.example')).toBe('/');
  });

  it('falls back to / for empty and missing input', () => {
    expect(safeRedirect(null)).toBe('/');
    expect(safeRedirect(undefined)).toBe('/');
    expect(safeRedirect('')).toBe('/');
  });

  it('rejects absolute URLs', () => {
    expect(safeRedirect('https://evil.example')).toBe('/');
    expect(safeRedirect('http://evil.example/timeline')).toBe('/');
    expect(safeRedirect('javascript:alert(1)')).toBe('/');
    expect(safeRedirect('data:text/html,<script>')).toBe('/');
  });

  it('rejects protocol-relative URLs', () => {
    expect(safeRedirect('//evil.example')).toBe('/');
    expect(safeRedirect('//evil.example/timeline')).toBe('/');
  });

  /**
   * The regression this module was written for. Every one of these was accepted
   * by the previous `/^\/(?!\/)/` check, and each is a working cross-origin
   * redirect once a URL parser normalises the backslash to a slash.
   */
  it('rejects the backslash bypass', () => {
    expect(safeRedirect('/\\evil.example')).toBe('/');
    expect(safeRedirect('/\\/evil.example')).toBe('/');
    expect(safeRedirect('\\\\evil.example')).toBe('/');
    expect(safeRedirect('/\\\\evil.example')).toBe('/');
    expect(safeRedirect('%2F%5Cevil.example')).toBe('/');
  });

  /**
   * Browsers strip tab, LF and CR from URLs before parsing, so a filter looking
   * at the string with them still in it is not looking at what will be
   * navigated to.
   */
  it('rejects control characters and whitespace', () => {
    expect(safeRedirect('/\t/evil.example')).toBe('/');
    expect(safeRedirect('/\n/evil.example')).toBe('/');
    expect(safeRedirect('/\r\n/evil.example')).toBe('/');
    expect(safeRedirect('/ /evil.example')).toBe('/');
    expect(safeRedirect('/\u0000evil')).toBe('/');
    expect(safeRedirect('/%09%2Fevil.example')).toBe('/');
  });

  it('rejects malformed percent-encoding instead of throwing', () => {
    expect(safeRedirect('%')).toBe('/');
    expect(safeRedirect('%zz')).toBe('/');
    expect(safeRedirect('/%E0%A4%A')).toBe('/');
  });

  it('never returns anything but a single-slash-prefixed path', () => {
    const hostile = [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '\\/evil.example',
      '/../../etc/passwd',
      '/..\\..\\evil',
      'timeline',
      './timeline',
      '../timeline',
      '%2F%2Fevil',
      '/\tevil',
    ];
    for (const input of hostile) {
      const result = safeRedirect(input);
      expect(result.startsWith('/')).toBe(true);
      expect(result.startsWith('//')).toBe(false);
      expect(result).not.toMatch(/evil/);
    }
  });

  it('normalises dot segments rather than passing them along', () => {
    // Harmless for a client-side router, but the contract is "a clean path".
    expect(safeRedirect('/a/../timeline')).toBe('/timeline');
  });
});
