import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.SSQ_DB_PATH || path.join(__dirname, '..', 'ssq.db');

let db: Database.Database;

function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema();
  }
  return db;
}

function initSchema(): void {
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
}

export interface DrawRow {
  period: string;
  date: string;
  red1: number;
  red2: number;
  red3: number;
  red4: number;
  red5: number;
  red6: number;
  blue: number;
}

function rowToRecord(row: DrawRow) {
  return {
    period: row.period,
    date: row.date,
    reds: [row.red1, row.red2, row.red3, row.red4, row.red5, row.red6] as [number, number, number, number, number, number],
    blue: row.blue,
  };
}

export function getAllRecords(): ReturnType<typeof rowToRecord>[] {
  const d = getDb();
  const rows = d.prepare('SELECT * FROM draw_records ORDER BY period ASC').all() as DrawRow[];
  return rows.map(rowToRecord);
}

export function getRecordCount(): number {
  const d = getDb();
  const row = d.prepare('SELECT COUNT(*) as cnt FROM draw_records').get() as { cnt: number };
  return row.cnt;
}

export function getLatestPeriod(): string | null {
  const d = getDb();
  const row = d.prepare('SELECT period FROM draw_records ORDER BY period DESC LIMIT 1').get() as { period: string } | undefined;
  return row?.period || null;
}

export function addRecord(record: { period: string; date: string; reds: number[]; blue: number }): boolean {
  const d = getDb();
  try {
    d.prepare(
      `INSERT OR IGNORE INTO draw_records (period, date, red1, red2, red3, red4, red5, red6, blue)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(record.period, record.date, ...record.reds, record.blue);
    return true;
  } catch {
    return false;
  }
}

export function addRecords(records: { period: string; date: string; reds: number[]; blue: number }[]): number {
  const d = getDb();
  const stmt = d.prepare(
    `INSERT OR IGNORE INTO draw_records (period, date, red1, red2, red3, red4, red5, red6, blue)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const tx = d.transaction((recs: typeof records) => {
    let count = 0;
    for (const r of recs) {
      const result = stmt.run(r.period, r.date, ...r.reds, r.blue);
      if (result.changes > 0) count++;
    }
    return count;
  });
  return tx(records);
}

export function removeRecord(period: string): boolean {
  const d = getDb();
  const result = d.prepare('DELETE FROM draw_records WHERE period = ?').run(period);
  return result.changes > 0;
}

export function closeDb(): void {
  if (db) {
    db.close();
  }
}

export function incrementalSync(): Promise<{ inserted: number; total: number }> {
  return new Promise(async (resolve, reject) => {
    try {
      const d = getDb();
      const latest = d.prepare('SELECT period FROM draw_records ORDER BY period DESC LIMIT 1').get() as { period: string } | undefined;

      let startPeriod = '04001';
      if (latest) {
        const num = parseInt(latest.period, 10);
        startPeriod = String(num + 1);
      }

      const url = `https://datachart.500star.com/ssq/history/newinc/history.php?start=${startPeriod}&end=99999`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();

      const tdataIdx = html.indexOf('id="tdata"');
      if (tdataIdx === -1) { resolve({ inserted: 0, total: getRecordCount() }); return; }
      const tbodyEnd = html.indexOf('</tbody>', tdataIdx);
      if (tbodyEnd === -1) { resolve({ inserted: 0, total: getRecordCount() }); return; }
      const content = html.slice(tdataIdx, tbodyEnd);

      type Raw = { period: string; date: string; reds: number[]; blue: number };
      const records: Raw[] = [];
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

        records.push({ period, date, reds, blue });
      }

      if (records.length === 0) { resolve({ inserted: 0, total: getRecordCount() }); return; }

      const stmt = d.prepare(
        `INSERT OR IGNORE INTO draw_records (period, date, red1, red2, red3, red4, red5, red6, blue)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      let inserted = 0;
      const tx = d.transaction((recs: Raw[]) => {
        for (const r of recs) {
          const result = stmt.run(r.period, r.date, ...r.reds, r.blue);
          if (result.changes > 0) inserted++;
        }
      });
      tx(records);

      resolve({ inserted, total: getRecordCount() });
    } catch (err: any) {
      reject(err);
    }
  });
}

export interface TrendRow {
  period: string;
  date: string;
  reds: number[];
  blue: number;
}

export interface TrendData {
  rows: TrendRow[];
  redStats: { num: number; freq: number; freq128: number; avgMissing: number; maxMissing: number; maxConsecutive: number; currentMissing: number }[];
  blueStats: { num: number; freq: number; freq128: number; avgMissing: number; maxMissing: number; maxConsecutive: number; currentMissing: number }[];
  total: number;
}

export function getTrendData(drawCount: number = 30): TrendData {
  const d = getDb();
  const allRows = d.prepare('SELECT * FROM draw_records ORDER BY period DESC LIMIT ?').all(drawCount) as DrawRow[];
  allRows.reverse();

  const rows: TrendRow[] = allRows.map(r => ({
    period: r.period,
    date: r.date,
    reds: [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6],
    blue: r.blue,
  }));

  const fullRows = d.prepare('SELECT * FROM draw_records ORDER BY period ASC').all() as DrawRow[];
  const total = fullRows.length;

  function calcNumStats(nums: number[], type: 'red' | 'blue') {
    const maxNum = type === 'red' ? 33 : 16;
    return Array.from({ length: maxNum }, (_, i) => {
      const num = i + 1;
      const appearances: number[] = [];
      for (let j = 0; j < fullRows.length; j++) {
        const r = fullRows[j];
        const hit = type === 'red'
          ? [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6].includes(num)
          : r.blue === num;
        if (hit) appearances.push(j);
      }

      const freq = appearances.length;

      const rows128 = fullRows.slice(-128);
      let freq128 = 0;
      for (let j = 0; j < rows128.length; j++) {
        const r = rows128[j];
        const hit = type === 'red'
          ? [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6].includes(num)
          : r.blue === num;
        if (hit) freq128++;
      }

      const gaps: number[] = [];
      if (appearances.length > 0) {
        gaps.push(appearances[0]);
        for (let k = 1; k < appearances.length; k++) {
          gaps.push(appearances[k] - appearances[k - 1] - 1);
        }
        gaps.push(fullRows.length - appearances[appearances.length - 1] - 1);
      }
      const avgMissing = gaps.length > 0
        ? Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10
        : fullRows.length;

      const maxMissing = gaps.length > 0 ? Math.max(...gaps) : fullRows.length;
      const currentMissing = gaps.length > 0 ? gaps[gaps.length - 1] : fullRows.length;

      let maxConsecutive = 0;
      let current = 0;
      for (const a of appearances) {
        if (current > 0 && a === appearances[appearances.indexOf(a) - 1] + 1) {
          current++;
        } else {
          current = 1;
        }
        if (current > maxConsecutive) maxConsecutive = current;
      }

      return { num, freq, freq128, avgMissing, maxMissing: Math.max(maxMissing, 0), maxConsecutive, currentMissing };
    });
  }

  const redStats = calcNumStats([], 'red');
  const blueStats = calcNumStats([], 'blue');

  return { rows, redStats, blueStats, total };
}

export interface GlobalStatsData {
  total: number;
  allRedInLow: { count: number; pct: number; missing: number; avgMissing: number };
  allRedInHigh: { count: number; pct: number; missing: number; avgMissing: number };
  oddEvenDist: { ratio: string; count: number; pct: number }[];
  zoneDist: { ratio: string; count: number; pct: number }[];
  zoneMissing: { ratio: string; missing: number }[];
  sumDist: { range: string; count: number; pct: number }[];
  tailDist: { tail: number; count: number; pct: number; currentMissing: number; avgMissing: number; maxMissing: number; recent5: number }[];
  sameTailDist: { tail: number; count: number; pct: number; currentMissing: number; avgMissing: number; maxMissing: number; recent5: number }[];
  consecutiveDist: { type: string; count: number; pct: number }[];
  blueDist: { num: number; count: number; pct: number }[];
  latestRecords: { period: string; date: string; reds: number[]; blue: number }[];
  zoneDensities: {
    count: number;
    rows: { period: string; date: string; z1: number; z2: number; z3: number }[];
    summary: { zone: string; count: number; density: number }[];
  }[];
}

export function getGlobalStats(drawCount: number = 3380): GlobalStatsData {
  const d = getDb();
  const sql = drawCount >= 3380
    ? 'SELECT * FROM draw_records ORDER BY period ASC'
    : 'SELECT * FROM draw_records ORDER BY period DESC LIMIT ?';
  const rows = drawCount >= 3380
    ? d.prepare(sql).all() as DrawRow[]
    : d.prepare(sql).all(drawCount) as DrawRow[];
  const total = rows.length;

  let allRedInLow = 0;
  let allRedInHigh = 0;
  const oddEvenMap: Record<string, number> = {};
  const zoneMap: Record<string, number> = {};
  const sumBuckets: Record<string, number> = {
    '40-60': 0, '61-80': 0, '81-100': 0, '101-120': 0,
    '121-140': 0, '141-160': 0, '161-183': 0,
  };
  const tailMap: Record<string, number> = {};
  for (let t = 0; t <= 9; t++) tailMap[String(t)] = 0;
  const tailTotal: Record<string, number> = {};
  for (let t = 0; t <= 9; t++) tailTotal[String(t)] = 0;
  const tailPositions: Record<string, number[]> = {};
  for (let t = 0; t <= 9; t++) tailPositions[String(t)] = [];
  const sameTailPositions: Record<string, number[]> = {};
  for (let t = 0; t <= 9; t++) sameTailPositions[String(t)] = [];
  const consecutiveMap: Record<string, number> = { '0': 0, '1': 0, '2': 0, '3+': 0 };
  const blueMap: Record<string, number> = {};
  for (let b = 1; b <= 16; b++) blueMap[String(b)] = 0;

  rows.forEach((r, rowIdx) => {
    const reds = [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6];
    const min = Math.min(...reds);
    const max = Math.max(...reds);

    if (max <= 22) allRedInLow++;
    if (min >= 12) allRedInHigh++;

    const odd = reds.filter(n => n % 2 === 1).length;
    const even = reds.length - odd;
    const oeKey = `${odd}:${even}`;
    oddEvenMap[oeKey] = (oddEvenMap[oeKey] || 0) + 1;

    const z1 = reds.filter(n => n >= 1 && n <= 11).length;
    const z2 = reds.filter(n => n >= 12 && n <= 22).length;
    const z3 = reds.filter(n => n >= 23 && n <= 33).length;
    const zoneKey = `${z1}:${z2}:${z3}`;
    zoneMap[zoneKey] = (zoneMap[zoneKey] || 0) + 1;

    const sum = reds.reduce((a, b) => a + b, 0);
    if (sum <= 60) sumBuckets['40-60']++;
    else if (sum <= 80) sumBuckets['61-80']++;
    else if (sum <= 100) sumBuckets['81-100']++;
    else if (sum <= 120) sumBuckets['101-120']++;
    else if (sum <= 140) sumBuckets['121-140']++;
    else if (sum <= 160) sumBuckets['141-160']++;
    else sumBuckets['161-183']++;

    const tailCount: Record<string, number> = {};
    for (const n of reds) {
      const t = n % 10;
      tailCount[String(t)] = (tailCount[String(t)] || 0) + 1;
      tailTotal[String(t)] = (tailTotal[String(t)] || 0) + 1;
    }
    for (const [k, v] of Object.entries(tailCount)) {
      if (v >= 2) {
        tailMap[k] = (tailMap[k] || 0) + 1;
        sameTailPositions[k].push(rowIdx);
      }
    }
    for (let t = 0; t <= 9; t++) {
      if (tailCount[String(t)] && tailCount[String(t)] >= 1) {
        tailPositions[String(t)].push(rowIdx);
      }
    }

    const sorted = [...reds].sort((a, b) => a - b);
    let consCount = 0;
    for (let i = 0; i < sorted.length - 1; i++) {
      if (sorted[i + 1] - sorted[i] === 1) consCount++;
    }
    const consKey = consCount >= 3 ? '3+' : String(consCount);
    consecutiveMap[consKey] = (consecutiveMap[consKey] || 0) + 1;

    blueMap[String(r.blue)] = (blueMap[String(r.blue)] || 0) + 1;
  });

  const pct = (n: number) => Math.round((n / total) * 10000) / 100;

  const targetZones = ['3:0:3', '3:3:0', '0:3:3'];
  const zoneMissing: { ratio: string; missing: number }[] = [];

  for (const tz of targetZones) {
    let missing = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      const reds = [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6];
      const z1 = reds.filter(n => n >= 1 && n <= 11).length;
      const z2 = reds.filter(n => n >= 12 && n <= 22).length;
      const z3 = reds.filter(n => n >= 23 && n <= 33).length;
      const key = `${z1}:${z2}:${z3}`;
      if (key === tz) break;
      missing++;
    }
    zoneMissing.push({ ratio: tz, missing });
  }

  const lowPositions: number[] = [];
  const highPositions: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const reds = [rows[i].red1, rows[i].red2, rows[i].red3, rows[i].red4, rows[i].red5, rows[i].red6];
    if (Math.max(...reds) <= 22) lowPositions.push(i);
    if (Math.min(...reds) >= 12) highPositions.push(i);
  }

  function avgGap(positions: number[]): number {
    if (positions.length < 2) return rows.length;
    const gaps: number[] = [];
    gaps.push(positions[0]);
    for (let i = 1; i < positions.length; i++) {
      gaps.push(positions[i] - positions[i - 1] - 1);
    }
    gaps.push(rows.length - positions[positions.length - 1] - 1);
    return Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10;
  }

  let missingLow = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const reds = [rows[i].red1, rows[i].red2, rows[i].red3, rows[i].red4, rows[i].red5, rows[i].red6];
    if (Math.max(...reds) <= 22) break;
    missingLow++;
  }

  let missingHigh = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const reds = [rows[i].red1, rows[i].red2, rows[i].red3, rows[i].red4, rows[i].red5, rows[i].red6];
    if (Math.min(...reds) >= 12) break;
    missingHigh++;
  }

  const avgMissingLow = avgGap(lowPositions);
  const avgMissingHigh = avgGap(highPositions);

  return {
    total,
    allRedInLow: { count: allRedInLow, pct: pct(allRedInLow), missing: missingLow, avgMissing: avgMissingLow },
    allRedInHigh: { count: allRedInHigh, pct: pct(allRedInHigh), missing: missingHigh, avgMissing: avgMissingHigh },
    oddEvenDist: Object.entries(oddEvenMap).map(([k, v]) => ({ ratio: k, count: v, pct: pct(v) })).sort((a, b) => b.count - a.count),
    zoneDist: Object.entries(zoneMap).map(([k, v]) => ({ ratio: k, count: v, pct: pct(v) })).sort((a, b) => b.count - a.count),
    zoneMissing,
    sumDist: Object.entries(sumBuckets).map(([k, v]) => ({ range: k, count: v, pct: pct(v) })),
    tailDist: Object.entries(tailTotal).map(([k, v]) => {
      const pos = tailPositions[k] || [];
      let curMiss = rows.length;
      if (pos.length > 0) curMiss = rows.length - pos[pos.length - 1] - 1;

      let maxMiss = rows.length;
      if (pos.length > 0) {
        maxMiss = pos[0];
        for (let i = 1; i < pos.length; i++) {
          const gap = pos[i] - pos[i - 1] - 1;
          if (gap > maxMiss) maxMiss = gap;
        }
        const tailGap = rows.length - pos[pos.length - 1] - 1;
        if (tailGap > maxMiss) maxMiss = tailGap;
      }

      let avg: number;
      if (pos.length < 2) {
        avg = rows.length;
      } else {
        const gaps: number[] = [];
        gaps.push(pos[0]);
        for (let i = 1; i < pos.length; i++) gaps.push(pos[i] - pos[i - 1] - 1);
        gaps.push(rows.length - pos[pos.length - 1] - 1);
        avg = Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10;
      }

      const tailNum = Number(k);
      const maxAppear = total * 6;
      const tailPct = Math.round((v / maxAppear) * 10000) / 100;

      let recent5 = 0;
      const last5 = rows.slice(-5);
      for (const r of last5) {
        const reds = [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6];
        if (reds.some(n => n % 10 === tailNum)) recent5++;
      }

      return { tail: tailNum, count: v, pct: tailPct, currentMissing: curMiss, avgMissing: avg, maxMissing: maxMiss, recent5 };
    }).sort((a, b) => a.tail - b.tail),
    sameTailDist: Object.entries(tailMap).map(([k, v]) => {
      const pos = sameTailPositions[k] || [];
      let curMiss = rows.length;
      if (pos.length > 0) curMiss = rows.length - pos[pos.length - 1] - 1;

      let maxMiss = rows.length;
      if (pos.length > 0) {
        maxMiss = pos[0];
        for (let i = 1; i < pos.length; i++) {
          const gap = pos[i] - pos[i - 1] - 1;
          if (gap > maxMiss) maxMiss = gap;
        }
        const tGap = rows.length - pos[pos.length - 1] - 1;
        if (tGap > maxMiss) maxMiss = tGap;
      }

      let avg: number;
      if (pos.length < 2) {
        avg = rows.length;
      } else {
        const gaps: number[] = [];
        gaps.push(pos[0]);
        for (let i = 1; i < pos.length; i++) gaps.push(pos[i] - pos[i - 1] - 1);
        gaps.push(rows.length - pos[pos.length - 1] - 1);
        avg = Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10;
      }

      const tailNum = Number(k);
      let recent5 = 0;
      const last5 = rows.slice(-5);
      for (const r of last5) {
        const reds = [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6];
        const counts: Record<string, number> = {};
        for (const n of reds) {
          const td = n % 10;
          counts[String(td)] = (counts[String(td)] || 0) + 1;
        }
        if (counts[String(tailNum)] && counts[String(tailNum)] >= 2) recent5++;
      }

      return { tail: tailNum, count: v, pct: pct(v), currentMissing: curMiss, avgMissing: avg, maxMissing: maxMiss, recent5 };
    }).sort((a, b) => a.tail - b.tail),
    consecutiveDist: Object.entries(consecutiveMap).map(([k, v]) => ({ type: k, count: v, pct: pct(v) })),
    blueDist: Object.entries(blueMap).map(([k, v]) => ({ num: Number(k), count: v, pct: pct(v) })).sort((a, b) => b.count - a.count),
    latestRecords: rows.slice(-5).reverse().map(r => ({
      period: r.period,
      date: r.date,
      reds: [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6],
      blue: r.blue,
    })),
    zoneDensities: [5, 10, 15, 20, 30, 40, 60, rows.length].map(count => {
      const slice = rows.slice(-count);
      const actualCount = slice.length;
      const rows2 = slice.map(r => {
        const reds = [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6];
        return {
          period: r.period,
          date: r.date,
          z1: reds.filter(n => n >= 1 && n <= 11).length,
          z2: reds.filter(n => n >= 12 && n <= 22).length,
          z3: reds.filter(n => n >= 23 && n <= 33).length,
        };
      });
      let totalZ1 = 0, totalZ2 = 0, totalZ3 = 0;
      for (const r of slice) {
        const reds = [r.red1, r.red2, r.red3, r.red4, r.red5, r.red6];
        totalZ1 += reds.filter(n => n >= 1 && n <= 11).length;
        totalZ2 += reds.filter(n => n >= 12 && n <= 22).length;
        totalZ3 += reds.filter(n => n >= 23 && n <= 33).length;
      }
      const maxPerZone = actualCount * 6;
      return {
        count: actualCount,
        rows: rows2,
        summary: [
          { zone: '一区 1-11', count: totalZ1, density: Math.round((totalZ1 / maxPerZone) * 10000) / 100 },
          { zone: '二区 12-22', count: totalZ2, density: Math.round((totalZ2 / maxPerZone) * 10000) / 100 },
          { zone: '三区 23-33', count: totalZ3, density: Math.round((totalZ3 / maxPerZone) * 10000) / 100 },
        ],
      };
    }),
  };
}
