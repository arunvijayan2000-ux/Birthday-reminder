const express = require('express');
const { Pool } = require('pg');
const webpush = require('web-push');
const path = require('path');

const {
  DATABASE_URL, APP_PASSWORD, CRON_SECRET,
  VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT,
  TZ_NAME = 'Asia/Kolkata', PORT = 3000
} = process.env;

const pool = new Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false } });
webpush.setVapidDetails(VAPID_SUBJECT || 'mailto:admin@example.com', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_, res) => res.send('ok'));

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS birthdays (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      month SMALLINT NOT NULL CHECK (month BETWEEN 1 AND 12),
      day SMALLINT NOT NULL CHECK (day BETWEEN 1 AND 31),
      year SMALLINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notify_log (day DATE PRIMARY KEY);
  `);
}

// ---- auth for everything under /api except the cron trigger ----
function requireAuth(req, res, next) {
  if (!APP_PASSWORD || req.get('x-app-password') !== APP_PASSWORD) return res.status(401).json({ error: 'unauthorized' });
  next();
}

const wrap = fn => (req, res) => fn(req, res).catch(e => { console.error(e); res.status(500).json({ error: 'server error' }); });

app.get('/api/config', requireAuth, (_, res) => res.json({ vapidPublicKey: VAPID_PUBLIC_KEY }));

app.get('/api/birthdays', requireAuth, wrap(async (_, res) => {
  const { rows } = await pool.query('SELECT id, name, month, day, year FROM birthdays ORDER BY month, day, name');
  res.json(rows);
}));

app.post('/api/birthdays', requireAuth, wrap(async (req, res) => {
  const { name, month, day, year } = req.body || {};
  const m = Number(month), d = Number(day), y = year ? Number(year) : null;
  if (!name || !String(name).trim() || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return res.status(400).json({ error: 'invalid input' });
  const { rows } = await pool.query(
    'INSERT INTO birthdays (name, month, day, year) VALUES ($1,$2,$3,$4) RETURNING id, name, month, day, year',
    [String(name).trim().slice(0, 60), m, d, y]);
  res.status(201).json(rows[0]);
}));

app.delete('/api/birthdays/:id', requireAuth, wrap(async (req, res) => {
  await pool.query('DELETE FROM birthdays WHERE id = $1', [Number(req.params.id)]);
  res.status(204).end();
}));

app.post('/api/subscribe', requireAuth, wrap(async (req, res) => {
  const s = req.body || {};
  if (!s.endpoint || !s.keys) return res.status(400).json({ error: 'invalid subscription' });
  await pool.query(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES ($1,$2,$3)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
    [s.endpoint, s.keys.p256dh, s.keys.auth]);
  res.status(201).json({ ok: true });
}));

// ---- daily trigger: call once each morning (see README) ----
function todayInTz() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ_NAME, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).reduce((a, x) => (a[x.type] = x.value, a), {});
  return { y: +p.year, m: +p.month, d: +p.day, iso: `${p.year}-${p.month}-${p.day}` };
}
const isLeap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

app.all('/api/cron', wrap(async (req, res) => {
  const key = req.get('x-cron-secret') || req.query.key;
  if (!CRON_SECRET || key !== CRON_SECRET) return res.status(401).json({ error: 'unauthorized' });

  const t = todayInTz();
  if (req.query.force !== '1') {
    const ins = await pool.query('INSERT INTO notify_log (day) VALUES ($1) ON CONFLICT DO NOTHING RETURNING day', [t.iso]);
    if (!ins.rowCount) return res.json({ sent: 0, note: 'already sent today' });
  }

  // Feb 29 birthdays are celebrated on Feb 28 in non-leap years
  const leapFix = t.m === 2 && t.d === 28 && !isLeap(t.y);
  const { rows: people } = await pool.query(
    `SELECT name, year FROM birthdays WHERE (month = $1 AND day = $2) OR ($3 AND month = 2 AND day = 29) ORDER BY name`,
    [t.m, t.d, leapFix]);
  if (!people.length) return res.json({ sent: 0, note: 'no birthdays today' });

  const body = people.map(p => p.year && t.y - p.year > 0 ? `${p.name} (turning ${t.y - p.year})` : p.name).join(', ');
  const payload = JSON.stringify({ title: people.length > 1 ? '🎂 Birthdays today' : '🎂 Birthday today', body });

  const { rows: subs } = await pool.query('SELECT endpoint, p256dh, auth FROM push_subscriptions');
  let sent = 0;
  await Promise.all(subs.map(async s => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [s.endpoint]);
      else console.error('push failed', e.statusCode, e.body);
    }
  }));
  res.json({ sent, birthdays: people.length });
}));

initDb().then(() => app.listen(PORT, () => console.log('listening on', PORT)))
  .catch(e => { console.error('DB init failed', e); process.exit(1); });
