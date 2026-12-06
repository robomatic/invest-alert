// Writes a workflow step's outcome + log tail into D1 `runs`, so failures are visible without the Actions UI.
import { readFileSync, existsSync } from 'node:fs';
import { loadEnv, d1 } from './lib/env.mjs';
const [job, status, logFile] = process.argv.slice(2);
const db = d1(loadEnv());
const tail = logFile && existsSync(logFile) ? readFileSync(logFile, 'utf8').replace(/\x1b\[[0-9;]*m/g, '').slice(-1500) : '';
await db.prepare('INSERT INTO runs(job,started_at,ms,ok,info) VALUES (?,?,?,?,?)')
  .bind(job, Date.now(), 0, status === 'success' ? 1 : 0, JSON.stringify({ status, tail })).run();
