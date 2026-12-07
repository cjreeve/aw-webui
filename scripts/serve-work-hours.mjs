import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { macSleepHistory } from './work-hours-sleep.mjs';

const app = express();
const sleepHistory = macSleepHistory({ cacheFile: process.env.WORK_HOURS_SLEEP_CACHE });
const port = Number(process.env.WORK_HOURS_PORT || 27180);
const upstream = process.env.WORK_HOURS_UPSTREAM || 'http://127.0.0.1:5600';
app.get('/work-hours/sleep', async (_request, response) => {
  response.set('Cache-Control', 'no-store');
  try {
    response.json(await sleepHistory());
  } catch (error) {
    console.error('Could not read macOS sleep history:', error.message);
    response.sendStatus(503);
  }
});
app.use(
  createProxyMiddleware({
    pathFilter: '/api/**',
    target: upstream,
    changeOrigin: true,
  })
);
app.use(express.static(process.env.WORK_HOURS_DIST || 'dist'));
app.listen(port, '127.0.0.1');
