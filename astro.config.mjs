// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

// Server-rendered on Cloudflare Workers. Data lives in D1 (see wrangler.jsonc).
export default defineConfig({
  output: 'server',
  // No image transforms or Astro sessions needed: auth uses our own D1 sessions table.
  adapter: cloudflare({ imageService: 'passthrough' }),
  session: false,
  security: { checkOrigin: true },
});
