// Rules from CLAUDE.md that a reviewer could miss. Runs on every push.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const rules = [
  { name: 'personal email', files: /./, pattern: /[\w.+-]+@(gmail|hotmail|outlook|yahoo)\.com/i },
  { name: 'private key', files: /./, pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'floating point money', files: /\/src\/.*\.tsx?$/, pattern: /parseFloat\(|\.toFixed\(|_minor["'`]?\s*[*/]\s*[\d.]/ },
  { name: 'browser storage for data', files: /apps\/shop\/src\//, pattern: /\b(localStorage|sessionStorage|indexedDB)\b/ },
  { name: 'publication for all tables', files: /\.sql$/, pattern: /FOR\s+ALL\s+TABLES/i },
  { name: 'client-controlled parameter in sync streams', files: /sync-config\.yaml$/, pattern: /(subscription|connection)\.parameter/ },
  { name: 'text outside the translation files', files: /apps\/shop\/src\/.*\.(tsx?|html|css)$/, pattern: /[\u0600-\u06FF]/ },
  // Everything else goes through LocalOperations, so nothing is saved without its operation.
  { name: 'local write outside LocalOperations', files: /(apps\/shop\/src|packages\/shop-core\/src(?!\/(local-operations|database)\.ts))\/.*\.tsx?$/, pattern: /\b(INSERT (OR \w+ )?INTO|UPDATE \w+ SET|DELETE FROM|REPLACE INTO)\b/ },
  { name: 'unfinished marker', files: /\.(tsx?|mjs|sql|ya?ml)$/, pattern: /\b(TODO|FIXME|XXX)\b/ },
];

const problems = [];
for (const file of files) {
  if (file === 'tools/checks/repo.mjs' || file === 'pnpm-lock.yaml' || /\.(png|ico|woff2|ttf)$/.test(file)) continue;
  const lines = readFileSync(file, 'utf8').split('\n');
  for (const rule of rules) {
    if (!rule.files.test(file)) continue;
    lines.forEach((line, i) => rule.pattern.test(line) && problems.push(`${file}:${i + 1}: ${rule.name}`));
  }
}
for (const p of problems) console.log(process.env.GITHUB_ACTIONS ? `::error::${p}` : p);
console.log(`checked ${files.length} files, ${problems.length} problems`);
process.exit(problems.length ? 1 : 0);
