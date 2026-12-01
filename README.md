# Birthday Reminder (Render + Neon)

Node/Express web service, Neon Postgres, and Web Push for the daily morning notification.

## 1. Neon
Create a project, copy the connection string (it ends with `?sslmode=require`). Tables are created automatically on first start.

## 2. VAPID keys (once, on your computer)
    npx web-push generate-vapid-keys

## 3. Render
Push this folder to GitHub, then New > Blueprint (uses `render.yaml`), or New > Web Service with
Build `npm install` and Start `npm start`. Set these environment variables:

| Variable | Value |
|---|---|
| DATABASE_URL | Neon connection string |
| APP_PASSWORD | Password you type into the app |
| CRON_SECRET | Long random string |
| VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY | From step 2 |
| VAPID_SUBJECT | `mailto:you@example.com` |
| TZ_NAME | `Asia/Kolkata` (your timezone) |

## 4. Daily trigger (8:00 AM IST = 02:30 UTC)
Render free web services sleep when idle, so use an external scheduler to call the endpoint every morning.
Free option: https://cron-job.org, a daily job that sends a GET to

    https://YOUR-APP.onrender.com/api/cron?key=YOUR_CRON_SECRET

Alternative: a Render Cron Job with schedule `30 2 * * *` and command
`curl -fsS -H "x-cron-secret: $CRON_SECRET" https://YOUR-APP.onrender.com/api/cron`

The endpoint sends only once per day. Add `&force=1` to resend while testing.

## 5. Use it
Open the app, enter the password, add birthdays, tap "Turn on morning notifications" on each device you want alerted.
On iPhone, add the page to the Home Screen first (required for web push).
