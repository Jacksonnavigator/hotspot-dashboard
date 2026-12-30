# Hotspot dashboard

Live view, voucher batches and income tracking for a MikroTik hotspot (RouterOS 7). Runs on Render with a Postgres database.

## Settings (Render > Environment)
| Name | What it is |
|---|---|
| `DATABASE_URL` | Connection string from Neon |
| `ADMIN_PASSWORD` | Your dashboard password, at least 8 characters |
| `SESSION_SECRET` | Made by Render |
| `ROUTER_TOKEN` | Made by Render. The MikroTik uses it to prove who it is |

## Connect the router
Open the dashboard, go to Setup, press "Show connection command" and paste it into the WinBox terminal.
To disconnect: `/system scheduler remove hotspot-web; /system script remove hotspot-web`

The router reports every 30 seconds and only connects outwards. It obeys four words from the app: add, del, kick, unlock.
If the app or the internet is down, the hotspot keeps selling, expiring and reminding by itself.

## Phone alerts
Setup > Phone alerts, on each phone that should get them. One message after 5 minutes without a report, one when the router is back. On iPhone, add the page to the Home Screen first.

## QR codes on vouchers
The code opens `http://10.5.50.1/login` with the voucher filled in. The router must accept this kind of sign-in:
`/ip hotspot profile set hsprof-days login-by=cookie,http-chap,http-pap`

## Agents
A batch given to an agent keeps the commission it had that day. Owed = sales - commission - payments.

## Test
`TEST_DB=postgres://... npm test` (this erases that database, so never use the real one)
