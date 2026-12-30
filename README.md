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

The router reports every 30 seconds and only connects outwards. It obeys five words from the app: add, del, kick, unlock, ext (set the end time).
If the app or the internet is down, the hotspot keeps selling, expiring and reminding by itself.

## Phone alerts
Setup > Phone alerts, on each phone that should get them. One message after 5 minutes without a report, one when the router is back. On iPhone, add the page to the Home Screen first.

## QR codes on vouchers
The code opens `http://10.5.50.1/login` with the voucher filled in. The router must accept this kind of sign-in:
`/ip hotspot profile set hsprof-days login-by=cookie,http-chap,http-pap`

## Public page
`/wifi` (Swahili) and `/wifi?lang=en`. No sign-in. Shows packages, prices and the support phone.

## Backups
The router fetches a copy every 6 hours (`hotspot-backup-0.json` to `-9.json` under Files). Restore from Setup.

## Wrong codes
10 wrong codes in 10 minutes stops that phone for 10 minutes (script `hotspot-guard`).

## Renewals
Add days sends the router the final end time, so a repeated message changes nothing. Each renewal is its own sale and can be undone. Needs router script version 3 (paste the connection command again).

## Agents
A batch given to an agent keeps the commission it had that day. Owed = sales - commission - payments.

## Logins for other people
Setup > Logins for other people. The admin signs in with the username `admin` and `ADMIN_PASSWORD`.
- **Seller**: linked to an agent. Sells the codes given to that agent, one at a time, adds days at the normal price, and helps their own customers. Sees only their own sales and debt. They stop at the agent's limit.
- **View only**: status, number online, totals and a monthly report to print. No codes and no phones. The admin can hide money.

The admin sends a link that works once, for 3 days, and the person chooses a password. Switching a login off signs them out at once.
A batch that was printed or downloaded is not offered on the seller's phone, so a code can't be sold twice.
Logins are not in the backup file. After a restore on an empty database, make them again.

## Test
`TEST_DB=postgres://... npm test` (this erases that database, so never use the real one)
