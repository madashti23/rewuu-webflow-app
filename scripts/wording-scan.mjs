import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Public wording contract for Rewuu Feedback Forms.
const BANNED = [
  { label: 'interview', pattern: /\binterviews?\b/i },
  { label: 'AI survey generator', pattern: /\bAI survey generator\b/i },
  { label: 'CSAT', pattern: /\bCSAT\b/i },
  { label: 'NPS', pattern: /\bNPS\b/i },
  { label: 'ratings', pattern: /\bratings?\b/i },
  { label: 'feedback analytics', pattern: /\bfeedback analytics\b/i },
  { label: 'backlink', pattern: /\bbacklinks?\b/i },
  { label: 'dofollow', pattern: /\bdofollow\b/i },
  { label: 'nofollow', pattern: /\bnofollow\b/i },
  { label: 'SEO', pattern: /\bSEO\b/i },
  { label: 'rankings', pattern: /\brankings?\b/i },
  { label: 'traffic', pattern: /\btraffic\b/i },
];

export function scanPublicCopy(text) {
  const source = String(text ?? '');
  const hits = [];
  for (const { label, pattern } of BANNED) {
    if (pattern.test(source)) hits.push(label);
  }
  return hits;
}

export function scanFiles(files) {
  const results = [];
  for (const file of files) {
    const hits = scanPublicCopy(readFileSync(file, 'utf8'));
    if (hits.length) results.push({ file, hits });
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = ['README.md', 'src/index.js', 'wrangler.toml', 'package.json'].map((f) => path.join(root, f));
  const findings = scanFiles(files);
  if (findings.length) {
    console.error(JSON.stringify(findings, null, 2));
    process.exit(1);
  }
  console.log('Wording scan passed: no banned public terms found.');
}
