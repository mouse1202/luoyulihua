#!/usr/bin/env node
// 本機預覽用的小型靜態伺服器（不需要安裝任何套件）。
//   node tools/serve.js            → http://localhost:5173
//   node tools/serve.js 8080       → 換個 port
//   node tools/serve.js --stub     → 掛上 tools/stub.js（記憶體假後端，不碰正式站）
//
// 因為網頁用了 ES module，直接用 file:// 打開會被瀏覽器擋，一定要透過 http。

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ARGS = process.argv.slice(2);
const STUB = ARGS.includes("--stub");
const PORT = Number(ARGS.find((a) => /^[0-9]+$/.test(a))) || 5173;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);
  let file = path.join(ROOT, url === "/" ? "index.html" : url);

  // 不准跳出專案資料夾
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("404");
    return;
  }
  // 假後端要在網頁自己的 script 之前掛上去，不然第一輪呼叫就打到正式站了
  if (STUB && file.endsWith("index.html")) {
    const html = fs.readFileSync(file, "utf8").replace(
      "<body>",
      `<body>\n<script src="/tools/stub.js?v=${Date.now()}"></script>`);
    res.writeHead(200, {
      "Content-Type": TYPES[".html"],
      "Cache-Control": "no-store",
    });
    res.end(html);
    return;
  }
  res.writeHead(200, {
    "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
    "Cache-Control": "no-store",
  });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => {
  console.log(`落雨梨花 → http://localhost:${PORT}` + (STUB ? "（假後端）" : ""));
});
