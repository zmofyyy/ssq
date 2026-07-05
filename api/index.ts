import express from 'express';
import cors from 'cors';
import { historyRouter } from './routes/history.js';
import { getRecordCount } from './database.js';

export function createServer() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.use('/api/history', historyRouter);

  app.get('/api/status', (_req, res) => {
    res.json({ status: 'ok', recordCount: getRecordCount() });
  });

  return app;
}

const PORT = process.env.API_PORT || 3001;

const app = createServer();
app.listen(PORT, () => {
  console.log(`SSQ API server running on http://localhost:${PORT}`);
  console.log(`Record count: ${getRecordCount()}`);
});
