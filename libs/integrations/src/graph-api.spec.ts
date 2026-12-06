import { describe, it, expect, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { appSecretProof, withAppSecretProof, GRAPH_API_VERSION } from './graph-api.js';

describe('graph-api', () => {
  afterEach(() => {
    delete process.env.FACEBOOK_APP_SECRET;
    delete process.env.GRAPH_APPSECRET_PROOF;
  });

  it('defaults to a current Graph version (v25.0)', () => {
    expect(GRAPH_API_VERSION).toBe('v25.0');
  });

  it('appSecretProof is HMAC-SHA256(token, secret) in hex', () => {
    const expected = createHmac('sha256', 's3cret').update('tok123').digest('hex');
    expect(appSecretProof('tok123', 's3cret')).toBe(expected);
    expect(appSecretProof('', 's3cret')).toBe('');
    expect(appSecretProof('tok', '')).toBe('');
  });

  it('adds appsecret_proof to Graph URLs that carry an access_token', () => {
    process.env.FACEBOOK_APP_SECRET = 's3cret';
    const out = new URL(withAppSecretProof('https://graph.facebook.com/v25.0/me?fields=id&access_token=tok123'));
    expect(out.searchParams.get('appsecret_proof')).toBe(appSecretProof('tok123', 's3cret'));
    expect(out.searchParams.get('fields')).toBe('id');
  });

  it('leaves other hosts, token-less URLs and existing proofs untouched', () => {
    process.env.FACEBOOK_APP_SECRET = 's3cret';
    expect(withAppSecretProof('https://example.com/x?access_token=t')).toBe('https://example.com/x?access_token=t');
    expect(withAppSecretProof('https://graph.facebook.com/v25.0/oauth/access_token?code=1')).toBe('https://graph.facebook.com/v25.0/oauth/access_token?code=1');
    const signed = 'https://graph.facebook.com/v25.0/me?access_token=t&appsecret_proof=abc';
    expect(withAppSecretProof(signed)).toBe(signed);
  });

  it('is a no-op without a secret or when switched off', () => {
    const url = 'https://graph.facebook.com/v25.0/me?access_token=t';
    expect(withAppSecretProof(url)).toBe(url);
    process.env.FACEBOOK_APP_SECRET = 's3cret';
    process.env.GRAPH_APPSECRET_PROOF = 'off';
    expect(withAppSecretProof(url)).toBe(url);
  });
});
