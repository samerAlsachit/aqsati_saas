export const report = (line: string) => console.log(`> ${line}`);

/** The slowest of many calls matters to the person who waits. */
export async function timed(name: string, times: number, work: (i: number) => Promise<unknown>): Promise<number> {
  const all: number[] = [];
  for (let i = 0; i < times; i++) {
    const started = performance.now();
    await work(i);
    all.push(performance.now() - started);
  }
  all.sort((a, b) => a - b);
  const p95 = all[Math.ceil(times * 0.95) - 1]!;
  report(`${name}: median ${all[times >> 1]!.toFixed(1)}ms, p95 ${p95.toFixed(1)}ms, max ${all.at(-1)!.toFixed(1)}ms`);
  return p95;
}

/** What people type: one letter, names, several words, phones, Kurdish letters, nothing found. */
export const texts = ['ا', 'احمد', 'محمد جاسم', 'زينب عبد الله الزيدي', '0770', '07712', 'کاروان', 'لا يوجد أحد', '', 'الموسوي علي'];
