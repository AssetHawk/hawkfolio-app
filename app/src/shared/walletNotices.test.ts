import { describe, expect, it } from 'vitest';
import { WALLET_NOTICES, WALLET_NOTICE_COPY } from './portfolio';

/**
 * A notice code with no wording renders as nothing, which is worse than the
 * generic line it replaces: the user gets an empty wallet and no explanation at
 * all. `Record<WalletNotice, …>` makes that a compile error, and this makes it a
 * test failure too — the copy is the entire feature, so it is worth both.
 */
describe('wallet notices', () => {
  it('has copy for every code, and no copy for a code that does not exist', () => {
    expect(Object.keys(WALLET_NOTICE_COPY).sort()).toEqual([...WALLET_NOTICES].sort());
  });

  it('has non-empty title and detail for every notice', () => {
    for (const code of WALLET_NOTICES) {
      const copy = WALLET_NOTICE_COPY[code];
      expect(copy.title.trim(), `${code} title`).not.toBe('');
      expect(copy.detail.trim(), `${code} detail`).not.toBe('');
    }
  });

  // The card renders `{title}. {detail}`, so a trailing full stop would double up.
  it('has titles with no trailing punctuation', () => {
    for (const code of WALLET_NOTICES) {
      expect(WALLET_NOTICE_COPY[code].title, `${code} title`).not.toMatch(/[.!?]$/);
    }
  });

  // The whole point of this notice is telling the user what to do instead. If
  // that instruction ever gets edited out, the notice is just a nicer shrug.
  it('points the never-used notice at an extended key', () => {
    const { detail } = WALLET_NOTICE_COPY.btcAddressNeverUsed;
    expect(detail).toMatch(/ypub/);
    expect(detail).toMatch(/zpub/);
    expect(detail).toMatch(/xpub/);
  });
});
