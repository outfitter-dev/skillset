import { describe, expect, test } from 'bun:test';

import { toRepoPath } from '../lib/decision-map.ts';

describe('toRepoPath', () => {
  test('keeps drafts/ in draft ADR references', () => {
    expect(
      toRepoPath('/repo/docs/adrs/drafts/20260604-first-class-sets.md', '/repo')
    ).toBe('docs/adrs/drafts/20260604-first-class-sets.md');
  });

  test('stores native separators as forward slashes', () => {
    expect(
      toRepoPath('/repo/docs\\development\\features\\hook-guardrails.md', '/repo')
    ).toBe('docs/development/features/hook-guardrails.md');
  });
});
