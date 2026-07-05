import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, '..', 'ssq.db');

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS draw_records (
    period TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    red1 INTEGER NOT NULL,
    red2 INTEGER NOT NULL,
    red3 INTEGER NOT NULL,
    red4 INTEGER NOT NULL,
    red5 INTEGER NOT NULL,
    red6 INTEGER NOT NULL,
    blue INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_draw_date ON draw_records(date);
`);

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Referer': 'https://www.cwl.gov.cn/',
};

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function main() {
  console.log('正在从 cwl.gov.cn 获取全部双色球历史数据...\n');

  let currentStart = '';
  let totalFetched = 0;
  let totalInserted = 0;
  let batchNum = 1;

  const stmt = db.prepare(
    `INSERT OR IGNORE INTO draw_records (period, date, red1, red2, red3, red4, red5, red6, blue)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  while (true) {
    const params = new URLSearchParams({ name: 'ssq', issueCount: '100' });
    if (currentStart) params.set('issueStart', currentStart);

    const url = `https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice?${params}`;

    console.log(`批次 ${batchNum}: 获取中...`);
    let results: any[];

    try {
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) {
        console.error(`  HTTP ${res.status}`);
        break;
      }
      const data = await res.json();
      if (data.state !== 0) {
        console.error(`  API错误: ${data.message}`);
        break;
      }
      results = data.result || [];
    } catch (err: any) {
      console.error(`  网络错误: ${err.message}`);
      break;
    }

    if (results.length === 0) break;

    const insert = db.transaction((recs: any[]) => {
      let count = 0;
      for (const r of recs) {
        const reds = r.red.split(',').map(Number);
        const result = stmt.run(r.code, r.date, ...reds, Number(r.blue));
        if (result.changes > 0) count++;
      }
      return count;
    });

    const inserted = insert(results);
    totalFetched += results.length;
    totalInserted += inserted;

    const firstPeriod = results[results.length - 1].code;
    const lastPeriod = results[0].code;
    console.log(`  ${results.length} 条, 新增 ${inserted} 条. 范围: ${firstPeriod} ~ ${lastPeriod}`);

    if (results.length < 100) break;

    currentStart = results[results.length - 1].code;
    batchNum++;

    await delay(500);
  }

  const countRow = db.prepare('SELECT COUNT(*) as cnt, MIN(period) as min_p, MAX(period) as max_p FROM draw_records').get() as { cnt: number; min_p: string; max_p: string };
  console.log(`\n完成! 数据库共 ${countRow.cnt} 条记录 (${countRow.min_p} ~ ${countRow.max_p})`);
  db.close();
}

main().catch(err => {
  console.error('致命错误:', err);
  process.exit(1);
});
