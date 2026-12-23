// Playing over the internet: the quiz stays on the laptop, a tunnel (e.g. cloudflared) gives it a public address.

/** "https://abc.trycloudflare.com/" → "https://abc.trycloudflare.com". Null if it is not a web address. */
export function parsePublicUrl(input: string): string | null {
  const text = input.trim();
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
    return /^https?:$/.test(url.protocol) && url.hostname ? url.origin : null;
  } catch { return null; }
}

/** Who is really calling. A tunnel runs on this computer, so everyone behind it seems to come from here; the tunnel
 *  appends the real address to X-Forwarded-For. Only its last entry counts: the caller can invent the ones before. */
export function clientAddress(remote: string, forwardedFor: string | string[] | undefined): string {
  if (!/^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(remote)) return remote;
  return [forwardedFor ?? ''].flat().join(',').split(',').at(-1)!.trim() || remote;
}
