// git-diff-rss — turn GitHub commit history into Atom feeds whose entries carry
// the full inline unified diff. Runs once and exits; FreshRSS polls the static files.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

type RepoConfig = {
  owner: string;
  repo: string;
  branch?: string; // omit ⇒ repo default branch
  title?: string; // friendly feed title
};

type Config = {
  outputDir: string;
  cacheDir: string;
  maxCommits: number;
  maxDiffBytes: number;
  repos: RepoConfig[];
};

type Commit = {
  sha: string;
  html_url: string;
  commit: {
    message: string;
    author?: { name?: string; date?: string };
    committer?: { date?: string };
  };
};

const API = 'https://api.github.com';
const token = process.env.GITHUB_TOKEN;

// Once GitHub reports 0 remaining requests we stop fetching new diffs this run;
// already-cached entries still emit. Reset on the next process run.
let rateLimited = false;

function headers(accept: string): Record<string, string> {
  const h: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'git-diff-rss',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    h.Authorization = `Bearer ${token}`;
  }
  return h;
}

// Escape the five XML/HTML special chars. Applied ONCE for plain XML text
// (titles, ids, dates) and TWICE for type="html" content (see renderContent).
export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function fetchCommits(r: RepoConfig, maxCommits: number): Promise<Commit[]> {
  const url = new URL(`${API}/repos/${r.owner}/${r.repo}/commits`);
  // ponytail: single page. >100 commits would need pagination — overkill for a feed.
  url.searchParams.set('per_page', String(Math.min(maxCommits, 100)));
  if (r.branch) {
    url.searchParams.set('sha', r.branch);
  }
  const res = await fetch(url, { headers: headers('application/vnd.github+json') });
  if (!res.ok) {
    throw new Error(`commits HTTP ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as Commit[];
}

// Returns the full diff for a commit. Cached on disk by SHA ⇒ fetched exactly once, ever.
// null = could not fetch (error or rate limit); "" = genuinely empty diff (merge/binary).
async function getDiff(r: RepoConfig, sha: string, cacheDir: string): Promise<string | null> {
  const cacheFile = join(cacheDir, `${sha}.diff`);
  try {
    return await readFile(cacheFile, 'utf8'); // cache hit — never re-download
  } catch {
    // not cached yet — fall through to fetch
  }
  if (rateLimited) {
    return null; // out of budget; leave it for the next run
  }
  const res = await fetch(`${API}/repos/${r.owner}/${r.repo}/commits/${sha}`, {
    headers: headers('application/vnd.github.diff'),
  });
  if (res.headers.get('x-ratelimit-remaining') === '0') {
    rateLimited = true;
  }
  if (!res.ok) {
    // 422 ⇒ diff too large to generate; others ⇒ network/404/rate-limit. Don't cache.
    throw new Error(`diff ${sha.slice(0, 7)} HTTP ${res.status}`);
  }
  const diff = await res.text();
  await writeFile(cacheFile, diff, 'utf8');
  return diff;
}

// Build the entry's HTML body, then escape the whole thing for <content type="html">.
// Dynamic text is escaped once while assembling the HTML and once more here, so a literal
// '<' in the diff becomes '&amp;lt;' and survives the reader's XML-parse → HTML-render.
function renderContent(c: Commit, diff: string | null, maxDiffBytes: number): string {
  const lines = c.commit.message.split('\n');
  const subject = lines[0] || c.sha.slice(0, 7);
  const body = lines.slice(1).join('\n').trim();

  let html = `<p><strong>${esc(subject)}</strong></p>`;
  if (body) {
    html += `<pre>${esc(body)}</pre>`;
  }

  if (diff === null) {
    html += `<p>Diff unavailable (fetch error or rate limit) — <a href="${esc(c.html_url)}">view commit</a></p>`;
  } else if (diff.trim() === '') {
    html += `<p>No textual diff (merge, binary, or empty commit) — <a href="${esc(c.html_url)}">view commit</a></p>`;
  } else {
    const bytes = Buffer.byteLength(diff, 'utf8');
    let shown = diff;
    if (bytes > maxDiffBytes) {
      shown = Buffer.from(diff, 'utf8').subarray(0, maxDiffBytes).toString('utf8');
      const more = bytes - Buffer.byteLength(shown, 'utf8');
      shown += `\n\n[diff truncated — ${more} more bytes, see ${c.html_url}]`;
    }
    html += `<pre><code>${esc(shown)}</code></pre>`;
  }

  return esc(html); // second pass: HTML → XML-safe text for type="html"
}

function buildEntry(c: Commit, content: string): string {
  const subject = c.commit.message.split('\n')[0] || c.sha.slice(0, 7);
  const date = c.commit.author?.date ?? c.commit.committer?.date ?? new Date().toISOString();
  const author = c.commit.author?.name ?? 'unknown';
  return `  <entry>
    <id>${esc(c.html_url)}</id>
    <title>${esc(subject)}</title>
    <link rel="alternate" href="${esc(c.html_url)}"/>
    <author><name>${esc(author)}</name></author>
    <updated>${esc(date)}</updated>
    <published>${esc(date)}</published>
    <content type="html">${content}</content>
  </entry>`;
}

function buildFeed(r: RepoConfig, commits: Commit[], entries: string[]): string {
  const repoUrl = `https://github.com/${r.owner}/${r.repo}`;
  const title = r.title ?? `${r.owner}/${r.repo}`;
  const updated = commits[0]?.commit.author?.date ?? new Date().toISOString();
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${esc(`${repoUrl}/commits`)}</id>
  <title>${esc(title)}</title>
  <link rel="alternate" href="${esc(repoUrl)}"/>
  <updated>${esc(updated)}</updated>
  <author><name>${esc(`${r.owner}/${r.repo}`)}</name></author>
${entries.join('\n')}
</feed>
`;
}

async function processRepo(r: RepoConfig, cfg: Config): Promise<void> {
  const commits = await fetchCommits(r, cfg.maxCommits);
  const entries: string[] = [];
  for (const c of commits) {
    let diff: string | null = null;
    try {
      diff = await getDiff(r, c.sha, cfg.cacheDir);
    } catch (e) {
      console.error(`  ${r.owner}/${r.repo} ${(e as Error).message}`);
    }
    entries.push(buildEntry(c, renderContent(c, diff, cfg.maxDiffBytes)));
  }
  const file = join(cfg.outputDir, `${r.owner}-${r.repo}.xml`);
  await writeFile(file, buildFeed(r, commits, entries), 'utf8');
  console.log(`✓ ${file} (${commits.length} commits)`);
}

async function main(): Promise<void> {
  const configPath = process.argv[2] ?? 'config.json';
  const cfg: Config = JSON.parse(await readFile(configPath, 'utf8'));
  await mkdir(cfg.outputDir, { recursive: true });
  await mkdir(cfg.cacheDir, { recursive: true });

  for (const r of cfg.repos) {
    try {
      await processRepo(r, cfg); // one repo failing must not abort the run
    } catch (e) {
      console.error(`✗ ${r.owner}/${r.repo}: ${(e as Error).message}`);
    }
  }
  if (rateLimited) {
    console.error('rate limit reached — uncached diffs deferred to the next run');
  }
}

// Only run when invoked directly (not when imported by the test).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}

export { renderContent };
