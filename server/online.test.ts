import { describe, expect, it } from 'vitest';
import { clientAddress, parsePublicUrl } from './online.ts';

describe('playing online', () => {
  it('takes the tunnel address the way people paste it', () => {
    for (const x of ['https://a-b.trycloudflare.com', ' https://a-b.trycloudflare.com/ ', 'a-b.trycloudflare.com', 'https://a-b.trycloudflare.com/play?room=ABCD']) {
      expect(parsePublicUrl(x)).toBe('https://a-b.trycloudflare.com');
    }
    for (const x of ['', 'https://', 'ftp://x.de', 'nicht gut']) expect(parsePublicUrl(x)).toBeNull();
  });

  it('tells callers behind the tunnel apart, and believes the header only from this computer', () => {
    expect(clientAddress('127.0.0.1', '203.0.113.7')).toBe('203.0.113.7');
    expect(clientAddress('::ffff:127.0.0.1', 'erfunden, 203.0.113.7')).toBe('203.0.113.7');
    expect(clientAddress('::1', undefined)).toBe('::1');
    expect(clientAddress('192.168.1.5', '203.0.113.7')).toBe('192.168.1.5');
  });
});
