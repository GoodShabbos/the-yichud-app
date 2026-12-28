import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  // Never publish a build whose red dots silently reach nobody.
  if (command === 'build' && mode !== 'demo' && !(env.VITE_SUPABASE_URL && env.VITE_SUPABASE_PUBLISHABLE_KEY)) {
    throw new Error('Supabase settings are missing from .env.local, so dots would not be shared.');
  }
  return { build: { rollupOptions: { input: ['index.html', 'privacy.html', 'rules.html'] } } };
});
