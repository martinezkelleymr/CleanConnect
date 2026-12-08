// Example 1: check a manifest against the Chromium install criteria from
// https://web.dev/articles/install-criteria and MDN "Making PWAs installable".
// Usage: node 01-check-manifest.mjs site/manifest.webmanifest
import { readFileSync } from 'node:fs';

export function checkManifest(m) {
  const errors = [];
  if (!m.name && !m.short_name) errors.push('name or short_name is required');
  if (!m.start_url) errors.push('start_url is required');
  if (!['fullscreen', 'standalone', 'minimal-ui', 'window-controls-overlay'].includes(m.display))
    errors.push('display must be fullscreen, standalone, minimal-ui or window-controls-overlay');
  if (m.prefer_related_applications === true) errors.push('prefer_related_applications must not be true');
  const sizes = (m.icons ?? []).filter((i) => (i.purpose ?? 'any').includes('any')).flatMap((i) => i.sizes.split(' '));
  for (const s of ['192x192', '512x512']) if (!sizes.includes(s)) errors.push(`an "any" icon of ${s} is required`);
  if (!(m.icons ?? []).some((i) => i.purpose?.includes('maskable'))) errors.push('add a maskable icon for Android');
  if (m.short_name && m.short_name.length > 12) errors.push('short_name over 12 chars may be truncated on home screens');
  return errors;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const errors = checkManifest(JSON.parse(readFileSync(process.argv[2], 'utf8')));
  if (errors.length) { console.error('FAIL\n- ' + errors.join('\n- ')); process.exit(1); }
  console.log('PASS: manifest meets the install criteria');
}
