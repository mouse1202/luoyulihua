# 部署後端 Edge Function 到正式站。用法（PowerShell）：
#   .\tools\deploy.ps1
#
# --no-verify-jwt 絕對不能拿掉。這個網站沒有用 Supabase 的登入系統，
# 權限是靠自己發的通行證（token）擋的。少了這個參數，整個 API 會全部
# 回 401，網站等於掛掉。
#
# --remote=<ref> 是 CLI 3.x 的寫法（2.x 的 --project-ref 已經不建議用）。
# project_id 則是從 supabase/config.toml 讀的，那個檔案不能刪。

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
npx supabase functions deploy lylhapi --remote=ggjdradkqlsncilqkovd --no-verify-jwt
