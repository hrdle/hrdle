// Two run.ts results side by side, medians of each case's runs, as Markdown.
//
//   bun scripts/bench-terminal/compare.ts results/main.json results/branch.json > results/COMPARE.md
import { readFileSync } from 'node:fs';

type Run = Record<string, number | string | null>;
interface Result { label: string; commit: string; at: string; results: Array<{ scenario: string; boxes: number; runs: Run[] }> }

const [a, b] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, 'utf8')) as Result);
if (!a || !b) {
  console.error('usage: compare.ts <before.json> <after.json>');
  process.exit(2);
}

const METRICS: Array<[key: string, label: string, digits: number]> = [
  ['rexCpu', 'Rex CPU %', 1],
  ['rexControlKiBs', 'Rex control KiB/s', 1],
  ['hrdleCpu', 'backend CPU %', 1],
  ['hrdleRssMB', 'backend RSS MB', 0],
  ['wireKiBs', 'to page KiB/s', 1],
  ['wireMsgs', 'viewports/s', 1],
  ['latencyP50', 'latency p50 ms', 0],
  ['latencyP95', 'latency p95 ms', 0],
  ['scrollMs', 'scroll ms', 1],
];

const median = (xs: number[]) => {
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)] ?? Number.NaN;
};
const pick = (r: Result, scenario: string, boxes: number) => r.results.find((c) => c.scenario === scenario && c.boxes === boxes);

const out: string[] = [];
out.push(`# ${a.label} vs ${b.label}`, '');
out.push(`- ${a.label}: ${a.commit} (${a.at})`, `- ${b.label}: ${b.commit} (${b.at})`, '');
out.push('Medians of each case\'s runs. Change is (after - before) / before.', '');
out.push(`| scenario | boxes | metric | ${a.label} | ${b.label} | change |`, '|---|---|---|---|---|---|');
for (const c of a.results) {
  const other = pick(b, c.scenario, c.boxes);
  if (!other) continue;
  for (const [key, label, digits] of METRICS) {
    // A run records null where the case has nothing to measure (no history to scroll).
    const values = (runs: Run[]) => runs.map((r) => r[key]).filter((v) => v !== null && v !== undefined).map(Number);
    const x = median(values(c.runs));
    const y = median(values(other.runs));
    const show = (v: number) => (Number.isNaN(v) ? 'n/a' : v.toFixed(digits));
    const change =
      Number.isNaN(x) || Number.isNaN(y) ? '' : x === 0 ? (y === 0 ? '0%' : 'new') : `${y >= x ? '+' : ''}${Math.round(((y - x) / x) * 100)}%`;
    out.push(`| ${c.scenario} | ${c.boxes} | ${label} | ${show(x)} | ${show(y)} | ${change} |`);
  }
  const matches = (r: Run[]) => r.map((x) => x.match).join(' ');
  out.push(`| ${c.scenario} | ${c.boxes} | screens match | ${matches(c.runs)} | ${matches(other.runs)} | |`);
}
console.log(out.join('\n'));
