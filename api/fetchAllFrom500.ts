import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, '..', 'ssq.db');

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = OFF');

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

async function main() {
  console.log('Fetching from datachart.500star.com ...');
  const url = 'https://datachart.500star.com/ssq/history/newinc/history.php?start=04001&end=26072';
  const res = await fetch(url);
  const html = await res.text();
  console.log(`HTML: ${html.length} bytes`);

  const tdataIdx = html.indexOf('id="tdata"');
  const tbodyEnd = html.indexOf('</tbody>', tdataIdx);
  const content = html.slice(tdataIdx, tbodyEnd);

  type RawRecord = { period: string; reds: number[]; blue: number; date: string };
  const records: RawRecord[] = [];

  const parts = content.split('<tr');
  for (let i = 1; i < parts.length; i++) {
    const trEnd = parts[i].indexOf('</tr>');
    if (trEnd === -1) continue;
    const rowContent = parts[i].slice(0, trEnd);

    const cells: string[] = [];
    const cellParts = rowContent.split('<td');
    for (let j = 1; j < cellParts.length; j++) {
      const tdEnd = cellParts[j].indexOf('</td>');
      if (tdEnd === -1) continue;
      const gtIdx = cellParts[j].indexOf('>');
      let value = gtIdx >= 0 && gtIdx < tdEnd ? cellParts[j].slice(gtIdx + 1, tdEnd) : cellParts[j].slice(0, tdEnd);
      value = value.replace(/&nbsp;/g, '').trim();
      cells.push(value);
    }

    // cells[0]="2"(comment), cells[1]=period, cells[2-7]=reds, cells[8]=blue, last=date
    if (cells.length < 17) continue;

    const period = cells[1];
    if (!/^\d{5,7}$/.test(period)) continue;

    const reds: number[] = [];
    let valid = true;
    for (let k = 2; k <= 7; k++) {
      const val = parseInt(cells[k], 10);
      if (isNaN(val) || val < 1 || val > 33) { valid = false; break; }
      reds.push(val);
    }
    if (!valid) continue;

    const blue = parseInt(cells[8], 10);
    if (isNaN(blue) || blue < 1 || blue > 16) continue;

    const date = cells[cells.length - 1];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

    records.push({ period, reds, blue, date });
  }

  console.log(`Parsed ${records.length} records`);
  if (records.length === 0) { db.close(); return; }

  records.sort((a, b) => a.period.localeCompare(b.period));

  db.prepare('DELETE FROM draw_records').run();

  const stmt = db.prepare(
    `INSERT INTO draw_records (period, date, red1, red2, red3, red4, red5, red6, blue)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const insert = db.transaction((recs: RawRecord[]) => {
    for (const r of recs) stmt.run(r.period, r.date, ...r.reds, r.blue);
  });

  insert(records);

  const stat = db.prepare('SELECT COUNT(*) as cnt, MIN(period) as min_p, MAX(period) as max_p FROM draw_records').get() as { cnt: number; min_p: string; max_p: string };
  console.log(`Done! DB: ${stat.cnt} records (${stat.min_p} ~ ${stat.max_p})`);
  console.log(`Sample: ${records[0].period} ${records[0].date} ${records[0].reds.join(',')} + ${records[0].blue}`);
  console.log(`Sample latest: ${records[records.length-1].period} ${records[records.length-1].date}`);

  db.close();
}

main().catch(err => { console.error(err); process.exit(1); });
