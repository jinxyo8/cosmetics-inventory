# Cosmetics inventory & sales

[繁體中文](README.zh.md)

A small web app for one shop: purchases, batch stock, sales, returns, profit and reports. It is built for phones, the interface is Traditional Chinese, amounts are in CNY and days follow Taipei time. It has no npm dependencies: Node serves the pages and the API, and all data is one SQLite file.

## Demo

**https://jinxyo8.github.io/cosmetics-inventory/** runs the same pages and the same calculation code entirely in the browser, with made-up data. Entries stay in that browser and can be reset. It is for trying things out only, so do not enter real data there.

To build it locally: `npm ci --prefix demo && node demo/build.js`, then serve `demo/dist`. It is republished on every push to `main`.

## Try it on a computer

Needs Node 22.16 or newer.

```sh
APP_PASSWORD=choose-a-password npm start   # http://localhost:3000
npm test
```

## Put it on a server

You need a server with Docker (an Oracle Cloud Always Free instance is enough) and a domain pointing to it.

1. Open ports 80 and 443 in the Oracle security list. Oracle's Ubuntu images also block them locally: `sudo iptables -I INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT && sudo netfilter-persistent save`.
2. Clone this repository on the server, then `cp .env.example .env` and set `APP_PASSWORD` and `DOMAIN`.
3. `docker compose up -d --build`. Caddy obtains the HTTPS certificate by itself.
4. Set up the off-server backup below before entering real data.
5. Turn on system updates: `sudo apt install unattended-upgrades`.

To update later: `git pull && docker compose up -d --build`. Changing `APP_PASSWORD` signs out every device.

Oracle may reclaim idle free instances. Upgrading the account to Pay As You Go avoids this and stays free within the Always Free limits.

## Backup and restore

- The app writes `goods-YYYY-MM-DD.db` every night after 03:00 and keeps 30 days.
- **Off-server copy:** create a Cloudflare R2 bucket or use Google Drive, run `cp offsite.env.example offsite.env`, fill in one of the two, uncomment the two lines at the end of `.env`, then run `docker compose up -d`. New backups upload every hour.
- The home screen warns when a backup or upload is more than two days old, when no off-server copy is set up, or when the disk has less than 10% left.
- **By hand:** 設定 (Settings) offers the database file and a JSON export of every table.
- **Restore:** `./scripts/restore.sh goods-2026-01-01.db`. It checks the file first and keeps the replaced database. Try this once before relying on it.

## How the numbers work

- Money is stored in whole cents and unit cost to 1/10000 yuan. Rounding leftovers go to the largest line, so the product, order and date reports always add up to the same cent.
- Unit cost = (line total + share of freight) ÷ quantity, kept per batch. Sales use the oldest batch first unless one is picked.
- Once a unit is sold, the batch cost is locked. Quantity and descriptive fields can still be edited.
- Returns count on the day they happen. The cost comes back only when the goods are put back in stock, on that day.
- Margin is blank when revenue is zero or negative.
- After a sale, the purchase price of the goods sold, without freight or profit, is owed to whoever paid for that purchase (the 付款人 on the purchase). Tick the items under 銷售 → 還款 to record the repayment. This is a record only and never changes profit. If repaid goods later return to stock, the amount shows as overpaid.
- The purchase-return gain or loss is shown separately and is not part of gross profit.

Choices made where the requirements were silent:

- A mistaken sale can be voided (作廢). Stock returns to its batch, the sale leaves the reports, and it no longer locks the cost.
- A mistaken purchase can be deleted only while nothing else has happened to its stock.
- Sales freight is shared across the lines by revenue, so profit by product includes it.
- The cost of gifts and damaged goods leaves inventory value but is not deducted from gross profit.
- Saving twice after a lost connection records the entry once.

## Code

`src/` holds the server. The database upgrades itself when a newer version starts. `purchases.js`, `sales.js`, `returns.js` and `inventory.js` hold the rules, and every profit figure sums the `profit_event` view in `db.js`. `public/` holds the pages, with no build step. `demo/` turns the same code into the browser demo.
