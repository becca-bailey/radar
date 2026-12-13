/**
 * RAD-87: give links saved before RAD-85 a short title in place of a
 * caption-length one. See src/lib/shortTitleBackfill.ts for what it changes.
 *
 * Local stack (reads .env):
 *
 *     node --env-file=.env scripts/backfill-short-titles.ts --dry-run
 *     node --env-file=.env scripts/backfill-short-titles.ts
 *
 * Hosted database: put SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and
 * OPENAI_API_KEY for production in a file outside the repo (or the shell),
 * then run the same commands with --env-file pointing at it. Do a --dry-run
 * first to see the titles it would write. Safe to re-run.
 *
 * Embeddings are left alone: ingest embeds the page's own (long) title, so
 * the stored ones already match what a fresh ingest would write.
 *
 * Needs Node 22.18+ (runs the TypeScript directly).
 */
import { registerHooks } from 'node:module';

// The app's modules are written for Vite: extensionless imports, and env
// from import.meta.env (which Astro fills from the environment on the
// server). Under plain Node, resolve './x' to './x.ts' and read src/'s
// import.meta.env from process.env.
const appSrc = new URL('../src/', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && (err as { code?: string }).code === 'ERR_MODULE_NOT_FOUND') {
        return next(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
  load(url, context, next) {
    const result = next(url, context);
    if (url.startsWith(appSrc) && result.source) {
      return { ...result, source: String(result.source).replaceAll('import.meta.env', 'process.env') };
    }
    return result;
  },
});

const { createClient } = await import('@supabase/supabase-js');
const { shortTitleWithLlm } = await import('../src/lib/embeddings');
const { backfillShortTitles, linksNeedingShortTitles, saveShortTitle } = await import('../src/lib/shortTitleBackfill');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const unknown = args.filter((a) => a !== '--dry-run');
if (unknown.length) {
  console.error(`Unknown argument: ${unknown.join(' ')}\nUsage: node --env-file=<file> scripts/backfill-short-titles.ts [--dry-run]`);
  process.exit(2);
}

const url = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const missing = [
  !url && 'SUPABASE_URL',
  !serviceKey && 'SUPABASE_SERVICE_ROLE_KEY',
  // Without it every title comes back empty and the run would look like
  // "0 updated, N skipped".
  !process.env.OPENAI_API_KEY && 'OPENAI_API_KEY',
].filter(Boolean);
if (missing.length) {
  console.error(`Not set: ${missing.join(', ')}`);
  process.exit(2);
}

console.log(`${dryRun ? 'Dry run against' : 'Backfilling short titles on'} ${url}`);
const db = createClient(url!, serviceKey!, { auth: { persistSession: false } });

const counts = await backfillShortTitles({
  links: () => linksNeedingShortTitles(db),
  shortTitle: shortTitleWithLlm,
  save: (update, link) => saveShortTitle(db, update, link),
  dryRun,
  log: (line) => console.log(line),
});

console.log(
  `\n${dryRun ? 'Would update' : 'Updated'} ${counts.updated}, skipped ${counts.skipped} (no usable title, or the call failed: a re-run asks again)` +
    `, ${counts.changed} changed while running, ${counts.failed} failed.`
);
if (counts.failed) process.exit(1);
