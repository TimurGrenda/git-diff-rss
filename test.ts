// Self-check for the escaping (the #1 bug) and truncation. Run: npm test
import assert from 'node:assert/strict';
import { esc, renderContent } from './src/index.ts';

// type="html" content must be double-escaped: a '<' becomes '&amp;lt;' so it
// survives the reader's XML-parse → HTML-render as a literal '<'.
assert.equal(esc('<'), '&lt;');
assert.equal(esc(esc('<')), '&amp;lt;');

const commit = {
  sha: 'abc1234def',
  html_url: 'https://github.com/o/r/commit/abc1234def',
  commit: { message: 'fix: <bug> & stuff\n\nbody text', author: { name: 'x', date: '2024-01-01T00:00:00Z' } },
} as const;

const rendered = renderContent(commit, 'diff --git a/x b/x\n@@ -1 +1 @@\n-<old>\n+<new>', 1000);
assert.ok(rendered.includes('diff --git'), 'real diff header present');
assert.ok(rendered.includes('@@ -1 +1 @@'), 'hunk header present');
assert.ok(rendered.includes('&amp;lt;old&amp;gt;'), 'literal < in diff is double-escaped');

const truncated = renderContent(commit, 'x'.repeat(5000), 100);
assert.ok(truncated.includes('diff truncated'), 'oversize diff is truncated with a notice');

assert.ok(renderContent(commit, '', 1000).includes('No textual diff'), 'empty diff handled');
assert.ok(renderContent(commit, null, 1000).includes('Diff unavailable'), 'missing diff handled');

console.log('ok');
