import { describe, it, expect } from 'vitest';
import { parseCookieHeader } from './cookies.middleware.js';

describe('parseCookieHeader', () => {
  it('reads the auth-token cookie among others', () => {
    expect(parseCookieHeader('theme=dark; auth-token=aaa.bbb.ccc; x=1')['auth-token']).toBe('aaa.bbb.ccc');
  });
  it('returns {} for a missing header and ignores malformed parts', () => {
    expect(parseCookieHeader(undefined)).toEqual({});
    expect(parseCookieHeader('garbage; =novalue; ok=1')).toEqual({ ok: '1' });
  });
  it('decodes values, strips quotes and keeps the first duplicate', () => {
    expect(parseCookieHeader('a="x%20y"; a=second')).toEqual({ a: 'x y' });
    expect(parseCookieHeader('bad=%E0%A4%A')).toEqual({ bad: '%E0%A4%A' });
  });
});
