import { describe, it, expect } from 'vitest';
import { resolveReviewState, isFullAccess } from './reviewState';

describe('review mode fails closed', () => {
  it('is unknown (restricted) while loading or when the request fails', () => {
    expect(resolveReviewState(false, undefined)).toBe('unknown');
    expect(resolveReviewState(false, { reviewMode: false })).toBe('unknown');
    expect(resolveReviewState(true, undefined)).toBe('unknown');
    expect(isFullAccess('unknown')).toBe(false);
  });
  it('is review for the review account and never gets full access', () => {
    expect(resolveReviewState(true, { reviewMode: true })).toBe('review');
    expect(isFullAccess('review')).toBe(false);
  });
  it('grants full access only after the server confirms a normal account', () => {
    expect(resolveReviewState(true, { reviewMode: false })).toBe('normal');
    expect(resolveReviewState(true, {})).toBe('normal');
    expect(isFullAccess('normal')).toBe(true);
  });
});
