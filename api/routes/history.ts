import { Router } from 'express';
import {
  getAllRecords,
  getRecordCount,
  getLatestPeriod,
  addRecord,
  addRecords,
  removeRecord,
  getTrendData,
  incrementalSync,
  getGlobalStats,
} from '../database.js';

export const historyRouter = Router();

historyRouter.get('/all', (_req, res) => {
  try {
    const records = getAllRecords();
    res.json({ count: records.length, records });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

historyRouter.get('/count', (_req, res) => {
  try {
    const count = getRecordCount();
    const latest = getLatestPeriod();
    res.json({ count, latestPeriod: latest });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

historyRouter.get('/trend', (req, res) => {
  try {
    const count = parseInt(req.query.count as string) || 30;
    const data = getTrendData(count);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

historyRouter.get('/stats', (req, res) => {
  try {
    const count = parseInt(req.query.count as string) || 3380;
    const data = getGlobalStats(count);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

historyRouter.post('/sync', async (_req, res) => {
  try {
    const result = await incrementalSync();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || '同步失败' });
  }
});

historyRouter.post('/add', (req, res) => {
  try {
    const { period, date, reds, blue } = req.body;
    if (!period || !date || !Array.isArray(reds) || reds.length !== 6 || blue == null) {
      return res.status(400).json({ error: '参数不完整' });
    }
    const ok = addRecord({ period, date, reds, blue });
    if (!ok) return res.status(409).json({ error: '期号已存在' });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

historyRouter.post('/batch', (req, res) => {
  try {
    const { records } = req.body;
    if (!Array.isArray(records) || records.length === 0) {
      return res.status(400).json({ error: 'records 不能为空' });
    }
    const inserted = addRecords(records);
    res.json({ inserted, total: getRecordCount() });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

historyRouter.delete('/:period', (req, res) => {
  try {
    const ok = removeRecord(req.params.period);
    if (!ok) return res.status(404).json({ error: '期号不存在' });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});
