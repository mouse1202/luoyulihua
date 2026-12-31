# tools

跑之前不用裝任何東西，只要有 node。路徑都寫死成這個專案，從哪裡跑都一樣。

| 檔案 | 做什麼 |
|---|---|
| `serve.js` | 本機預覽用的靜態伺服器。加 `--stub` 會掛上假後端。 |
| `stub.js` | 記憶體假後端。攔 fetch，用假資料回答，可以在 localhost 真的動手操作排表工具，完全不碰正式站、也不用輸入密碼。`window.__STUB` 看得到內容。 |
| `check.js` | `index.html` 的三塊 inline script 各自編譯得過嗎。**改完 index.html 一定要跑這支** —— 整份網頁是單一檔案，一個語法錯誤就全白。 |
| `crosscheck.js` | 前端的 `FNS` 清單 vs 後端 `handlers` 的鍵，一一對得上嗎。加新 API 時兩邊漏一邊的話，線上會回「未知的函式」。 |
| `prejoincheck.js` | 存名單時「自動補 X」那道保險絲還在嗎。見下。 |
| `rostercheck.js` | 排表工具的回歸測試（88 條）：團／隊／搬家／存檔／後端對帳／純函式。 |
| `whitecheck.js` | 白牌（第七種出勤狀態）。出勤率完全不算、排表照樣收他、欄位有沒有錯位。 |
| `cmdcheck.js` | 一團多個指揮欄（最多四個）。改團名／刪團／收欄位三個地方有沒有都用同一份後綴表。 |
| `deploy.ps1` | 部署後端。**這台機器的執行原則擋 .ps1**，要用 `powershell -ExecutionPolicy Bypass -File tools\deploy.ps1`，或直接下面那一行。 |

## 為什麼有 prejoincheck.js

2026/12/21 12:55，86 個人、46 場、2026 格原本「沒有紀錄」的出勤被寫成 X。
在這套系統裡「沒有紀錄」＝ 視同出勤，所以那等於 2026 次出勤變成缺席。
（備份：`_bak_prejoin_x_20261221`。11/13 也發生過一次，那次的備份
`_bak_prejoin_x_20261113` 確認復原完成後已經刪掉。）

原因是 `saveByCategory` 存名單是「讀出原本有誰 → 整份刪掉 → 整份插回去」，
三步沒有交易保護。那天同一個操作跑了兩次，第二個在第一個「刪光」之後、
「插回去」之前讀名單，讀到 0 人，於是整份名單都算新加的 —— 新加的人會被
自動補入幫前的 X。

現在有三道：讀取會檢查錯誤、讀到的人數要跟 count 對得起來、一次補超過
半份名單就擋下來。`prejoincheck.js` 就是守著這三道不要被改掉。

## 這個資料夾為什麼存在

這些工具本來放在暫存目錄，被系統清掉過兩次。放進 git 就不會再不見。

## 怎麼跑

```
node tools/check.js
node tools/crosscheck.js
node tools/prejoincheck.js
node tools/rostercheck.js
node tools/whitecheck.js
node tools/cmdcheck.js
```

要用手操作網頁的話：

```
node tools/serve.js --stub      # → http://localhost:5173
```

假後端開場有兩場資料：`1205幫戰` 排過（三團、三隊、九個人、含指揮二），
`1212幫戰` 完全沒排過（團要退回三個預設）。`1205幫戰` 另外掛了三個白牌、
請假／臨時請假／X／藍牌各一個，用來看左欄那幾格。重新整理就回到初始狀態。

## 部署後端

```
npx supabase functions deploy lylhapi --remote=ggjdradkqlsncilqkovd --no-verify-jwt
```

`--no-verify-jwt` 不能拿掉。這個網站沒有用 Supabase 的登入系統，權限是靠
自己發的通行證擋的 —— 少了這個參數，整個 API 會全部回 401，網站等於掛掉。

**後端要先部署，再 git push。** 反過來的話線上會變成「新前端＋舊後端」，
新功能會以各種看不出原因的方式怪怪的（12/28 加白牌那次就是這樣：白牌的人
會從排表的姓名下拉整個消失）。

## 還沒補回來的

`springcheck.js`（50 條）在暫存目錄被清掉時沒了，還沒重寫。
