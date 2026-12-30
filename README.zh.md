# 化妝品進銷存

[English](README.md)

給一間小店用的網頁系統：進貨、批次庫存、銷售、退貨、利潤和報表。以手機使用為主，介面是繁體中文，金額用人民幣，日期以台北時間為準。不需要安裝任何 npm 套件：Node 同時提供網頁和 API，所有資料都在一個 SQLite 檔案裡。

## 示範版

**https://jinxyo8.github.io/cosmetics-inventory/** 用的是同一套網頁和計算程式，全部在瀏覽器裡執行，資料都是虛構的。輸入的內容只存在那個瀏覽器，可以隨時重設。只供試用，請不要輸入真實資料。

在電腦上自己產生：`npm ci --prefix demo && node demo/build.js`，再用任何網頁伺服器開啟 `demo/dist`。每次推送到 `main` 都會自動更新。

## 在電腦上試用

需要 Node 22.16 或以上。

```sh
APP_PASSWORD=自己定一個密碼 npm start   # http://localhost:3000
npm test
```

## 放到伺服器

需要一台裝了 Docker 的伺服器（Oracle Cloud 永久免費的就夠用），和一個指向它的網域。

1. 在 Oracle 的安全清單開放 80 和 443 埠。Oracle 的 Ubuntu 系統本身也會擋，要再執行：`sudo iptables -I INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT && sudo netfilter-persistent save`。
2. 在伺服器 clone 這個專案，執行 `cp .env.example .env`，填好 `APP_PASSWORD` 和 `DOMAIN`。
3. 執行 `docker compose up -d --build`。Caddy 會自動申請 HTTPS 憑證。
4. 輸入真實資料之前，先設定好下面的雲端備份。
5. 開啟系統自動更新：`sudo apt install unattended-upgrades`。

以後要更新：`git pull && docker compose up -d --build`。更改 `APP_PASSWORD` 會讓所有裝置登出。

Oracle 可能會收回閒置的免費伺服器。把帳戶升級成 Pay As You Go 就可以避免，只要不超過永久免費的額度，仍然不用付錢。

## 備份和還原

- 系統每晚 03:00 之後會寫一份 `goods-YYYY-MM-DD.db`，保留 30 天。
- **雲端備份：**開一個 Cloudflare R2 bucket，或使用 Google Drive。執行 `cp offsite.env.example offsite.env`，兩種選一種填好，再取消 `.env` 最後兩行的註解，然後執行 `docker compose up -d`。新的備份每小時上傳一次。
- 備份或上傳超過兩天沒成功、還沒設定雲端備份，或硬碟剩不到 10%，首頁都會提醒。
- **手動備份：**在「設定」可以下載資料庫檔案，或把全部資料匯出成 JSON。
- **還原：**`./scripts/restore.sh goods-2026-01-01.db`。程式會先檢查檔案，並保留被換掉的資料庫。正式使用前請先試一次。

## 數字怎麼算

- 金額以「分」的整數儲存，單位成本精確到 1/10000 元。四捨五入的零頭歸到金額最大的一項，所以按商品、按訂單、按日期三種報表的總數一分不差。
- 單位成本 =（商品總價 + 分攤運費）÷ 數量，每個批次分開計算。銷售預設先賣最早的批次，也可以自己選。
- 批次只要賣出過一件，成本就會鎖定，但仍可以修改數量和平台等資料。
- 退貨算在退貨當天。貨品放回庫存後才會扣回成本，並算在放回的那天。
- 營業額是零或負數時，毛利率留空。
- 貨品賣出後，就要把進貨價還給當初付錢的人（進貨單上的「付款人」），不含運費，也不分利潤。在「銷售 → 還款」勾選商品，就可以記錄已經還款。這只是記錄，不影響利潤。如果還款後貨品退回庫存，會顯示為多還了。
- 退貨給供應商的損益會另外顯示，不算在毛利裡。

需求文件沒有寫明、由開發時決定的做法：

- 記錯的銷售單可以「作廢」：貨品回到原批次，報表不再計入，也不再鎖定成本。
- 記錯的進貨單，只有在庫存還沒有其他變動時才可以刪除。
- 銷售運費按營業額分攤到每項商品，所以按商品看的毛利已經包含運費。
- 贈品和損壞的成本會從庫存價值移除，但不會從毛利扣除。
- 網路中斷後再按一次儲存，也只會記錄一次。

## 程式碼

`src/` 是伺服器程式。新版本啟動時，資料庫會自動升級。`purchases.js`、`sales.js`、`returns.js` 和 `inventory.js` 是計算規則，所有利潤數字都來自 `db.js` 裡的 `profit_event`。`public/` 是網頁，不需要編譯。`demo/` 把同一套程式做成瀏覽器示範版。
