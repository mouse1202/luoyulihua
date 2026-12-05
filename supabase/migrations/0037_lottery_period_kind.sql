/* 期別格式改過之後，舊資料要跟著改名。

   0036 的期別只有月份（2026-11）。後來加了「全勤」這個算法，期別變成
   「月份・計分方式」（2026-11・總分），讓全勤獎跟總分抽獎各自一本帳。

   問題是改格式的時候沒有一起搬舊資料：線上已經有一場 11 月的抽獎
   （27 筆紀錄、10 個人被扣掉 10 顆球），那些列的 period 還是舊的
   2026-11，新版前端算出來的 key 是 2026-11・總分，對不上 ——
   結果那 10 顆已經抽掉的球在畫面上整個長回來，那些人可以被再抽一次。

   這一支把舊格式補上計分方式。判斷方式是「period 裡沒有『・』」，
   新寫進來的一定有，所以重跑也不會重複加。
   紀錄表照它自己那一列的 score_kind 補，不是一律當成總分。 */

update public.lottery_spent
   set period = period || '・總分',
       updated_at = now()
 where period <> '' and position('・' in period) = 0;

/* lottery_draws 平常只能 insert 跟 select，這裡是唯一一次例外：
   改的是期別的「寫法」，不是誰中獎、什麼時候中的 —— 那些一個字都沒動。 */
update public.lottery_draws
   set period = period || '・' || case score_kind
         when 'score'   then '出勤分'
         when 'perfect' then '全勤'
         else '總分'
       end
 where period <> '' and position('・' in period) = 0;
