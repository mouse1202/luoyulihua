// 落雨梨花 幫會管理系統 API
//
// 前端（index.html）只認得這一個網址，所有資料存取都從這裡進出。
// 這支函式用 service_role 連資料庫，會繞過 RLS；資料表本身開了 RLS 但沒有任何 policy，
// 所以就算有人拿 anon key 直接打 REST API 也什麼都讀不到。
//
// 對應醉心亭的 zxtapi，差別只有 GUILD_NAME 與擁有者設定。

import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const GUILD_NAME = "落雨梨花";

// 登入識別是「角色名稱」，不是 Gmail。
//
// 擁有者完全寫死在這裡，access_requests 不會有他的資料列：
// 登入直接放行成「管理」，也不會出現在審核申請清單上。
// 這個名字是保留字 —— 別人拿去註冊不會建立紀錄，
// 否則會產生一筆管理員在清單上看不到、也刪不掉的冒名資料。
/* 這幾個人都是總管理。全部寫死在這裡，access_requests 裡有沒有他們的資料列
   都不影響 —— 判斷在查資料庫之前就先放行了。
   （冷語、淚雨寒 在 access_requests 裡本來各有一列「管理」，變成擁有者之後
     那兩列會從審核清冊上消失、也改不動，但留著不會有任何影響。） */
const OWNER_NAMES = ["鼠仔丶", "冷語", "淚雨寒"];
const OWNER_NAME = OWNER_NAMES[0];   // 訊息裡要提到「擁有者」時用第一個
function isOwner(n: unknown): boolean {
  return OWNER_NAMES.indexOf(normName(n)) >= 0;
}

// 戰鬥類型。要增減直接改這裡，另外記得同步 battles 的 check 約束與前端的下拉。
const BATTLE_TYPES = ["幫戰", "約戰", "龍虎", "內推"];

/* 權限身分組。各自能用什麼由 role_permissions 決定，這裡只是「有哪幾種身分」。
   「俱樂部」跟「幫眾」在後端看起來一樣（都沒有密碼），分開是為了在清冊上
   看得出誰是俱樂部的人。
   「指揮」是登入身分，跟排表下拉用的那份指揮名單（commander_names）無關。
   這裡與 access_requests 的 check 約束、前端的下拉要一起改。 */
const ACCESS_CATEGORIES = ["管理", "文書", "幫眾", "俱樂部", "指揮"];

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// 角色名稱只去頭尾空白，不轉小寫也不做其他正規化：
// 遊戲 ID 常有「丶」這類字元，動它反而會對不上。
function normName(n: unknown): string {
  return String(n ?? "").trim();
}

async function chk<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data;
}

/* 一次查詢最多只會回 1000 筆，超過的直接被切掉，不會報錯也不會有任何跡象。
   battle_players 我方已經有 1898 筆 —— 不分頁的話「累積統計」只讀得到前 1000 筆，
   所有人的場數加總剛好卡在 1000，等於有將近一半的戰績沒被算進去，
   而且少掉哪幾筆完全看回傳順序。roster_slots 也已經破千。

   這支負責把整份讀完：一頁一千筆，拿到不足一頁就代表讀完了。
   每一個用到的查詢都要自己帶 order —— 沒有排序的話，分頁之間可能重複或漏掉。 */
const PAGE_SIZE = 1000;
async function fetchAll<T = any>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    for (const r of rows) out.push(r);
    if (rows.length < PAGE_SIZE) break;
  }
  return out;
}

/* 2026/11/27 遊戲改版：戰績 CSV 的擊敗欄從「擊敗」變成「擊敗/清泉」，
   值長這樣 " 24/6"。清泉獨立存在 spring 欄，但對外一律把兩個數字加起來
   當作擊敗 —— 跟遊戲畫面上的「擊敗(含清泉)」一致，勝敗、擊殺王、累積統計
   全部照這個算。spring 原值照樣帶出去，前端才拆得出 30 (24+6) 這種格子。

   舊場次的 spring 是 0，所以 11/27 之前的數字一個都不會變。

   折算放在「從 battle_players 撈出來」這一關，後面不管是單場戰報、趨勢、
   最高紀錄還是累積統計，拿到的 kills 都已經是含清泉的了，不會有某一頁
   含、某一頁不含的情況。 */
function withSpring<T extends Record<string, any>>(rows: T[]): T[] {
  for (const r of rows) r.kills = (Number(r.kills) || 0) + (Number(r.spring) || 0);
  return rows;
}

/* 抽獎的期別。一個月一本帳 —— 抽獎是隔月抽上個月的獎，每個月的分數
   本來就不一樣，上個月中獎不該把這個月的球扣掉。
   值是前端算的（例如 2026-11），後端只負責當成 key 用，不解讀。 */
function normPeriod(p: unknown): string {
  const s = String(p ?? "").trim().slice(0, 60);
  // 空字串會讓所有月份共用一本帳，正是要避免的事，所以不接受
  return s;
}

/* 某一期「誰已經被抽掉幾顆球」。回的是 { 名字: 顆數 }，前端拿去跟分數相減。
   只回有扣過的人 —— 沒扣過的不必佔一筆，前端查不到就當 0。 */
async function currentSpent(period: string): Promise<Record<string, number>> {
  const rows = await fetchAll<any>((a, b) =>
    db.from("lottery_spent").select("name, spent").eq("period", period).range(a, b));
  const out: Record<string, number> = {};
  for (const r of rows) {
    const n = Number(r.spent);
    if (r.name && Number.isFinite(n) && n > 0) out[r.name] = Math.floor(n);
  }
  return out;
}

// 操作記錄保留幾筆。原本是 500，但實際用量約每天 31 筆 —— 只蓋得住兩個半星期，
// 三週前的異動要查「是誰改的」就已經查不到了。這張表很小，放大到 5000 大概是半年。
const ACTIVITY_LOG_KEEP = 5000;

async function appendActivityLog(actorEmail: string, actorRole: string, description: string) {
  await db.from("activity_log").insert({ actor_email: actorEmail || "", actor_role: actorRole || "", description });
  const { data } = await db.from("activity_log").select("id").order("id", { ascending: false }).range(ACTIVITY_LOG_KEEP, ACTIVITY_LOG_KEEP);
  if (data && data.length > 0) {
    await db.from("activity_log").delete().lte("id", data[0].id);
  }
}

/* 一次排表存檔寫成一筆操作記錄。
   前端只會送「跟畫面載入時不一樣」的格子，所以 rows 就是這次動到的範圍：
   自動存檔通常 1 格，「複製其他天配置」「複製第一場」則是一次 60 格。
   reason 由前端帶進來，分得出是手改的還是整份複製 —— 這兩件事的嚴重度差很多。 */
async function logRosterSave_(
  payload: any, date: string, session: string,
  rows: any[], commanders: any[],
  before: Record<string, { name: string; job: string; note: string }>,
  slotKey: (g: unknown, t: unknown, sl: unknown) => string,
) {
  const who = payload.actorRoleName || payload.actorEmail || "有人";
  const where = `「${date}」（${session === "2" ? "第二場" : "第一場"}）`;
  const reason = payload.reason || {};
  const blank = (v: string) => v || "（空白）";

  const nameChanged = rows.filter((r: any) => {
    const old = before[slotKey(r.group, r.team, r.slot)];
    return (old ? old.name : "") !== (r.name || "");
  });
  const otherChanged = rows.filter((r: any) => {
    const old = before[slotKey(r.group, r.team, r.slot)] || { name: "", job: "", note: "" };
    return old.name === (r.name || "") &&
      (old.job !== (r.job || "") || old.note !== (r.note || ""));
  });
  const one = (r: any) => {
    const old = before[slotKey(r.group, r.team, r.slot)];
    return `${r.group} ${r.team} 第${r.slot}格：「${blank(old ? old.name : "")}」→「${blank(r.name || "")}」`;
  };

  let msg = "";
  if (reason.kind === "copyOtherDay") {
    msg = `${who} 把${where}的排表整份覆蓋成「${reason.from}」的配置` +
      `（寫入 ${rows.length} 格，其中 ${nameChanged.length} 格換人）`;
  } else if (reason.kind === "copySession1") {
    msg = `${who} 把${where}的排表整份複製自第一場` +
      `（寫入 ${rows.length} 格，其中 ${nameChanged.length} 格換人）`;
  } else if (nameChanged.length === 1) {
    msg = `${who} 改了${where}排表的 ${one(nameChanged[0])}`;
  } else if (nameChanged.length > 1) {
    msg = `${who} 一次改了${where}排表的 ${nameChanged.length} 格：` +
      nameChanged.slice(0, 3).map(one).join("；") +
      (nameChanged.length > 3 ? " …等" : "");
  } else if (otherChanged.length > 0) {
    msg = `${who} 調整了${where}排表的 ${otherChanged.length} 格職業／備註（沒有換人）`;
  }

  if (commanders.length > 0) {
    const cmd = commanders.map((c: any) => `${c.group}＝${blank(c.name)}`).join("、");
    msg = msg ? `${msg}；指揮：${cmd}` : `${who} 改了${where}的指揮：${cmd}`;
  }

  // 什麼都沒真的變就不記（例如複製過來跟原本一模一樣），跟出勤那邊同一條規則
  if (msg) await appendRosterLog(payload.actorEmail, payload.actorRoleName, msg);
}

/* 排表的記錄獨立一張表。跟出勤混在一起的話，出勤一天就有幾十筆，
   排表存檔那幾筆會被沖到翻不到；而且保留上限是共用的，
   出勤記錄多的時候會把排表記錄一起擠掉。影片那邊早就是這樣分開的。 */
async function appendRosterLog(actorEmail: string, actorRole: string, description: string) {
  await db.from("roster_activity_log").insert({ actor_email: actorEmail || "", actor_role: actorRole || "", description });
  const { data } = await db.from("roster_activity_log").select("id").order("id", { ascending: false }).range(ACTIVITY_LOG_KEEP, ACTIVITY_LOG_KEEP);
  if (data && data.length > 0) {
    await db.from("roster_activity_log").delete().lte("id", data[0].id);
  }
}

async function appendVideoLog(actorEmail: string, actorRole: string, description: string) {
  await db.from("video_activity_log").insert({ actor_email: actorEmail || "", actor_role: actorRole || "", description });
  const { data } = await db.from("video_activity_log").select("id").order("id", { ascending: false }).range(ACTIVITY_LOG_KEEP, ACTIVITY_LOG_KEEP);
  if (data && data.length > 0) {
    await db.from("video_activity_log").delete().lte("id", data[0].id);
  }
}

// squad（身分組：幫眾／俱樂部／幫眾&俱樂部）只有主名單這一份有，外援與試訓是 null。
// 見 0022 migration：主名單與俱樂部合併成同一份之後，身分改用這個欄位分。
async function listByCategory(category: string) {
  const { data } = await db.from("roster_members").select("name,job,job2,squad").eq("category", category).order("sort_order");
  return (data ?? []).map((r) => ({ name: r.name, job: r.job, job2: r.job2 ?? "", squad: r.squad ?? "" }));
}
// 名單存檔是「整份刪掉再寫入」。9/17 22:25 有人在主名單沒載入成功的畫面按了儲存，
// 送上來的主名單是空的，69 人整批消失。所以現在：
//   · 要把一份有人的名單存成空的 → 拒絕
//   · 一次少掉一半以上（原本 10 人以上時）→ 拒絕
// 兩種都回傳目前人數，前端讓人確認過再帶 force 重送。
/* 哪些場次「已經打完了」。
   場次名稱只有 MMDD、沒有年份，直接比字串跨年會錯（1230 會被當成比 0105 大）。
   date_labels.created_at 是場次被建立的時間，實際上都落在比賽日前後一個月內，
   所以拿它來決定那個 MMDD 是哪一年：差超過半年就往前或往後挪一年。
   名字開頭不是 MMDD 的場次一律跳過 —— 看不懂的寧可不動。 */
/* 台北的「現在」。幫會在台北，所有「哪一天」的判斷都以台北為準。
   做法是把 UTC 時間往前撥 8 小時，再一律用 getUTC* 去讀 —— 這樣不管
   伺服器自己在哪個時區，算出來的日期都一樣。 */
function taipeiNow_(): Date {
  return new Date(Date.now() + 8 * 3600 * 1000);
}

/* 場次名稱開頭是 MMDD，沒有年份。用 date_labels.created_at 當基準推：
   跟基準差超過半年就往前／往後挪一年，跨年的 1228 跟 0103 才不會差一整年。

   回傳的是「那一天」當成 UTC 午夜的毫秒數 —— 它是個日期編號，不是真的時刻。
   要換成台北那天真正的 00:00，自己減 8 小時（見 videoCutoffMs_）。
   看不懂的場次名稱回 null。 */
function labelDayUtcMs_(label: string, createdAt: any, fallback: Date): number | null {
  const m = String(label ?? "").match(/^(\d{2})(\d{2})/);
  if (!m) return null;
  const mo = parseInt(m[1], 10), day = parseInt(m[2], 10);
  if (mo < 1 || mo > 12 || day < 1 || day > 31) return null;
  const base = createdAt ? new Date(createdAt) : fallback;
  const HALF_YEAR = 180 * 24 * 3600 * 1000;
  const year = base.getUTCFullYear();
  let when = Date.UTC(year, mo - 1, day);
  if (when - base.getTime() > HALF_YEAR) when = Date.UTC(year - 1, mo - 1, day);
  else if (base.getTime() - when > HALF_YEAR) when = Date.UTC(year + 1, mo - 1, day);
  return when;
}

/* 影片分的截止時刻：比賽當天不算，之後給整整兩天，第二天結束就截止。
   例：1104 打約戰 → 1105、1106 兩天可以交 → 1107 00:00（台北）截止。
   算式就是「比賽日 + 3 天的台北午夜」。回傳真正的 UTC 毫秒，
   可以直接拿去跟 uploaded_at 比。 */
function videoCutoffMs_(dayUtcMs: number): number {
  return dayUtcMs + 3 * 24 * 3600 * 1000 - 8 * 3600 * 1000;
}

async function pastLabels_(): Promise<string[]> {
  const { data } = await db.from("date_labels").select("label,created_at");
  // 比「今天」早的才算打完了，今天這場不算（新加的人還可以自己登記）。
  const now = taipeiNow_();
  const todayUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const out: string[] = [];
  (data ?? []).forEach((r: any) => {
    const when = labelDayUtcMs_(String(r.label ?? ""), r.created_at, now);
    if (when !== null && when < todayUtcMs) out.push(String(r.label));
  });
  return out;
}

/* 名單新加進來的人，加入之前那些場次一律記成 X。
   為什麼要寫進去：出勤沒有存過紀錄的人，畫面和匯出都當成「出勤」
   （見 exportAttendanceAll 的 statusMap[...] || "出勤"），所以一個這個月
   才進來的人，前面三十幾場會全部被算成出勤，出勤數整個灌水。

   只動主名單：外援不在出勤率的計算裡。
   只補已經打完的場次：還沒打的不碰，那是他可以自己登記的。
   已經有紀錄的格子一律不覆蓋 —— 名字被刪掉又加回來的人，舊紀錄要留著。 */
async function markPreJoinAbsent_(members: { name: string; job: string }[]) {
  if (members.length === 0) return { labels: 0, written: 0 };
  const labels = await pastLabels_();
  if (labels.length === 0) return { labels: 0, written: 0 };
  const rows: any[] = [];
  labels.forEach((label) => {
    members.forEach((m) => {
      // auto_x：這筆是系統猜的，不是人點的。改名救回來時要認得出來（0032）
      rows.push({ date_label: label, name: m.name, job: m.job, status: "X", auto_x: true });
    });
  });
  // (date_label, name) 有 UNIQUE 約束，ignoreDuplicates 就是「已經有的就跳過」
  const { data } = await db.from("attendance_records")
    .upsert(rows, { onConflict: "date_label,name", ignoreDuplicates: true })
    .select("id");
  return { labels: labels.length, written: (data ?? []).length };
}

async function saveByCategory(category: string, rows: any[], opts?: any) {
  // 同一份名單裡不該有重複的名字。名字等於識別碼，重複代表前端畫面疊到了
  // （名單管理連開好幾次，三份回應疊在同一個清單上），存進來的話
  // 出勤系統就會看到同一個人好幾行。這個不給 force 略過。
  const names = (rows ?? []).map((r) => (r && r.name ? String(r.name).trim() : "")).filter(Boolean);
  const seen = new Set<string>(), dups = new Set<string>();
  names.forEach((nm) => { if (seen.has(nm)) dups.add(nm); else seen.add(nm); });
  if (dups.size > 0) {
    return { success: false, code: "DUPLICATE_NAMES", duplicates: Array.from(dups),
      message: `名單裡有重複的名字：${Array.from(dups).slice(0, 10).join("、")}` };
  }

  const incoming = (rows ?? []).filter((r) => r && r.name).length;
  const { count: existing } = await db.from("roster_members")
    .select("id", { count: "exact", head: true }).eq("category", category);
  const had = existing ?? 0;
  if (!opts?.force) {
    if (incoming === 0 && had > 0) {
      return { success: false, code: "WOULD_EMPTY", existing: had, incoming,
        message: `目前有 ${had} 人，這次送出的是空的` };
    }
    if (had >= 10 && incoming < had * 0.5) {
      return { success: false, code: "BIG_SHRINK", existing: had, incoming,
        message: `目前有 ${had} 人，這次只剩 ${incoming} 人` };
    }
  }
  /* 整份刪掉之前先記下本來有誰，才分得出這次哪幾個是新加的。

     這一個讀取是「誰是新加的」唯一的依據，而「新加的」會被自動補 X。
     它讀歪了（錯誤、回 null、或是被另一個同時在跑的存名單刪到一半讀到）
     就會把整份名單當成新入幫的人，替所有人補一整排 X —— 12/21 就是這樣，
     86 個人、46 場、2026 筆（備份在 _bak_prejoin_x_20261221）。
     所以它是全檔唯一需要「讀到的東西要跟別的來源對得起來」的查詢。 */
  const { data: wasThere, error: wasErr } = await db.from("roster_members")
    .select("name").eq("category", category);
  const hadNames = new Set((wasThere ?? []).map((r: any) => String(r.name)));
  // had 是上面用 count 算的，兩個來源對不上就代表名單在這中間被動過
  const hadNamesTrusted = !wasErr && hadNames.size === had;

  await chk(db.from("roster_members").delete().eq("category", category).select("id"));
  // squad 只有主名單會送上來；外援／試訓送空字串，存成 null（check 約束只收那三種值）
  const clean = (rows ?? []).filter((r) => r && r.name)
    .map((r, i) => ({
      category, name: r.name, job: r.job ?? "", job2: r.job2 ?? "",
      squad: r.squad ? String(r.squad) : null,
      sort_order: i,
    }));
  if (clean.length > 0) await chk(db.from("roster_members").insert(clean).select("id"));

  /* 新加進來的人，加入前的場次補 X。只有主名單要做：
     出勤率只算主名單，外援補了也沒有用到。 */
  let preJoin: { labels: number; written: number; names: string[] } | null = null;
  if (category === "member") {
    const added = clean.filter((r) => !hadNames.has(String(r.name)))
      .map((r) => ({ name: String(r.name), job: String(r.job ?? "") }));

    /* 保險絲：一次補 X 補到半份名單以上，那不是真的來了那麼多新人，
       是上面那個讀取讀歪了。真實情況一次加的是個位數。

       門檻設成「≥10 人而且佔整份名單一半以上」：一次加 12 個人進 86 人的
       名單還是過得去，只有「整份都被當成新人」這種才擋。

       擋下來不會讓存名單失敗 —— 名單本身存得好好的，只是不補 X。
       補 X 可以事後手動補，補錯了要一格一格清。 */
    const bulk = added.length >= 10 && added.length * 2 >= clean.length;
    if (added.length > 0 && (!hadNamesTrusted || bulk)) {
      const why = !hadNamesTrusted
        ? `讀到的名單是 ${hadNames.size} 人、實際上有 ${had} 人，對不起來`
        : `${clean.length} 人的名單裡有 ${added.length} 個被當成新人，太多了`;
      await appendActivityLog(opts?.actorEmail ?? "", opts?.actorRoleName ?? "",
        `名單存好了，但沒有自動補 X：${why}。` +
        `保險起見這次跳過，請確認名單正確之後再手動處理。`);
      return { success: true, count: clean.length,
        preJoin: { labels: 0, written: 0, names: [], blocked: true, why } };
    }

    if (added.length > 0) {
      const res = await markPreJoinAbsent_(added);
      preJoin = { ...res, names: added.map((a) => a.name) };
      if (res.written > 0) {
        const who = opts?.actorRoleName || opts?.actorEmail || "有人";
        const shown = added.slice(0, 5).map((a) => a.name).join("、") +
          (added.length > 5 ? ` …等 ${added.length} 人` : "");
        await appendActivityLog(opts?.actorEmail ?? "", opts?.actorRoleName ?? "",
          `${who} 把 ${shown} 加進主名單；加入前已經打完的 ${res.labels} 場自動記為 X（寫入 ${res.written} 筆，本來就有紀錄的沒有動）`);
      }
    }
  }
  return { success: true, count: clean.length, preJoin };
}

/* ── 指揮名單 ──
   只在排表的「指揮」下拉出現，別的地方都看不到它（見 0027 migration）。
   只有姓名，沒有職業／身分組 —— 指揮不是被排進格子的人。 */
async function listCommanderNames() {
  const { data } = await db.from("commander_names")
    .select("name").order("sort_order").order("id");
  return (data ?? []).map((r) => ({ name: String(r.name ?? "") }));
}

async function saveCommanderNames(rows: any[], opts?: any) {
  const names = (rows ?? [])
    .map((r) => (r && r.name ? String(r.name).trim() : ""))
    .filter(Boolean);

  // 同一份名單不該有重複的名字：下拉會出現兩個一模一樣的選項，誰也分不出來
  const seen = new Set<string>(), dups = new Set<string>();
  names.forEach((nm) => { if (seen.has(nm)) dups.add(nm); else seen.add(nm); });
  if (dups.size > 0) {
    return { success: false, code: "DUPLICATE_NAMES", duplicates: Array.from(dups),
      message: `指揮名單裡有重複的名字：${Array.from(dups).slice(0, 10).join("、")}` };
  }

  /* 整份覆寫，所以跟其他名單一樣要防「畫面沒載入成功就按儲存」把名單清空。
     門檻比主名單寬鬆：指揮名單本來就只有幾個人，照「少掉一半就擋」的規則
     會連正常的「四個刪成一個」都擋掉。這裡只擋「本來有人、送上來是空的」。 */
  const { count: existing } = await db.from("commander_names")
    .select("id", { count: "exact", head: true });
  const had = existing ?? 0;
  if (!opts?.force && names.length === 0 && had > 0) {
    return { success: false, code: "WOULD_EMPTY", existing: had, incoming: 0,
      message: `目前指揮名單有 ${had} 人，這次送出的是空的` };
  }

  const { data: wasThere } = await db.from("commander_names").select("name");
  const before = (wasThere ?? []).map((r: any) => String(r.name));

  await chk(db.from("commander_names").delete().gte("id", 0).select("id"));
  if (names.length > 0) {
    const now = new Date().toISOString();
    await chk(db.from("commander_names")
      .insert(names.map((name, i) => ({ name, sort_order: i, updated_at: now })))
      .select("id"));
  }

  // 只有真的有變才寫記錄，不然每按一次儲存就多一筆沒用的
  const added = names.filter((n) => before.indexOf(n) === -1);
  const removed = before.filter((n) => names.indexOf(n) === -1);
  if (added.length || removed.length) {
    const who = opts?.actorRoleName || opts?.actorEmail || "有人";
    const parts: string[] = [];
    if (added.length) parts.push(`加入 ${added.join("、")}`);
    if (removed.length) parts.push(`移除 ${removed.join("、")}`);
    await appendActivityLog(opts?.actorEmail ?? "", opts?.actorRoleName ?? "",
      `${who} 改了指揮名單：${parts.join("；")}（現在 ${names.length} 人）`);
  }
  return { success: true, count: names.length };
}

async function getAttendanceCandidates() {
  const { data } = await db.from("roster_members").select("name,job,job2,category,squad").order("category").order("sort_order");
  return (data ?? []).map((r) => ({
    name: r.name, job: r.job, job2: r.job2 ?? "", category: r.category, squad: r.squad ?? "",
  }));
}

async function getAttendanceByDate(date: string) {
  const { data } = await db.from("attendance_records").select("name,job,status,updated_at").eq("date_label", date);
  return (data ?? []).map((r) => ({
    name: r.name, job: r.job, status: r.status,
    // 這一筆最後是什麼時候被改的。操作記錄只留最近 ACTIVITY_LOG_KEEP 筆，
    // 更早的異動查不到「是誰」，但這個時間永遠都在。
    updatedAt: r.updated_at ? String(r.updated_at).slice(0, 19).replace("T", " ") : "",
  }));
}

/* 團也是每一場自己的（0040）。

   一場（日期＋場次）一列都沒有 ＝ 還沒動過團，回傳預設的那三團。過去那 71 場
   都走這條，所以 0040 不用搬任何資料，畫面也一格都不會變；第一次存檔時那三列
   才真的寫進去。

   為什麼團不能跟隊一樣靠 roster_slots 推回來：一個團如果一隊都沒有，
   roster_slots 裡完全沒有它的痕跡 —— 加了團、還沒排人就重整，它會消失。 */
const ROSTER_GROUPS_DEFAULT = [
  { name: "團一進攻", ord: 1, commanders: 1 },
  { name: "團二進攻", ord: 2, commanders: 1 },
  { name: "防守團", ord: 3, commanders: 2 },
];

/* 一團最多幾個指揮欄。跟 0043 的 check (commanders between 1 and 4) 同一個數字，
   前端的 ROSTER_MAX_COMMANDERS 也是，三邊要一致。 */
const ROSTER_MAX_COMMANDERS = 4;

/* 第 n 個指揮欄在 roster_commanders 裡的 grp。
   唯一鍵是 (date_label, session, grp)，所以每一欄要有自己的 grp：
     第 1 欄   團名           ← 舊資料都是這樣存的，不能動
     第 2 欄   團名指揮二
     第 3 欄   團名指揮三
     第 4 欄   團名指揮四
   前端的 COMMANDER_SUFFIXES 是同一份，兩邊要一致。 */
const COMMANDER_SUFFIXES = ["", "指揮二", "指揮三", "指揮四"];

function commanderGrpsOf_(name: string, n: number): string[] {
  const cnt = clampCommanders_(n);
  return COMMANDER_SUFFIXES.slice(0, cnt).map((s) => `${name}${s}`);
}

function clampCommanders_(n: any): number {
  const v = Math.round(Number(n) || 1);
  if (!(v >= 1)) return 1;
  return v > ROSTER_MAX_COMMANDERS ? ROSTER_MAX_COMMANDERS : v;
}

async function getGroupsByDate(date: string, session: string) {
  const { data } = await db.from("roster_groups").select("name,grp_ord,commanders")
    .eq("date_label", date).eq("session", String(session))
    .order("grp_ord").order("id");
  if (!data || data.length === 0) return ROSTER_GROUPS_DEFAULT.map((g) => ({ ...g }));
  return data.map((r, i) => ({
    name: String(r.name),
    ord: Number(r.grp_ord) || (i + 1),
    commanders: clampCommanders_(r.commanders),
  }));
}

/* 下一個還沒被用掉的預設隊名：一隊…十隊，再往上就第 11 隊。
   前端的 nextTeamName_ 是同一套規則，兩邊要一致 —— 整隊搬家撞名時
   後端自己改名，前端拿回傳的名字顯示。 */
const TEAM_NUM = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
function nextFreeTeamName(used: Record<string, boolean>): string {
  for (let i = 0; i < 20; i++) {
    const nm = i < TEAM_NUM.length ? `${TEAM_NUM[i]}隊` : `第${i + 1}隊`;
    if (!used[nm]) return nm;
  }
  return "";
}

/* 改團名／刪團之前要先把預設的那三團寫成真的列，不然沒有東西可以改。 */
async function ensureRosterGroups(date: string, session: string) {
  const { data } = await db.from("roster_groups").select("id")
    .eq("date_label", date).eq("session", session).limit(1);
  if (data && data.length > 0) return;
  await db.from("roster_groups").insert(ROSTER_GROUPS_DEFAULT.map((g) => ({
    date_label: date, session, name: g.name, grp_ord: g.ord, commanders: g.commanders,
  })));
}

/* 隊伍是每一場自己加的，所以「這一團有哪幾隊、順序是什麼」只能從列本身看出來。
   照 (隊序, 格號) 排，前端照這個順序把隊伍畫出來；匯出的試算表也是讀同一份。
   grp 不排序 —— 團的順序存在 roster_groups，所以每一列再帶一個 groupOrd 出去，
   戰績與影片清冊的分組順序靠它（它們只拿得到格子，拿不到團的清單）。 */
async function getRosterByDate(date: string, session: string, groupsIn?: any[]) {
  const groups = groupsIn ?? await getGroupsByDate(date, String(session));
  const ordOf: Record<string, number> = {};
  groups.forEach((g: any) => { ordOf[String(g.name)] = Number(g.ord) || 0; });
  const { data } = await db.from("roster_slots").select("grp,team,slot,name,job,note,is_second,team_ord")
    .eq("date_label", date).eq("session", String(session))
    .order("team_ord").order("slot").order("id");
  return (data ?? []).map((r) => ({
    group: r.grp, team: r.team, slot: r.slot, name: r.name, job: r.job, note: r.note,
    isSecond: !!r.is_second, teamOrd: Number(r.team_ord) || 0,
    // 不在清單上的團（改名改到一半之類）排到最後，不要插在中間
    groupOrd: ordOf[String(r.grp)] ?? 99,
  }));
}

// 這一份排表最後被誰動過是什麼時候。前端拿來顯示「資料時間」，
// 讓人看得出手上這份是不是已經被別人改新了。
async function getRosterUpdatedAt(date: string, session: string): Promise<string> {
  const { data } = await db.from("roster_slots").select("updated_at")
    .eq("date_label", date).eq("session", String(session))
    .order("updated_at", { ascending: false }).limit(1);
  // 回原始時間戳就好，格式化交給前端 —— 這裡是 UTC，
  // 在後端切成 HH:MM:SS 會跟前端的本地時間差 8 小時。
  const t = data && data.length ? data[0].updated_at : null;
  return t ? String(t) : "";
}
async function getCommandersByDate(date: string, session: string) {
  const { data } = await db.from("roster_commanders").select("grp,name")
    .eq("date_label", date).eq("session", String(session)).order("id");
  return (data ?? []).map((r) => ({ group: r.grp, name: r.name }));
}

/* ── 出勤率統計 ──
   回傳「原始的格子」，不在後端算出勤率：前端的篩選（身分組、職業、
   月份、比賽類型、哪幾場）換一下就要重算，每換一次都往後端跑一趟太慢，
   而且 113 人 x 39 場 = 4407 格，用一個字元表示一格也才 4KB。

   一格一個字元：
     -  沒有紀錄（視同出勤 —— 這是幫會的慣例，只有例外才登記）
     O  出勤        L  請假        T  臨時請假
     Y  黃牌        B  藍牌（人有來，打到一半消失）
     X  X（沒說一聲就沒出現）
     ?  其他看不懂的狀態（有就是資料有問題，前端會標出來）
   出勤率 = 出勤 /（出勤＋請假＋臨時請假＋黃牌＋藍牌），X 不算在分母裡。
   黃牌與藍牌都算分母不算出勤：一個是處分，一個是沒把那一場打完。

   另外回一份 vids，格式一樣是一場一個字元：
     1  那一場有交影片，而且在截止前交的
     0  沒交，或是交了但已經逾時
   截止時間在這裡算（見 videoCutoffMs_），不交給前端 —— 使用者的電腦
   時鐘可能是歪的，截止這種事不能讓它說了算。
   兩部影片只要有一部準時就算 1：使用者明確要求「第一部準時、第二部逾時
   也算一分」。 */
const STATS_MARK: Record<string, string> = {
  "出勤": "O", "請假": "L", "臨時請假": "T", "黃牌": "Y", "藍牌": "B", "X": "X",
  // 白牌 ＝ 這一場不計出勤分。跟 X 同一邊：分子分母都不進（分母在前端算）
  "白牌": "W",
};

async function getAttendanceStats() {
  const labelRows = await fetchAll((a, b) =>
    db.from("date_labels").select("label,event_type,created_at").order("label").range(a, b));
  const labels = labelRows.map((r: any) => String(r.label ?? "")).filter((l: string) => l);
  const typeOf: Record<string, string> = {};
  const cutoffOf: Record<string, number | null> = {};
  const now = taipeiNow_();
  labelRows.forEach((r: any) => {
    const l = String(r.label ?? "");
    typeOf[l] = String(r.event_type ?? "");
    const day = labelDayUtcMs_(l, r.created_at, now);
    cutoffOf[l] = day === null ? null : videoCutoffMs_(day);
  });

  const past = new Set(await pastLabels_());

  /* 影片：每人每場最多兩部，各自有自己的上傳時間。
     只要有一部在截止前交到，那一場就算有交。
     名稱看不懂（算不出截止時間）的場次一律不給分 —— 寧可少給，
     也不要因為日期推錯就平白送出分數。 */
  const vidRows = await fetchAll((a, b) =>
    db.from("video_uploads").select("date_label,name,url1,url2,uploaded_at1,uploaded_at2")
      .order("id").range(a, b));
  const vidOk: Record<string, Record<string, boolean>> = {};
  vidRows.forEach((r: any) => {
    const l = String(r.date_label ?? "");
    const cut = cutoffOf[l];
    if (!l || cut === null || cut === undefined) return;
    const inTime = (url: any, at: any) =>
      !!String(url ?? "").trim() && !!at && new Date(at).getTime() < cut;
    if (inTime(r.url1, r.uploaded_at1) || inTime(r.url2, r.uploaded_at2)) {
      (vidOk[l] = vidOk[l] || {})[String(r.name ?? "")] = true;
    }
  });

  /* 指揮分：排表的指揮欄位有被選到就 1 分。
     一天最多一分 —— 同一天就算兩場都當指揮、或同一場同時掛團一進攻和
     防守團指揮二，也只算一次。記的是「那天有沒有扛指揮」，不是扛幾個格子。
     所以這裡用 date_label 當 key，同一天重複出現直接覆蓋成同一個 true。 */
  const cmdRows = await fetchAll((a, b) =>
    db.from("roster_commanders").select("date_label,name").order("id").range(a, b));
  const cmdOk: Record<string, Record<string, boolean>> = {};
  cmdRows.forEach((r: any) => {
    const l = String(r.date_label ?? ""), nm = String(r.name ?? "").trim();
    if (!l || !nm) return;   // 沒填指揮的那些列（目前資料庫裡大部分都是空的）
    (cmdOk[l] = cmdOk[l] || {})[nm] = true;
  });

  const members = await fetchAll((a, b) =>
    db.from("roster_members").select("name,job,job2,squad")
      .eq("category", "member").order("sort_order").range(a, b));

  const recs = await fetchAll((a, b) =>
    db.from("attendance_records").select("date_label,name,status").order("id").range(a, b));
  const byLabel: Record<string, Record<string, string>> = {};
  recs.forEach((r: any) => {
    const l = String(r.date_label ?? "");
    if (!l) return;
    (byLabel[l] = byLabel[l] || {})[String(r.name ?? "")] = String(r.status ?? "");
  });

  const rows = members.map((m: any) => {
    const name = String(m.name ?? "");
    let marks = "", vids = "", cmds = "";
    for (const l of labels) {
      const st = byLabel[l] ? byLabel[l][name] : undefined;
      marks += st === undefined ? "-" : (STATS_MARK[st] || "?");
      vids += (vidOk[l] && vidOk[l][name]) ? "1" : "0";
      cmds += (cmdOk[l] && cmdOk[l][name]) ? "1" : "0";
    }
    return {
      name, job: String(m.job ?? ""), job2: String(m.job2 ?? ""),
      squad: String(m.squad ?? ""), marks, vids, cmds,
    };
  });

  /* 指揮不見得是主名單的人（指揮名單本來就獨立）。
     那些人在上面的 rows 裡沒有自己的一列，指揮分就沒地方顯示，
     所以另外整理一份，讓畫面補在表格最下面。
     只有姓名跟指揮，沒有 marks／vids —— 他們不在主名單，
     出勤那幾欄本來就沒有資料，硬湊一個「沒紀錄＝出勤」反而是假的。 */
  const inMain: Record<string, boolean> = {};
  members.forEach((m: any) => { inMain[String(m.name ?? "")] = true; });
  const outNames: string[] = [];
  Object.keys(cmdOk).forEach((l) => {
    Object.keys(cmdOk[l]).forEach((nm) => {
      if (!inMain[nm] && outNames.indexOf(nm) === -1) outNames.push(nm);
    });
  });
  outNames.sort();
  const outsiders = outNames.map((name) => {
    let cmds = "";
    for (const l of labels) cmds += (cmdOk[l] && cmdOk[l][name]) ? "1" : "0";
    return { name, cmds };
  });

  return {
    labels: labels.map((l: string) => ({
      label: l,
      type: typeOf[l] || "",
      // past=false 是「比賽日還沒到」。前端預設不勾，也不讓它悄悄算進去。
      past: past.has(l),
      // 有幾個人被登記過（空白不算）。0 筆的通常是還沒開始登記
      recorded: Object.keys(byLabel[l] || {}).length,
      // 影片截止時刻，寫成台北時間「MM/DD HH:mm」給畫面上顯示用。
      // 名稱看不出日期的場次是空字串。
      videoCutoff: cutoffOf[l] == null ? "" :
        new Date((cutoffOf[l] as number) + 8 * 3600 * 1000).toISOString()
          .slice(5, 16).replace("T", " ").replace("-", "/"),
      // 那一場有幾個人準時交了影片
      videoOnTime: Object.keys(vidOk[l] || {}).length,
    })),
    members: rows,
    // 當過指揮、但不在主名單的人（畫面上補在表格最下面）
    outsiders,
  };
}

async function getAllDateLabels(): Promise<string[]> {
  const labelTime: Record<string, number | null> = {};
  const att = await fetchAll((a, b) =>
    db.from("attendance_records").select("date_label").order("id").range(a, b));
  att.forEach((r) => { const l = String(r.date_label); if (l && !(l in labelTime)) labelTime[l] = null; });
  const ros = await fetchAll((a, b) =>
    db.from("roster_slots").select("date_label,updated_at").order("id").range(a, b));
  ros.forEach((r) => {
    const l = String(r.date_label); if (!l) return;
    const t = new Date(r.updated_at).getTime();
    if (!labelTime[l] || (t > (labelTime[l] as number))) labelTime[l] = t;
  });
  const dl = await fetchAll((a, b) => db.from("date_labels").select("label").order("label").range(a, b));
  dl.forEach((r) => { const l = String(r.label); if (l && !(l in labelTime)) labelTime[l] = null; });
  // 影片的日期也要算進來：不然場次被改名後，留在舊名字底下的影片
  // 會因為選單裡沒有那個場次而永遠看不到。
  const vu = await fetchAll((a, b) => db.from("video_uploads").select("date_label").order("id").range(a, b));
  vu.forEach((r) => { const l = String(r.date_label); if (l && !(l in labelTime)) labelTime[l] = null; });
  const labels = Object.keys(labelTime);
  labels.sort((a, b) => {
    const ta = labelTime[a], tb = labelTime[b];
    if (ta && tb) return tb - ta;
    if (ta && !tb) return -1;
    if (!ta && tb) return 1;
    return a < b ? -1 : (a > b ? 1 : 0);
  });
  return labels;
}

// 曾用名 → 現在的名字。
//
// 戰績是從遊戲 CSV 反覆匯入的歷史紀錄，改名時不會去改寫它（改了下次重匯
// 又會被寫回舊名字），而是記一筆別名，讀取的時候在這裡換算。
// 這樣同一個人改名前後的戰績才會被算成同一個人。
async function getAliasMap(): Promise<Record<string, string>> {
  const { data } = await db.from("player_aliases").select("alias_name,canonical_name");
  const m: Record<string, string> = {};
  (data ?? []).forEach((r) => { m[r.alias_name] = r.canonical_name; });
  return m;
}
const canon = (m: Record<string, string>, name: string) => m[name] ?? name;

/* ── 通行證 ──────────────────────────────────────────────
   密碼只存在資料庫（app_secrets，RLS 開著沒有 policy，只有這支函式讀得到）。
   前端把使用者打的字送上來問「對不對」，對了就發一張有期限、有簽章的通行證，
   之後的管理操作都要帶著它。

   以前密碼是寫在 index.html 的字串常數，每個開過網頁的人都拿得到 ——
   檢視原始碼、存檔、curl 都看得到，封 F12 一點用都沒有。
   ──────────────────────────────────────────────────────── */

const te = new TextEncoder();

async function sha256Hex(str: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", te.encode(str));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(keyStr: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", te.encode(keyStr), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, te.encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function b64urlEncode(str: string): string {
  let bin = "";
  te.encode(str).forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(str: string): string {
  const b = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// 密碼可能被換掉（set_app_password），所以快取只留一分鐘
let secretCache: { at: number; map: Record<string, string> } | null = null;
async function secrets(): Promise<Record<string, string>> {
  if (secretCache && Date.now() - secretCache.at < 60_000) return secretCache.map;
  const { data } = await db.from("app_secrets").select("key,value");
  const map: Record<string, string> = {};
  (data ?? []).forEach((r) => { map[r.key] = r.value; });
  secretCache = { at: Date.now(), map };
  return map;
}

// 免密期沿用原本的：管理 30 分鐘，匯出與指揮 10 分鐘
const TOKEN_MINUTES: Record<string, number> = { admin: 30, export: 10, commander: 10 };

async function issueToken(lvl: string, name: string): Promise<string> {
  const sec = await secrets();
  const body = b64urlEncode(JSON.stringify({
    lvl, name: name || "", exp: Date.now() + (TOKEN_MINUTES[lvl] ?? 10) * 60_000,
  }));
  return body + "." + await hmacHex(sec.token_secret ?? "", body);
}

async function verifyToken(tok: string): Promise<{ lvl: string; name: string } | null> {
  if (!tok || typeof tok !== "string") return null;
  const dot = tok.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = tok.slice(0, dot), sig = tok.slice(dot + 1);
  const sec = await secrets();
  // 簽章不對就代表這張是自己捏的
  if (await hmacHex(sec.token_secret ?? "", body) !== sig) return null;
  try {
    const p = JSON.parse(b64urlDecode(body));
    if (!p || typeof p.exp !== "number" || p.exp < Date.now()) return null;
    return { lvl: String(p.lvl || ""), name: String(p.name || "") };
  } catch {
    return null;
  }
}

/* 哪些 API 需要通行證。admin 的通行證同時滿足 export。
   沒列在這裡的就是一般幫眾日常要用的（登記出勤、看戰績、上傳自己的影片…），
   維持開放，不然一般人會整個不能用。 */
/* 場次類型。跟 0025 migration 的 date_labels_event_type_check 一字不差，
   要加新類型就兩邊一起改。"" ＝ 還沒分類。 */
const EVENT_TYPES = ["", "幫戰", "龍虎決戰", "幫會約戰", "俱樂部約戰", "俱樂部賽事", "不計入"];

/* ── 功能權限 ──
   role_permissions 一個功能一列、四個身分四個布林欄。
   這裡要把「誰能用」翻成「收哪幾種通行證」，因為後端只認得密碼：
   登入只打名字、沒有個人密碼，所以伺服器收到請求時並不知道對方是誰，
   只知道他手上那張通行證是用哪個密碼換來的。

     幫眾或俱樂部有勾 → 不用通行證（那就等於對所有人開放）
     文書有勾         → 收匯出密碼換來的那張
     指揮有勾         → 收指揮密碼換來的那張
     管理             → 永遠收（管理密碼本來就通吃）

   由此也可知：幫眾跟俱樂部的差別只能擋在畫面上，後端分不出來。
   這是現在就已經這樣（戰績、影片上傳都是），不是這次才有的。 */
type PermRow = {
  perm_key: string; grp: string; label: string;
  admin: boolean; clerk: boolean; member: boolean; club: boolean; commander: boolean;
  sort_order: number;
};

const PERM_TTL_MS = 30 * 1000;
let permCache: { at: number; rows: PermRow[] } | null = null;

async function loadPerms(fresh = false): Promise<PermRow[] | null> {
  if (!fresh && permCache && Date.now() - permCache.at < PERM_TTL_MS) return permCache.rows;
  const { data, error } = await db.from("role_permissions")
    .select("perm_key,grp,label,admin,clerk,member,club,commander,sort_order").order("sort_order");
  // 讀不到就回 null，讓呼叫的人退回寫死的 NEED_LEVEL —— 寧可照舊，也不要整個開放
  if (error || !data) return null;
  const rows = data as PermRow[];
  permCache = { at: Date.now(), rows };
  return rows;
}

/* 哪個 API 歸哪一項權限管。一項權限可以管好幾個 API
   （例如「刪除申請／清除已拒絕」同時管 deleteAccessRequest 跟 purgeRejected）。 */
const PERM_FNS: Record<string, string[]> = {
  att_deadline: ["saveAttendanceDeadlineTime", "clearAttendanceDeadlineTime"],
  att_temp_unlock: ["setAttendanceTempUnlock"],
  att_rename_label: ["renameDateLabel"],
  att_delete_label: ["deleteAllRecordsForDate"],
  att_event_type: ["setDateLabelType"],
  att_export: ["exportAttendanceAll"],
  att_announce: ["saveAnnouncement"],
  mem_member: ["saveMemberList"],
  mem_guest: ["saveGuestList"],
  mem_trial: ["saveTrialList"],
  mem_club: ["saveClubList"],
  mem_commander: ["saveCommanderList"],
  roster_save: ["saveRoster", "renameRosterTeam", "deleteRosterTeam", "moveRosterTeam",
                "renameRosterGroup", "deleteRosterGroup"],
  roster_log: ["getRosterActivityLog"],
  acc_list: ["getAllAccessRequests"],
  acc_status: ["setAccessRequestStatus"],
  acc_category: ["setAccessRequestCategory"],
  acc_add: ["addAccessMember"],
  acc_delete: ["deleteAccessRequest", "purgeRejected"],
  acc_rename_req: ["listRenameRequests", "approveRenameRequest", "rejectRenameRequest"],
  vid_roster: ["getVideoRoster"],
  vid_log: ["getVideoActivityLog"],
  bat_upload: ["saveBattle"],
  bat_edit: ["updateBattle", "deleteBattle"],
  name_view: ["getUnmatchedNames", "getPlayerAliases"],
  name_rename: ["renamePlayer"],
  name_left: ["markPlayerLeft", "unmarkPlayerLeft", "getPlayerLeftPreview"],
  name_alias_del: ["deletePlayerAlias"],
  log_view: ["getActivityLog"],
  nav_stats: ["getAttendanceStats"],
  lot_view: ["getLotterySpent"],
  lot_draw: ["saveLotteryDraw"],
  lot_log: ["getLotteryLog"],
  lot_reset: ["resetLotterySpent"],
};

/* 畫面上有、但沒有對應 API 的那幾項（鎖表後還能改、俱樂部批次調整、影片上傳、
   看戰績、五個導覽入口）只擋在前端 —— 它們走的 API 本來就對所有人開放
   （saveVideoReport、listBattles…），收起來會害一般幫眾不能用自己該能用的功能。

   出勤的六種類別是例外：它們不是「整支 API 開或關」，而是同一支
   saveAttendanceRecord 裡「這一次要存的值」能不能存，所以不在這張表裡，
   由 allowedLevelsForStatus 另外擋，前後端都擋得住。 */
const FN_PERM: Record<string, string> = {};
Object.keys(PERM_FNS).forEach((k) => { PERM_FNS[k].forEach((fn) => { FN_PERM[fn] = k; }); });

/* 回傳「這個 API 收哪幾種通行證」。null ＝ 不用通行證。
   權限表讀不到時退回寫死的 NEED_LEVEL —— 寧可照舊，也不要整個開放。 */
function fallbackLevels(fn: string): string[] | null {
  const n = NEED_LEVEL[fn];
  if (!n) return null;
  return n === "export" ? ["admin", "export"] : ["admin"];
}

async function allowedLevelsFor(fn: string): Promise<string[] | null> {
  const key = FN_PERM[fn];
  if (!key) return fallbackLevels(fn);
  const rows = await loadPerms();
  if (!rows) return fallbackLevels(fn);
  const r = rows.find((x) => x.perm_key === key);
  if (!r) return ["admin"];                      // 表裡沒這一列 → 從嚴
  if (r.member || r.club) return null;
  const out = ["admin"];
  if (r.clerk) out.push("export");
  if (r.commander) out.push("commander");
  return out;
}

/* 這幾項的「管理」欄不准取消：勾掉就沒人進得去審核申請那一頁，
   只剩總管理救得回來。 */
/* 出勤的六種類別各自一項權限。出勤狀態的字串 → 權限表的 key。
   要增減狀態的話，這裡、前端的 ATT_STATUS_PERM、權限表三邊要一起改。 */
const ATT_STATUS_PERM: Record<string, string> = {
  "出勤": "att_st_present",
  "請假": "att_st_leave",
  "臨時請假": "att_st_temp",
  "X": "att_st_x",
  "藍牌": "att_st_blue",
  "黃牌": "att_st_yellow",
  "白牌": "att_st_white",
};

/* 存這一種出勤類別要收哪幾種通行證。null ＝ 不用（有開放給幫眾或俱樂部）。
   權限表讀不到時退回 0030 migration 的預設值：出勤、請假不用通行證，
   其他四種要管理或匯出密碼 —— 寧可照舊，也不要整個開放。 */
async function allowedLevelsForStatus(status: string): Promise<string[] | null> {
  const key = ATT_STATUS_PERM[status];
  if (!key) return ["admin"];                  // 認不出來的狀態 → 從嚴
  const rows = await loadPerms();
  const r = rows ? rows.find((x) => x.perm_key === key) : null;
  if (!r) return (status === "出勤" || status === "請假" || status === "白牌")
    ? null : ["admin", "export"];
  if (r.member || r.club) return null;
  const out = ["admin"];
  if (r.clerk) out.push("export");
  if (r.commander) out.push("commander");
  return out;
}

/* 不准取消的格子：key → 哪幾欄強制打開。勾掉會把人自己鎖在門外的那幾格。
     nav_access / acc_list 的「管理」→ 勾掉就沒人進得去審核申請那一頁，
       連要改回來的那張表都打不開。
     att_st_present 的「幫眾」→ 勾掉全幫就不能自己點出勤，
       只有知道密碼的人登記得了。
   前端的 permForced 要一致（前端是拿 getPermissions 回傳的這份去畫灰格子）。 */
const PERM_FORCED: Record<string, string[]> = {
  nav_access: ["admin"],
  acc_list: ["admin"],
  att_st_present: ["member"],
};

const NEED_LEVEL: Record<string, "admin" | "export"> = {
  // 名單覆寫是「先刪光再寫入」，一次呼叫就能把整份名單清掉，最危險
  saveMemberList: "admin", saveGuestList: "admin", saveTrialList: "admin", saveClubList: "admin",
  saveCommanderList: "admin",
  saveRoster: "admin", renameRosterTeam: "admin", deleteRosterTeam: "admin",
  moveRosterTeam: "admin",
  renameRosterGroup: "admin", deleteRosterGroup: "admin",
  deleteAllRecordsForDate: "admin", renameDateLabel: "admin",
  saveAttendanceDeadlineTime: "admin", clearAttendanceDeadlineTime: "admin",
  setAttendanceTempUnlock: "admin",
  addAccessMember: "admin", getAllAccessRequests: "admin", setAccessRequestStatus: "admin",
  setAccessRequestCategory: "admin", deleteAccessRequest: "admin", purgeRejected: "admin",
  getActivityLog: "admin", getRosterActivityLog: "admin",
  saveBattle: "admin", deleteBattle: "admin", updateBattle: "admin",
  renamePlayer: "admin", markPlayerLeft: "admin", unmarkPlayerLeft: "admin",
  getPlayerLeftPreview: "admin",
  listRenameRequests: "admin", approveRenameRequest: "admin", rejectRenameRequest: "admin",
  deletePlayerAlias: "admin", getUnmatchedNames: "admin", getPlayerAliases: "admin",
  // 文書也能做的
  exportAttendanceAll: "export", saveAnnouncement: "export",
  getVideoRoster: "export", getVideoActivityLog: "export",
  getAttendanceStats: "export",
  // 類型改錯會讓整類的出勤率偏掉，留給管理
  setDateLabelType: "admin",
  // 抽獎：按一次就產生一筆不能改的紀錄，退路給管理
  saveLotteryDraw: "admin", getLotteryLog: "admin",
  // 球數跟出勤率是同一份資料，退路就跟 getAttendanceStats 一樣（管理＋文書）
  getLotterySpent: "export",
  // 還原等於把一場抽獎作廢，只給管理
  resetLotterySpent: "admin",
  // 權限分配：除了總管理密碼，還要是擁有者才過得去（在 gate 裡另外檢查）
  savePermissions: "admin",
};

function parseMonthFromLabel(label: string): number | null {
  const m = String(label ?? "").match(/^(\d{2})(\d{2})/);
  if (!m) return null;
  const month = parseInt(m[1], 10), day = parseInt(m[2], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return month;
}

const handlers: Record<string, (...a: any[]) => Promise<any> | any> = {
  getMemberList: () => listByCategory("member"),
  saveMemberList: (rows: any[], opts?: any) => saveByCategory("member", rows, opts),
  getGuestList: () => listByCategory("guest"),
  saveGuestList: (rows: any[], opts?: any) => saveByCategory("guest", rows, opts),
  getTrialList: () => listByCategory("trial"),
  saveTrialList: (rows: any[], opts?: any) => saveByCategory("trial", rows, opts),
  getClubList: () => listByCategory("club"),
  saveClubList: (rows: any[], opts?: any) => saveByCategory("club", rows, opts),
  getCommanderList: () => listCommanderNames(),
  saveCommanderList: (rows: any[], opts?: any) => saveCommanderNames(rows, opts),
  getAttendanceCandidates: () => getAttendanceCandidates(),

  /* 權限表。讀是開放的 —— 它只說明「哪種身分看得到哪顆按鈕」，
     前端一登入就要拿它來決定畫面，藏起來的話每個人都得先解鎖才看得到自己的首頁。 */
  getPermissions: async () => {
    const rows = await loadPerms();
    return {
      rows: rows ?? [],
      ok: !!rows,
      locked: PERM_FORCED,
      owners: OWNER_NAMES,
    };
  },

  savePermissions: async (rowsIn: any[], opts?: any) => {
    const rows = await loadPerms(true);
    if (!rows) return { success: false, message: "讀不到權限表，請重試" };
    const byKey: Record<string, PermRow> = {};
    rows.forEach((r) => { byKey[r.perm_key] = r; });

    const now = new Date().toISOString();
    const changes: string[] = [];
    const updates: any[] = [];

    (rowsIn ?? []).forEach((inRow: any) => {
      const key = String(inRow?.perm_key ?? "");
      const cur = byKey[key];
      if (!cur) return;   // 不認得的 key 直接忽略，不要憑空長出一列
      const want = {
        admin: !!inRow.admin, clerk: !!inRow.clerk,
        member: !!inRow.member, club: !!inRow.club, commander: !!inRow.commander,
      };
      // 鎖住的那幾項，管理欄一律維持打勾
      (PERM_FORCED[key] ?? []).forEach((f) => { (want as any)[f] = true; });

      const diff: string[] = [];
      ([["admin", "管理"], ["clerk", "文書"], ["member", "幫眾"], ["club", "俱樂部"],
        ["commander", "指揮"]] as const)
        .forEach(([f, zh]) => {
          if ((cur as any)[f] !== (want as any)[f]) {
            diff.push(zh + ((want as any)[f] ? "：開" : "：關"));
          }
        });
      if (!diff.length) return;   // 沒變就不寫，不然每按一次儲存就多一筆沒用的記錄
      changes.push("「" + cur.label + "」" + diff.join("、"));
      updates.push({
        perm_key: key, grp: cur.grp, label: cur.label, sort_order: cur.sort_order,
        admin: want.admin, clerk: want.clerk, member: want.member, club: want.club,
        commander: want.commander, updated_at: now,
      });
    });

    if (!updates.length) return { success: true, changed: 0 };

    await chk(db.from("role_permissions").upsert(updates, { onConflict: "perm_key" }).select("perm_key"));
    permCache = null;   // 下一次呼叫就重讀，不用等 30 秒

    const who = opts?.actorRoleName || opts?.actorEmail || "有人";
    await appendActivityLog(opts?.actorEmail || "", opts?.actorRoleName || "",
      who + " 改了功能權限：" + changes.join("；"));

    return { success: true, changed: updates.length };
  },

  checkAccessStatus: async (nameIn: string) => {
    const name = normName(nameIn);
    if (!name) return { name, status: "none", message: "請輸入角色名稱" };
    // 擁有者不查資料庫、也不寫資料庫，直接放行
    if (isOwner(name)) return { name, status: "已核准", category: "管理", isOwner: true };
    const { data } = await db.from("access_requests").select("*").eq("name", name).maybeSingle();
    if (!data) return { name, status: "none" };
    return { name: data.name, status: data.status, category: data.category || "幫眾", isOwner: false };
  },
  submitAccessRequest: async (nameIn: string) => {
    const name = normName(nameIn);
    if (!name) return { success: false, message: "請輸入角色名稱" };
    // 擁有者的名字是保留字，不建立申請紀錄
    if (isOwner(name)) return { success: true, status: "已核准" };
    const now = new Date().toISOString();
    const { data } = await db.from("access_requests").select("status").eq("name", name).maybeSingle();
    if (!data) {
      await chk(db.from("access_requests").insert({ name, requested_at: now, status: "待審核", category: "幫眾" }).select("name"));
      return { success: true, status: "待審核" };
    }
    // 已經有人用這個名字登記過了。已核准就直接放行，
    // 其他狀態視為重新申請（被拒絕過的人可以再送一次）。
    if (data.status === "已核准") return { success: true, status: "已核准" };
    await chk(db.from("access_requests").update({ requested_at: now, status: "待審核" }).eq("name", name).select("name"));
    return { success: true, status: "待審核" };
  },
  addAccessMember: async (nameIn: string, categoryIn: string) => {
    const name = normName(nameIn);
    if (!name) return { success: false, message: "請輸入角色名稱" };
    // 擁有者本來就是最高權限，不需要、也不該被加進清冊
    if (isOwner(name)) return { success: false, message: "這個名字是擁有者，本來就有最高權限" };
    const category = ACCESS_CATEGORIES.includes(categoryIn) ? categoryIn : "幫眾";
    const now = new Date().toISOString();
    await chk(db.from("access_requests").upsert({ name, requested_at: now, status: "已核准", category }, { onConflict: "name" }).select("name"));
    return { success: true };
  },
  getAllAccessRequests: async () => {
    const { data } = await db.from("access_requests").select("*").order("requested_at", { ascending: true });
    // 擁有者不列在清冊上。理論上不會有這筆，過濾是為了舊資料。
    return (data ?? []).filter((r) => !isOwner(r.name)).map((r) => ({
      name: r.name, time: r.requested_at ? String(r.requested_at).slice(0, 16).replace("T", " ") : "",
      status: r.status, category: r.category || "幫眾",
    }));
  },
  setAccessRequestStatus: async (nameIn: string, status: string) => {
    const name = normName(nameIn);
    if (isOwner(name)) return { success: false, message: "擁有者不在審核清冊裡，不用也不能改" };
    const { data } = await db.from("access_requests").select("name").eq("name", name).maybeSingle();
    if (!data) return { success: false, message: "找不到這個申請紀錄" };
    await chk(db.from("access_requests").update({ status }).eq("name", name).select("name"));
    return { success: true };
  },
  setAccessRequestCategory: async (nameIn: string, categoryIn: string) => {
    const name = normName(nameIn);
    if (isOwner(name)) return { success: false, message: "不能修改擁有者的類別" };
    const category = ACCESS_CATEGORIES.includes(categoryIn) ? categoryIn : "幫眾";
    const { data } = await db.from("access_requests").select("name").eq("name", name).maybeSingle();
    if (!data) return { success: false, message: "找不到這個申請紀錄" };
    await chk(db.from("access_requests").update({ category }).eq("name", name).select("name"));
    return { success: true };
  },
  deleteAccessRequest: async (nameIn: string) => {
    const name = normName(nameIn);
    if (isOwner(name)) return { success: false, message: "不能刪除擁有者" };
    await chk(db.from("access_requests").delete().eq("name", name).select("name"));
    return { success: true };
  },
  purgeRejected: async () => {
    const { data } = await db.from("access_requests").delete().eq("status", "已拒絕").select("name");
    return { success: true, count: data?.length ?? 0 };
  },

  getAttendanceDeadline: async (date: string) => {
    const { data } = await db.from("attendance_deadlines").select("deadline_time").eq("date_label", date).maybeSingle();
    return data?.deadline_time ?? "";
  },
  saveAttendanceDeadlineTime: async (date: string, time: string) => {
    await chk(db.from("attendance_deadlines").upsert({ date_label: date, deadline_time: time }, { onConflict: "date_label" }).select("date_label"));
    return { success: true };
  },
  clearAttendanceDeadlineTime: async (date: string) => {
    await chk(db.from("attendance_deadlines").update({ deadline_time: "" }).eq("date_label", date).select("date_label"));
    return { success: true };
  },
  setAttendanceTempUnlock: async (date: string, durationMinutes: number) => {
    const until = Date.now() + (durationMinutes || 30) * 60 * 1000;
    await chk(db.from("attendance_deadlines").upsert({ date_label: date, temp_unlock_until: until }, { onConflict: "date_label" }).select("date_label"));
    return { success: true, until };
  },
  getAttendanceTempUnlockUntil: async (date: string) => {
    const { data } = await db.from("attendance_deadlines").select("temp_unlock_until").eq("date_label", date).maybeSingle();
    return data?.temp_unlock_until ? Number(data.temp_unlock_until) : 0;
  },

  getAllDateLabels: () => getAllDateLabels(),
  getAttendanceStats: () => getAttendanceStats(),
  /* 場次類型只有管理改得動。改錯一場，那一類的出勤率就偏掉，
     所以也寫一筆操作記錄，查得出是誰改的。 */
  setDateLabelType: async (label: string, type: string, actorEmail?: string, actorRole?: string) => {
    const l = String(label ?? "").trim();
    const t = String(type ?? "").trim();
    if (!l) return { success: false, message: "沒有指定場次" };
    if (EVENT_TYPES.indexOf(t) < 0) return { success: false, message: "不認得的類型：" + t };
    const { data: before } = await db.from("date_labels").select("event_type").eq("label", l).maybeSingle();
    if (!before) return { success: false, message: "找不到這個場次：" + l };
    const old = String(before.event_type ?? "");
    if (old === t) return { success: true, changed: false };
    await chk(db.from("date_labels").update({ event_type: t }).eq("label", l).select("label"));
    const who = actorRole || actorEmail || "有人";
    await appendActivityLog(actorEmail ?? "", actorRole ?? "",
      who + " 把「" + l + "」的比賽類型從「" + (old || "未分類") + "」改成「" + (t || "未分類") + "」");
    return { success: true, changed: true };
  },
  addDateLabel: async (label: string) => {
    const l = String(label ?? "").trim();
    if (!l) return { success: false };
    await chk(db.from("date_labels").upsert({ label: l }, { onConflict: "label" }).select("label"));
    return { success: true };
  },
  getAttendanceByDate: (date: string) => getAttendanceByDate(date),
  getRosterAttendeesForDate: async (date: string) => {
    const records = await getAttendanceByDate(date);
    const statusByName: Record<string, string> = {};
    records.forEach((r) => { statusByName[r.name] = r.status; });
    const cands = await getAttendanceCandidates();
    /* 排得進格子的狀態。請假、X、黃牌、藍牌都收不進來 —— 那幾種是
       「那天他不在」或「事後才知道的事」。白牌不一樣：人照樣來打，
       只是這一場的成績不計，所以要放過去。前端的 ROSTER_POOL_STATUSES
       是同一份，兩邊要一起改。 */
    const PLACEABLE = ["出勤", "白牌"];
    return cands.filter((c) => PLACEABLE.indexOf(statusByName[c.name] || "出勤") >= 0)
      .map((c) => ({ name: c.name, job: c.job, job2: c.job2 ?? "", category: c.category, squad: c.squad ?? "" }));
  },
  // 讀舊值與寫新值走同一個資料庫函式（0007 migration），中間不會被插隊。
  // 以前是分兩步，兩個請求靠得近時會雙雙讀到「還沒有紀錄」，
  // 操作記錄就兩筆都寫成「設為 X」，看不出前一個狀態 —— 要查
  // 「誰把我的請假改掉」的時候查不準。
  saveAttendanceRecord: async (record: any) => {
    const actorLabel = record.actorRoleName || record.actorEmail || "有人";
    const { data: oldStatus, error } = await db.rpc("save_attendance_record", {
      p_date: record.date,
      p_name: record.name,
      p_job: record.job ?? "",
      p_status: record.status,
    });
    if (error) throw new Error(error.message);
    if (record.isManual) {
      if (oldStatus === null || oldStatus === undefined) {
        await appendActivityLog(record.actorEmail, record.actorRoleName,
          `${actorLabel} 把「${record.name}」（${record.date}）的出勤狀態設為「${record.status}」`);
      } else if (oldStatus !== record.status) {
        await appendActivityLog(record.actorEmail, record.actorRoleName,
          `${actorLabel} 把「${record.name}」（${record.date}）的出勤狀態從「${oldStatus || "出勤"}」改成「${record.status}」`);
      }
    }
    return { success: true };
  },
  deleteAllRecordsForDate: async (date: string, actorEmail?: string, actorRoleName?: string) => {
    const a = await db.from("attendance_records").delete().eq("date_label", date).select("id");
    const r = await db.from("roster_slots").delete().eq("date_label", date).select("id");
    const c = await db.from("roster_commanders").delete().eq("date_label", date).select("id");
    const v = await db.from("video_uploads").delete().eq("date_label", date).select("id");
    await db.from("date_labels").delete().eq("label", date);
    await db.from("attendance_deadlines").delete().eq("date_label", date);
    const na = a.data?.length ?? 0, nr = r.data?.length ?? 0, nc = c.data?.length ?? 0, nv = v.data?.length ?? 0;
    const actorLabel = actorRoleName || actorEmail || "有人";
    await appendActivityLog(actorEmail || "", actorRoleName || "",
      `${actorLabel} 刪除了「${date}」的表單（出勤 ${na} 筆、排表 ${nr} 筆、指揮 ${nc} 筆、影片 ${nv} 筆）`);
    return { success: true, attendance: na, roster: nr, commanders: nc, videos: nv };
  },
  renameDateLabel: async (oldDate: string, newDate: string, actorName?: string) => {
    if (!oldDate || !newDate) return { success: false, message: "日期不能是空白" };
    if (oldDate === newDate) return { success: true, attendance: 0, roster: 0, commanders: 0 };
    const labels = await getAllDateLabels();
    if (labels.indexOf(newDate) !== -1) return { success: false, message: `「${newDate}」已經是現有的日期/場次標籤，不能重複` };
    const a = await db.from("attendance_records").update({ date_label: newDate }).eq("date_label", oldDate).select("id");
    const r = await db.from("roster_slots").update({ date_label: newDate }).eq("date_label", oldDate).select("id");
    const c = await db.from("roster_commanders").update({ date_label: newDate }).eq("date_label", oldDate).select("id");
    // 影片也要跟著搬，否則會留在舊場次名底下變成孤兒
    const v = await db.from("video_uploads").update({ date_label: newDate }).eq("date_label", oldDate).select("id");
    // 截止時間也要搬。沒搬的話新標籤查不到手動截止時間，會退回「活動前一天 23:59」
    // 的自動規則 —— 比原本設的寬鬆，已經截止的場次又變成可以改。
    await db.from("attendance_deadlines").delete().eq("date_label", newDate);
    await db.from("attendance_deadlines").update({ date_label: newDate }).eq("date_label", oldDate);
    await db.from("date_labels").upsert({ label: newDate }, { onConflict: "label" });
    await db.from("date_labels").delete().eq("label", oldDate);
    const actorLabel = actorName || "有人";
    await appendActivityLog(actorName || "", actorName || "",
      `${actorLabel} 把場次「${oldDate}」改名為「${newDate}」（出勤 ${a.data?.length ?? 0} 筆、排表 ${r.data?.length ?? 0} 筆、指揮 ${c.data?.length ?? 0} 筆、影片 ${v.data?.length ?? 0} 筆一起搬過去）`);
    return {
      success: true,
      attendance: a.data?.length ?? 0, roster: r.data?.length ?? 0,
      commanders: c.data?.length ?? 0, videos: v.data?.length ?? 0,
    };
  },

  // 玩家改名。實際動作在資料庫函式 rename_player 裡（0008／0012／0013 migration）：
  // 名單／出勤／排表／指揮／影片／登入身分直接改掉，戰績留著不動改記別名。
  //
  // merge = true 代表使用者看過衝突清單、確認那些是重複登記之後才按的合併。
  // 資料庫函式自己會再檢查一次：只要有一筆兩邊內容不一樣就還是不做；
  // 兩個名字同時出現在同一場戰鬥裡的話更是直接拒絕，那必然是兩個人。
  renamePlayer: async (oldName: string, newName: string, actorName?: string, merge?: boolean,
                       clearAutoX?: boolean) => {
    const oldN = normName(oldName), newN = normName(newName);
    if (!oldN || !newN) return { success: false, message: "名字不能是空白" };
    if (isOwner(oldN)) {
      return { success: false, message: "擁有者的名字寫死在程式裡，要改得改 OWNER_NAMES 再重新部署" };
    }

    /* 新名字如果是「改名卻用加名單的方式處理」產生的，他那一整排 X 是系統
       猜的、不是真的缺席（0032 的 auto_x）。不先清掉的話，這些假 X 會跟舊
       名字的真紀錄撞在一起，改名會被當成衝突整個擋下來。
       只有呼叫端明講 clearAutoX 才清 —— 畫面上一定先問過人。 */
    let autoXCleared = 0;
    if (clearAutoX) {
      const { data: gone } = await db.from("attendance_records")
        .delete().eq("name", newN).eq("auto_x", true).select("id");
      autoXCleared = (gone ?? []).length;
      if (autoXCleared > 0) {
        await appendActivityLog(actorName ?? "", actorName ?? "",
          `${actorName || "有人"} 清掉「${newN}」被當成新人時自動補的 ${autoXCleared} 筆 X` +
          `（準備把「${oldN}」的歷史接過來）`);
      }
    }

    const { data, error } = await db.rpc("rename_player", {
      p_old: oldN, p_new: newN, p_actor: actorName ?? "", p_merge: !!merge,
    });
    if (error) throw new Error(error.message);
    const res = data as any;
    if (res) res.autoXCleared = autoXCleared;
    /* 沒成功的話，順便告訴畫面「新名字有幾筆是系統自己補的」。
       有的話畫面就能問一句「要清掉再改嗎」，不用叫人自己去一格一格改。 */
    if (res && !res.success) {
      const { count } = await db.from("attendance_records")
        .select("id", { count: "exact", head: true }).eq("name", newN).eq("auto_x", true);
      res.autoX = count ?? 0;
    }
    if (res && res.success) {
      const who = actorName || "有人";
      const mergedNote = res.merged
        ? `；另外刪掉 ${res.merged} 筆重複登記（出勤 ${res.mergedAttendance}、影片 ${res.mergedVideos}、登入 ${res.mergedAccess}）`
        : "";
      await appendActivityLog(actorName || "", actorName || "",
        `${who} 把「${oldN}」改名為「${newN}」（名單 ${res.roster} 筆、出勤 ${res.attendance} 筆、` +
        `排表 ${res.slots} 筆、指揮 ${res.commanders} 筆、影片 ${res.videos} 筆、登入身分 ${res.access} 筆；` +
        `戰績 ${res.battles} 筆改用別名對照，沒有改寫${mergedNote}）`);
    }
    return res;
  },

  /* ── 改名申請 ────────────────────────────────────
     幫眾自己送、管理按同意。真正的改名還是走 rename_player，
     這裡只負責「誰想改成什麼」與「誰同意了」。

     跟管理自己用的改名差一道硬擋：新名字只要在現有資料裡出現過就不給。
     送出時擋一次、同意時再擋一次 —— 中間可能隔好幾天，那段時間剛好
     有別人用了那個名字的話，同意的當下要擋下來。

     注意：一般成員這邊沒有伺服器端身分（登入只是用名字查核准狀態），
     所以「只能改自己」是前端鎖的，後端這裡只驗得到「舊名字確實是一個
     已核准的登入身分」。這跟出勤登記的信任模型一致。 */

  // forName＝「這個名字是要給誰用的」。帶了的話，指向他自己的別名（＝他的舊名字）
  // 不算被佔用 —— 改回原名是允許的。
  nameInUse: async (name: string, forName?: string) => {
    const { data, error } = await db.rpc("name_in_use", {
      p_name: normName(name), p_for: normName(forName),
    });
    if (error) throw new Error(error.message);
    return data;
  },

  submitRenameRequest: async (oldNameIn: string, newNameIn: string, reasonIn?: string) => {
    const oldName = normName(oldNameIn), newName = normName(newNameIn);
    if (!oldName || !newName) return { success: false, message: "名字不能是空白" };
    if (oldName === newName) return { success: false, message: "新舊名字一樣" };
    if (isOwner(oldName)) {
      return { success: false, message: "擁有者的名字寫死在程式裡，不能用申請的方式改" };
    }

    const { data: me } = await db.from("access_requests")
      .select("name,status").eq("name", oldName).maybeSingle();
    if (!me || me.status !== "已核准") {
      return { success: false, message: "找不到你的登入身分，請先登入再送出申請" };
    }

    // 帶上申請人：指回他自己的別名（他以前的名字）不算被佔用，
    // 不然 A→B 之後要改回 A 會被自己的舊名字擋掉。
    const { data: used, error: uErr } = await db.rpc("name_in_use", { p_name: newName, p_for: oldName });
    if (uErr) throw new Error(uErr.message);
    if (used && used.inUse) {
      return { success: false, code: "NAME_TAKEN", where: used.where,
        message: `「${newName}」已經有人用了（${(used.where || []).join("、")}），請換一個` };
    }

    const { error } = await db.from("rename_requests").insert({
      requester: oldName, old_name: oldName, new_name: newName,
      reason: String(reasonIn ?? "").trim().slice(0, 200),
    });
    if (error) {
      // 一個人同時只能有一筆待審核（rename_requests_one_pending 部分唯一索引）
      if (String(error.code) === "23505") {
        return { success: false, code: "ALREADY_PENDING",
          message: "你已經有一筆改名申請在等管理審核了" };
      }
      throw new Error(error.message);
    }
    await appendActivityLog(oldName, oldName,
      `${oldName} 送出改名申請：「${oldName}」→「${newName}」`);
    return { success: true };
  },

  // 自己看自己的最近一筆（含已處理的，這樣才知道被退回還是過了）
  getMyRenameRequest: async (nameIn: string) => {
    const name = normName(nameIn);
    if (!name) return null;
    const { data } = await db.from("rename_requests").select("*")
      .eq("requester", name).order("id", { ascending: false }).limit(1);
    const r = data && data[0];
    if (!r) return null;
    return {
      id: r.id, oldName: r.old_name, newName: r.new_name, reason: r.reason,
      status: r.status, reviewNote: r.review_note || "", reviewedBy: r.reviewed_by || "",
      time: r.created_at ? String(r.created_at).slice(0, 16).replace("T", " ") : "",
    };
  },

  // 自己把還沒被處理的那筆撤掉
  cancelRenameRequest: async (id: number, nameIn: string) => {
    const name = normName(nameIn);
    const { data } = await db.from("rename_requests").delete()
      .eq("id", id).eq("requester", name).eq("status", "待審核").select("id");
    if (!data || !data.length) return { success: false, message: "這筆申請已經被處理過了，撤不掉" };
    return { success: true };
  },

  listRenameRequests: async () => {
    const { data } = await db.from("rename_requests").select("*")
      .order("status", { ascending: true }).order("id", { ascending: false });
    const rows = data ?? [];
    // 待審核的排最前面，其餘照時間新到舊
    rows.sort((a, b) => {
      const pa = a.status === "待審核" ? 0 : 1, pb = b.status === "待審核" ? 0 : 1;
      return pa - pb || b.id - a.id;
    });
    // 待審核的順便查一下新名字現在還能不能用，管理一眼看得到
    const out = [];
    for (const r of rows) {
      let taken = null;
      if (r.status === "待審核") {
        const { data: u } = await db.rpc("name_in_use", { p_name: r.new_name, p_for: r.old_name });
        if (u && u.inUse) taken = u.where;
      }
      out.push({
        id: r.id, requester: r.requester, oldName: r.old_name, newName: r.new_name,
        reason: r.reason, status: r.status,
        reviewedBy: r.reviewed_by || "", reviewNote: r.review_note || "",
        time: r.created_at ? String(r.created_at).slice(0, 16).replace("T", " ") : "",
        reviewedAt: r.reviewed_at ? String(r.reviewed_at).slice(0, 16).replace("T", " ") : "",
        takenNow: taken,   // null＝還可以用；陣列＝已經被佔走了
      });
    }
    return out;
  },

  approveRenameRequest: async (id: number, actorName?: string) => {
    const { data: r } = await db.from("rename_requests").select("*").eq("id", id).maybeSingle();
    if (!r) return { success: false, message: "找不到這筆申請" };
    if (r.status !== "待審核") return { success: false, message: "這筆申請已經處理過了" };

    // 送出到現在可能隔了好幾天，新名字說不定已經被別人用掉，所以再擋一次
    const { data: used, error: uErr } = await db.rpc("name_in_use", { p_name: r.new_name, p_for: r.old_name });
    if (uErr) throw new Error(uErr.message);
    if (used && used.inUse) {
      return { success: false, code: "NAME_TAKEN", where: used.where,
        message: `「${r.new_name}」現在已經有人用了（${(used.where || []).join("、")}），不能改過去` };
    }

    // 幫眾自助這條路不給合併：有衝突就是退回，讓管理自己判斷
    const { data: res, error } = await db.rpc("rename_player", {
      p_old: r.old_name, p_new: r.new_name, p_actor: actorName ?? "", p_merge: false,
    });
    if (error) throw new Error(error.message);
    if (!res || !res.success) return res || { success: false, message: "改名失敗" };

    await db.from("rename_requests").update({
      status: "已同意", reviewed_by: actorName ?? "", reviewed_at: new Date().toISOString(),
    }).eq("id", id);

    await appendActivityLog(actorName || "", actorName || "",
      `${actorName || "有人"} 同意了改名申請：「${r.old_name}」→「${r.new_name}」` +
      `（名單 ${res.roster} 筆、出勤 ${res.attendance} 筆、排表 ${res.slots} 筆、` +
      `指揮 ${res.commanders} 筆、影片 ${res.videos} 筆、登入身分 ${res.access} 筆；` +
      `戰績 ${res.battles} 筆改用別名對照）`);
    return { success: true, detail: res };
  },

  rejectRenameRequest: async (id: number, actorName?: string, noteIn?: string) => {
    const { data: r } = await db.from("rename_requests").select("*").eq("id", id).maybeSingle();
    if (!r) return { success: false, message: "找不到這筆申請" };
    if (r.status !== "待審核") return { success: false, message: "這筆申請已經處理過了" };
    await db.from("rename_requests").update({
      status: "已退回", reviewed_by: actorName ?? "", reviewed_at: new Date().toISOString(),
      review_note: String(noteIn ?? "").trim().slice(0, 200),
    }).eq("id", id);
    await appendActivityLog(actorName || "", actorName || "",
      `${actorName || "有人"} 退回了改名申請：「${r.old_name}」→「${r.new_name}」` +
      (noteIn ? `（理由：${String(noteIn).trim()}）` : ""));
    return { success: true };
  },

  /* 「已退出」：這個人離開了，不是改名。

     什麼都不刪，只在 left_players 記一筆「他退了、已經處理過」。
     出勤、影片、排表、指揮、戰績全部留著 —— 都是已經發生過的事，
     刪掉會讓那幾場的人數與統計對不起來。排表工具遇到已經不在名單上的
     名字會標成「（已退）」繼續顯示，不會變成空白。

     以前這裡是把出勤與影片刪掉，因為「還剩幾筆」就是判斷「處理完了沒」
     的依據。現在那個依據換成這張表，所以不必再刪資料（見 0031 migration）。

     回傳各項留了幾筆，讓前端把數字寫在確認訊息裡。 */
  markPlayerLeft: async (nameIn: string, actorName?: string) => {
    const name = normName(nameIn);
    if (!name) return { success: false, message: "缺少名字" };
    if (isOwner(name)) return { success: false, message: "不能把擁有者標成已退出" };

    // 還在名單上的人不該走這條路：先從名單移除，才算真的退出
    const { data: still } = await db.from("roster_members").select("name").eq("name", name).maybeSingle();
    if (still) {
      return { success: false, message: "「" + name + "」還在名單上。請先在「管理名單」把他移除，再標成已退出。" };
    }

    const kept = async (table: string, extra?: (q: any) => any) => {
      let q = db.from(table).select("id", { count: "exact", head: true }).eq("name", name);
      if (extra) q = extra(q);
      const { count } = await q;
      return count ?? 0;
    };
    const na = await kept("attendance_records");
    const nv = await kept("video_uploads");
    const nr = await kept("roster_slots");
    const nc = await kept("roster_commanders");
    const battles = await kept("battle_players", (q) => q.eq("side", "my"));

    await chk(db.from("left_players").upsert(
      { name, left_at: new Date().toISOString(), left_by: actorName ?? "" },
      { onConflict: "name" }).select("name"));

    await appendActivityLog(actorName || "", actorName || "",
      `${actorName || "有人"} 把「${name}」標成已退出（沒有刪任何資料：出勤 ${na} 筆、` +
      `影片 ${nv} 筆、排表 ${nr} 筆、指揮 ${nc} 筆、戰績 ${battles} 筆全部保留）`);

    return {
      success: true,
      attendance: na, videos: nv,
      slotsKept: nr, commandersKept: nc, battlesKept: battles,
    };
  },

  // 按錯了：把「已退出」收回來，那個人就回到「要處理」清單上
  unmarkPlayerLeft: async (nameIn: string, actorName?: string) => {
    const name = normName(nameIn);
    if (!name) return { success: false, message: "缺少名字" };
    const { data } = await db.from("left_players").delete().eq("name", name).select("name");
    if (!data || !data.length) return { success: false, message: "「" + name + "」本來就沒有標成已退出" };
    await appendActivityLog(actorName || "", actorName || "",
      `${actorName || "有人"} 取消了「${name}」的已退出標記`);
    return { success: true };
  },

  // 「已退出」之前先問清楚要刪掉哪些東西，數字給人看過再動手
  getPlayerLeftPreview: async (nameIn: string) => {
    const name = normName(nameIn);
    if (!name) return { name: "", attendance: 0, slots: 0, commanders: 0, videos: 0, battlesKept: 0 };
    const one = async (table: string, extra?: (q: any) => any) => {
      let q = db.from(table).select("id", { count: "exact", head: true }).eq("name", name);
      if (extra) q = extra(q);
      const { count } = await q;
      return count ?? 0;
    };
    return {
      name,
      inRoster: !!(await db.from("roster_members").select("name").eq("name", name).maybeSingle()).data,
      alreadyLeft: !!(await db.from("left_players").select("name").eq("name", name).maybeSingle()).data,
      attendance: await one("attendance_records"),
      slots: await one("roster_slots"),
      commanders: await one("roster_commanders"),
      videos: await one("video_uploads"),
      battlesKept: await one("battle_players", (q) => q.eq("side", "my")),
    };
  },

  // 目前登記的所有曾用名
  getPlayerAliases: async () => {
    const { data } = await db.from("player_aliases")
      .select("alias_name,canonical_name,created_at,created_by")
      .order("created_at", { ascending: false });
    return (data ?? []).map((r) => ({
      alias: r.alias_name, canonical: r.canonical_name,
      time: r.created_at ? String(r.created_at).slice(0, 16).replace("T", " ") : "",
      by: r.created_by || "",
    }));
  },

  // 拆掉一筆別名對照（登記錯了的時候用）
  deletePlayerAlias: async (alias: string, actorName?: string) => {
    const a = normName(alias);
    if (!a) return { success: false, message: "缺少名字" };
    const { data } = await db.from("player_aliases").delete().eq("alias_name", a).select("alias_name");
    if (data && data.length) {
      await appendActivityLog(actorName || "", actorName || "",
        `${actorName || "有人"} 移除了曾用名對照「${a}」`);
    }
    return { success: true, removed: data?.length ?? 0 };
  },

  // 對不上的名字：有出勤／排表／影片／戰績紀錄，但名單上已經找不到這個人。
  //
  // 名字在這套系統裡就是識別碼，而且八張表之間沒有任何外鍵，
  // 所以一改名（或從名單移除）就會留下一堆對不上的孤兒紀錄：
  // 出勤看不到過去的請假、戰績被當成另一個人、排表格子會變空白。
  // 這支只負責「讓問題被看見」，不會動任何資料。
  //
  // 戰績限定 side='my'：battle_players 裡有一半是敵對公會的人，
  // 他們本來就不在我們名單上，全撈出來只會淹掉真正要看的東西。
  getUnmatchedNames: async () => {
    const { data: roster } = await db.from("roster_members").select("name");
    const known = new Set((roster ?? []).map((r) => r.name));

    // 已經標成退出的人：資料還在，但不用再處理了
    const { data: leftRows } = await db.from("left_players").select("name,left_at,left_by");
    const leftAt: Record<string, string> = {};
    const leftBy: Record<string, string> = {};
    (leftRows ?? []).forEach((r) => {
      leftAt[r.name] = r.left_at ? String(r.left_at).slice(0, 16).replace("T", " ") : "";
      leftBy[r.name] = r.left_by || "";
    });

    // 已經登記過曾用名的就不算「對不上」了 —— 它讀取時會被換算成現在的名字
    const alias = await getAliasMap();
    Object.keys(alias).forEach((a) => known.add(a));

    // 名字常常只差一個裝飾字元（「煙恆、」對「煙恆丶」就是實際發生過的例子，
    // 名單與出勤用頓號、戰績用丶，10 場戰績完全接不上）。
    // 去掉這些字元之後如果對得上名單，就標出來當提示 —— 只提示，不自動合併。
    const strip = (v: string) => String(v ?? "").replace(/[丶、丷乄・･．\s]/g, "");
    const byStripped: Record<string, string> = {};
    (roster ?? []).forEach((r) => {
      const k = strip(r.name);
      if (k) byStripped[k] = r.name;
    });

    type Row = {
      name: string; jobs: Set<string>;
      attendance: number; slots: number; commanders: number; videos: number; battles: number;
      dates: Set<string>;
    };
    const acc: Record<string, Row> = {};
    const touch = (name: string): Row | null => {
      const n = String(name ?? "").trim();
      if (!n || known.has(n)) return null;
      return acc[n] ?? (acc[n] = {
        name: n, jobs: new Set(), attendance: 0, slots: 0, commanders: 0, videos: 0, battles: 0,
        dates: new Set(),
      });
    };

    const att = await fetchAll((a, b) =>
      db.from("attendance_records").select("name,job,date_label").order("id").range(a, b));
    att.forEach((r) => {
      const t = touch(r.name); if (!t) return;
      t.attendance += 1; if (r.job) t.jobs.add(r.job); if (r.date_label) t.dates.add(String(r.date_label));
    });

    const slots = await fetchAll((a, b) =>
      db.from("roster_slots").select("name,job,date_label").order("id").range(a, b));
    slots.forEach((r) => {
      const t = touch(r.name); if (!t) return;
      t.slots += 1; if (r.job) t.jobs.add(r.job); if (r.date_label) t.dates.add(String(r.date_label));
    });

    const cmd = await fetchAll((a, b) =>
      db.from("roster_commanders").select("name,date_label").order("id").range(a, b));
    cmd.forEach((r) => {
      const t = touch(r.name); if (!t) return;
      t.commanders += 1; if (r.date_label) t.dates.add(String(r.date_label));
    });

    const vid = await fetchAll((a, b) =>
      db.from("video_uploads").select("name,job,date_label").order("id").range(a, b));
    vid.forEach((r) => {
      const t = touch(r.name); if (!t) return;
      t.videos += 1; if (r.job) t.jobs.add(r.job); if (r.date_label) t.dates.add(String(r.date_label));
    });

    const bp = await fetchAll((a, b) =>
      db.from("battle_players").select("name,job,battle_id").eq("side", "my").order("id").range(a, b));
    bp.forEach((r) => {
      const t = touch(r.name); if (!t) return;
      t.battles += 1; if (r.job) t.jobs.add(r.job);
    });

    const rows = Object.values(acc).map((r) => {
      const nonBattle = r.attendance + r.slots + r.commanders + r.videos;
      /* 「處理完了沒」看的是 left_players 有沒有這個人，不是「還剩幾筆」。
         以前是看出勤＋影片歸零沒有，所以標成已退出就得真的把資料刪掉；
         現在什麼都不刪，退出與否直接記在表裡（見 0031 migration）。 */
      const hasLeft = Object.prototype.hasOwnProperty.call(leftAt, r.name);
      const needClear = hasLeft ? 0 : r.attendance + r.videos;
      const suspect = byStripped[strip(r.name)] ?? "";
      return {
        name: r.name,
        left: hasLeft,
        leftAt: leftAt[r.name] ?? "",
        leftBy: leftBy[r.name] ?? "",
        job: Array.from(r.jobs).join("／"),
        attendance: r.attendance, slots: r.slots, commanders: r.commanders,
        videos: r.videos, battles: r.battles,
        total: nonBattle + r.battles,
        nonBattle,
        needClear,
        suspect,                       // 疑似就是名單上的這個人（只差裝飾字元）
        likelyMember: !hasLeft && (!!suspect || needClear > 0),
        dates: Array.from(r.dates).sort(),
      };
    }).sort((a, b) => {
      if (!!a.suspect !== !!b.suspect) return a.suspect ? -1 : 1;
      if (a.likelyMember !== b.likelyMember) return a.likelyMember ? -1 : 1;
      return b.total - a.total || (a.name < b.name ? -1 : 1);
    });

    /* 名單上、出勤有系統自動補的 X 的人。這些多半就是「改名卻用加名單
       的方式處理」的那一個 —— 把他列出來，人才知道要去跟哪個舊名字配對。 */
    const rosterNames = new Set((roster ?? []).map((r) => String(r.name)));
    const autoRows = await fetchAll((a, b) =>
      db.from("attendance_records").select("name").eq("auto_x", true).order("id").range(a, b));
    const autoCount: Record<string, number> = {};
    autoRows.forEach((r: any) => {
      const n = String(r.name ?? "");
      if (rosterNames.has(n)) autoCount[n] = (autoCount[n] ?? 0) + 1;
    });
    const autoXMembers = Object.keys(autoCount)
      .map((n) => ({ name: n, count: autoCount[n] }))
      .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));

    return {
      rosterCount: known.size,
      rows,
      needAction: rows.filter((r) => r.likelyMember).length,
      autoXMembers,
    };
  },

  getActivityLog: async () => {
    const data = await fetchAll((a, b) =>
      db.from("activity_log").select("*").order("id", { ascending: false }).range(a, b));
    return data.map((r) => ({
      time: r.created_at ? String(r.created_at).slice(0, 19).replace("T", " ") : "",
      actorEmail: r.actor_email, actorRoleName: r.actor_role, description: r.description,
    }));
  },

  /* ── 抽獎 ──────────────────────────────────────────
     球數不存在資料庫裡：它是前端從出勤的 marks／vids／cmds 當場算的
     （跟出勤率同一套 statsCount_）。所以這裡收的是「抽完的結果」，
     不是「要抽什麼」—— 後端不重算、也不驗證，因為它手上根本沒有
     算分所需要的篩選條件。

     那這筆紀錄憑什麼可信？憑它不能改也不能刪：沒有 update、沒有
     delete，只有 insert 跟 select。誰按的、抽到誰、什麼時候、在多大的
     池子裡，寫下去就是那樣。要作弊得去改前端，而前端是公開的靜態檔。 */
  saveLotteryDraw: async (rec: any, actorName?: string, actorRole?: string) => {
    const num = (v: any) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    };

    /* 一次可以抽好幾顆，所以收的是一個陣列：抽中的順序就是陣列的順序，
       同一個人球夠多的話可以出現好幾次。
       rec.winner 是舊版單顆的寫法 —— 舊的頁面還開在別人瀏覽器裡的時候
       照樣收得下，不然那一筆就這樣掉了。 */
    const list: any[] = Array.isArray(rec?.winners) && rec.winners.length
      ? rec.winners
      : (rec?.winner ? [{ name: rec.winner, balls: rec?.winnerBalls }] : []);

    const winners = list
      .map((w: any) => ({
        name: normName(w?.name),
        balls: num(w?.balls),
        /* 抽第二顆的時候袋子裡已經少一顆，中獎率跟第一顆不一樣。
           每一列存自己當下的總數，紀錄頁算出來的百分比才是真的。
           舊版頁面沒送這個欄位，退回整輪的總數。 */
        total: w?.total == null ? null : num(w.total),
      }))
      .filter((w: any) => !!w.name);
    if (!winners.length) return { success: false, message: "缺少中獎者" };
    if (winners.length > 200) return { success: false, message: "一次最多 200 顆" };

    /* 沒有期別就不收。空的期別會讓每個月的扣球混成同一本帳，
       11 月中獎的人 12 月的球會平白少掉 —— 寧可整筆退回去讓人看見。 */
    const period = normPeriod(rec?.period);
    if (!period) return { success: false, message: "缺少抽獎期別" };

    const common = {
      actor_name: String(actorName ?? "").slice(0, 100),
      actor_role: String(actorRole ?? "").slice(0, 50),
      period,
      entrants: num(rec?.entrants),
      total_balls: num(rec?.totalBalls),
      // total＝總分　score＝只看出勤分　perfect＝全勤（全到的人各一顆球）
      score_kind: (rec?.scoreKind === "score" || rec?.scoreKind === "perfect")
        ? rec.scoreKind
        : "total",
      pool_desc: String(rec?.poolDesc ?? "").slice(0, 500),
    };
    const rows = winners.map((w) => ({
      ...common, winner: w.name, winner_balls: w.balls,
      total_balls: w.total == null ? common.total_balls : w.total,
    }));

    /* 先寫紀錄再扣球。順序是刻意的：紀錄寫不進去就整個算失敗，
       球也不該被扣掉 —— 「球少了但查不到是哪一次抽的」是最糟的狀態。
       反過來（扣了球但沒紀錄）前端會跳錯，人看得到。 */
    const saved = await chk(db.from("lottery_draws").insert(rows).select("id, drawn_at"));
    await chk(db.rpc("lottery_spend", {
      p_period: period, names: winners.map((w) => w.name),
    }));

    const arr = Array.isArray(saved) ? saved : [saved];
    return {
      success: true,
      count: winners.length,
      period,
      id: arr[0]?.id ?? null,
      drawnAt: arr[0]?.drawn_at ?? null,
      spent: await currentSpent(period),
    };
  },

  getLotterySpent: async (period: any) => {
    const p = normPeriod(period);
    if (!p) return {};
    return await currentSpent(p);
  },

  /* 把某一期扣掉的球還回去。只還那一期 —— 別的月份不該被波及。
     抽獎紀錄不動：那張表只能 insert 跟 select。 */
  resetLotterySpent: async (period: any) => {
    const p = normPeriod(period);
    if (!p) return { success: false, message: "缺少抽獎期別" };
    await chk(db.from("lottery_spent").delete().eq("period", p));
    return { success: true, period: p, spent: {} };
  },

  getLotteryLog: async () => {
    const data = await fetchAll((a, b) =>
      db.from("lottery_draws").select("*").order("id", { ascending: false }).range(a, b));
    return data.map((r) => ({
      id: r.id,
      time: r.drawn_at ? String(r.drawn_at).slice(0, 19).replace("T", " ") : "",
      actorName: r.actor_name, actorRole: r.actor_role,
      winner: r.winner, winnerBalls: r.winner_balls,
      entrants: r.entrants, totalBalls: r.total_balls,
      scoreKind: r.score_kind, poolDesc: r.pool_desc,
      period: r.period || "",
    }));
  },

  getRosterActivityLog: async () => {
    const data = await fetchAll((a, b) =>
      db.from("roster_activity_log").select("*").order("id", { ascending: false }).range(a, b));
    return data.map((r) => ({
      time: r.created_at ? String(r.created_at).slice(0, 19).replace("T", " ") : "",
      actorEmail: r.actor_email, actorRoleName: r.actor_role, description: r.description,
    }));
  },

  saveRoster: async (payload: any) => {
    const date = payload.date;
    const session = String(payload.session || "1");
    const rows = payload.rows || [];
    const commanders = payload.commanders || [];
    const groups = payload.groups || [];
    const now = new Date().toISOString();

    /* 存檔前先把「這幾格原本是誰」讀起來，不然事後查不出改了什麼。
       排表以前完全不留痕跡：沒有操作記錄，也沒有記是誰存的 ——
       10/31 整張幫戰排表被「複製其他天配置」整份蓋成俱樂部名單，
       事後只能靠每一格的 updated_at 猜，連按的人都查不出來。
       一次存檔只寫一筆記錄（不是一格一筆），記錄不會被洗掉。 */
    const slotKey = (g: unknown, t: unknown, sl: unknown) => `${g}|${t}|${sl}`;
    const before: Record<string, { name: string; job: string; note: string }> = {};
    if (rows.length > 0) {
      const { data: oldRows } = await db.from("roster_slots")
        .select("grp,team,slot,name,job,note")
        .eq("date_label", date).eq("session", session);
      (oldRows || []).forEach((r: any) => {
        before[slotKey(r.grp, r.team, r.slot)] =
          { name: r.name || "", job: r.job || "", note: r.note || "" };
      });
    }

    if (rows.length > 0) {
      await chk(db.from("roster_slots").upsert(
        rows.map((r: any) => ({
          date_label: date, session, grp: r.group, team: r.team, slot: r.slot,
          // 隊伍順序。同一隊的 6 格共用一個值，前端送什麼就存什麼。
          team_ord: Math.round(Number(r.teamOrd) || 0),
          name: r.name, job: r.job, note: r.note,
          // 排這一格當下他是不是用二職上的。之後他改二職或離開名單，
          // 歷史排表還是看得出來，所以這個旗標要存不能只用算的。
          is_second: !!r.isSecond,
          updated_at: now,
        })),
        { onConflict: "date_label,session,grp,team,slot" },
      ).select("id"));
    }
    /* 「整份複製」會連隊伍結構一起換掉，所以這一場原本有、來源沒有的隊伍
       要跟著消失。不清的話會留下幽靈隊伍 —— 把一個兩隊的配置複製到原本
       四隊的那一場，多出來那兩隊會原封不動留在資料庫裡，重新載入又冒出來。

       只有前端明確帶 replaceTeams 的那兩條路會進來（複製其他天配置、
       複製第一場），而且範圍限定在這一天這一場、限定在這次沒送到的隊伍。
       平常的自動存檔不帶這個旗標，saveRoster 對它來說還是只寫不刪 ——
       那是 10/31 整張排表被蓋掉之後留下來的保護。 */
    if (payload.replaceTeams && rows.length > 0) {
      const keep: Record<string, boolean> = {};
      rows.forEach((r: any) => { keep[`${r.group}|${r.team}`] = true; });
      const { data: existing } = await db.from("roster_slots").select("id,grp,team")
        .eq("date_label", date).eq("session", session);
      const drop = (existing ?? []).filter((r: any) => !keep[`${r.grp}|${r.team}`]);
      if (drop.length > 0) {
        await chk(db.from("roster_slots").delete()
          .in("id", drop.map((r: any) => r.id)).select("id"));
      }
    }

    /* 團的清單。前端每次存檔都會把目前畫面上的整組團送上來（最多 8 列），
       所以加團、改順序都靠這裡落地；改名與刪團另外兩支，理由跟隊伍一樣。 */
    if (groups.length > 0) {
      const gRows = groups.map((g: any, i: number) => ({
        date_label: date, session, name: String(g.name ?? "").trim(),
        grp_ord: Math.round(Number(g.ord) || (i + 1)),
        commanders: clampCommanders_(g.commanders),
        updated_at: now,
      })).filter((g: any) => g.name);
      if (gRows.length > 0) {
        await chk(db.from("roster_groups").upsert(gRows,
          { onConflict: "date_label,session,name" }).select("id"));
      }
      /* 整份複製時，這一場原本有、來源沒有的團也要消失 —— 跟上面的隊伍同理。 */
      if (payload.replaceTeams) {
        const keepG: Record<string, boolean> = {};
        gRows.forEach((g: any) => { keepG[g.name] = true; });
        const { data: oldG } = await db.from("roster_groups").select("id,name")
          .eq("date_label", date).eq("session", session);
        const dropG = (oldG ?? []).filter((g: any) => !keepG[String(g.name)]);
        if (dropG.length > 0) {
          await chk(db.from("roster_groups").delete()
            .in("id", dropG.map((g: any) => g.id)).select("id"));
        }
      }
    }

    if (commanders.length > 0) {
      await chk(db.from("roster_commanders").upsert(
        commanders.map((c: any) => ({ date_label: date, session, grp: c.group, name: c.name })),
        { onConflict: "date_label,session,grp" },
      ).select("id"));
    }

    await logRosterSave_(payload, date, session, rows, commanders, before, slotKey);
    return { success: true, count: rows.length };
  },
  getRosterByDate: (date: string, session: string) => getRosterByDate(date, session || "1"),
  getCommandersByDate: (date: string, session: string) => getCommandersByDate(date, session || "1"),
  /* 新的一場一律空白。

     以前這裡會在「這一天還沒排過」的時候，自動把最近改過的那一天整份帶進來。
     隊伍寫死的時候那樣沒問題 —— 結構反正一樣，帶的只是人。現在隊伍是每一場
     自己加的，帶人就等於連別人那天的隊伍結構一起帶，跟「新開一場是空白的」
     互相矛盾，而且使用者不會知道手上這組隊伍是哪一天來的。

     要搬整組隊伍改用「複製其他天配置」或「複製第一場」—— 那兩顆是按下去才
     發生、而且會寫進操作記錄的。

     函式名稱保留不動：前端的 FNS 清單跟這裡是一一對應的。 */
  getRosterWithFallback: async (date: string, sessionIn: string) => {
    const session = sessionIn || "1";
    const groups = await getGroupsByDate(date, session);
    const rows = await getRosterByDate(date, session, groups);
    return {
      rows, groups, commanders: await getCommandersByDate(date, session),
      copiedFrom: null,
      updatedAt: rows.length ? await getRosterUpdatedAt(date, session) : "",
    };
  },
  getRosterGroups: (date: string, session: string) => getGroupsByDate(date, session || "1"),

  /* 改隊名。

     不能靠 saveRoster 做 —— 它是 upsert，鍵是 (日期,場次,團,隊,格號)，
     換個隊名就是另外六列，舊的六列會原封不動留在那裡變成幽靈隊伍。 */
  renameRosterTeam: async (payload: any) => {
    const date = String(payload?.date ?? "").trim();
    const session = String(payload?.session || "1");
    const group = String(payload?.group ?? "").trim();
    const from = String(payload?.from ?? "").trim();
    const to = String(payload?.to ?? "").trim();
    if (!date || !group || !from || !to) return { success: false, message: "缺少必要欄位" };
    if (from === to) return { success: true, moved: 0 };
    if (to.length > 20) return { success: false, message: "隊名最多 20 個字" };

    // 同一團裡不能有兩隊同名 —— (日期,場次,團,隊,格號) 是唯一鍵，撞了會寫不進去
    const { data: clash } = await db.from("roster_slots").select("id")
      .eq("date_label", date).eq("session", session).eq("grp", group).eq("team", to).limit(1);
    if (clash && clash.length) return { success: false, message: `${group}裡已經有一隊叫「${to}」了` };

    const { data, error } = await db.from("roster_slots")
      .update({ team: to })
      .eq("date_label", date).eq("session", session).eq("grp", group).eq("team", from)
      .select("id");
    if (error) return { success: false, message: error.message };

    const who = payload.actorRoleName || payload.actorEmail || "有人";
    const where = `「${date}」（${session === "2" ? "第二場" : "第一場"}）`;
    await appendRosterLog(payload.actorEmail, payload.actorRoleName,
      `${who} 把${where}${group}的「${from}」改名為「${to}」`);
    return { success: true, moved: (data ?? []).length };
  },

  /* 刪一整隊。

     saveRoster 從頭到尾只會 upsert、絕不刪東西，那是 10/31 整張排表被
     「複製其他天配置」蓋掉之後留下來的保護，不想為了刪隊把它打開。
     所以刪隊走這一支：範圍寫死在 where 裡，一次只刪得掉一團裡的一隊。
     刪掉幾格、裡面有誰都會寫進操作記錄。 */
  deleteRosterTeam: async (payload: any) => {
    const date = String(payload?.date ?? "").trim();
    const session = String(payload?.session || "1");
    const group = String(payload?.group ?? "").trim();
    const team = String(payload?.team ?? "").trim();
    if (!date || !group || !team) return { success: false, message: "缺少必要欄位" };

    const { data: rows } = await db.from("roster_slots").select("name")
      .eq("date_label", date).eq("session", session).eq("grp", group).eq("team", team);
    const people = (rows ?? []).map((r: any) => String(r.name || "").trim()).filter(Boolean);

    const { data, error } = await db.from("roster_slots").delete()
      .eq("date_label", date).eq("session", session).eq("grp", group).eq("team", team)
      .select("id");
    if (error) return { success: false, message: error.message };

    const who = payload.actorRoleName || payload.actorEmail || "有人";
    const where = `「${date}」（${session === "2" ? "第二場" : "第一場"}）`;
    const whom = people.length
      ? `，原本排著 ${people.length} 人：${people.slice(0, 6).join("、")}${people.length > 6 ? " …等" : ""}`
      : "（空的）";
    await appendRosterLog(payload.actorEmail, payload.actorRoleName,
      `${who} 刪掉了${where}${group}的「${team}」${whom}`);
    return { success: true, removed: (data ?? []).length, people };
  },

  /* 整隊搬到別團。

     不能靠 saveRoster：它的鍵是 (日期,場次,團,隊,格號)，換個團就是另外六列，
     舊團那六列會原封不動留下來變成幽靈隊伍 —— 跟改隊名、改團名同一個理由。

     撞名自動讓路：團一進攻的「一隊」搬到已經有「一隊」的團二進攻，會變成
     那一團下一個還沒被用掉的編號。擋下來要求先改名比較可預測，但兩團都有
     「一隊」是最常見的情況，每次都先改一次名太煩。改掉的名字會回傳，
     前端要顯示出來，不然人會以為自己看錯。

     同一團內換位置不走這裡：那只動 team_ord，saveRoster 本來就寫得動。 */
  moveRosterTeam: async (payload: any) => {
    const date = String(payload?.date ?? "").trim();
    const session = String(payload?.session || "1");
    const from = String(payload?.from ?? "").trim();
    const to = String(payload?.to ?? "").trim();
    const team = String(payload?.team ?? "").trim();
    if (!date || !from || !to || !team) return { success: false, message: "缺少必要欄位" };
    if (from === to) return { success: true, moved: 0, team };

    const groups = await getGroupsByDate(date, session);
    if (!groups.some((g: any) => g.name === to)) {
      return { success: false, message: `這一場沒有「${to}」這一團` };
    }

    const { data: there } = await db.from("roster_slots").select("team,team_ord")
      .eq("date_label", date).eq("session", session).eq("grp", to);
    const used: Record<string, boolean> = {};
    let maxOrd = 0;
    (there ?? []).forEach((r: any) => {
      used[String(r.team)] = true;
      maxOrd = Math.max(maxOrd, Number(r.team_ord) || 0);
    });

    let name = team;
    if (used[name]) {
      name = nextFreeTeamName(used);
      if (!name) return { success: false, message: `${to}的隊伍已經滿了` };
    }

    const { data, error } = await db.from("roster_slots")
      .update({ grp: to, team: name, team_ord: maxOrd + 1 })
      .eq("date_label", date).eq("session", session).eq("grp", from).eq("team", team)
      .select("id,name");
    if (error) return { success: false, message: error.message };
    if (!data || data.length === 0) return { success: false, message: `${from}裡找不到「${team}」` };

    const people = data.map((r: any) => String(r.name || "").trim()).filter(Boolean);
    const who = payload.actorRoleName || payload.actorEmail || "有人";
    const where = `「${date}」（${session === "2" ? "第二場" : "第一場"}）`;
    const asName = name === team ? "" : `，改名為「${name}」`;
    const whom = people.length ? `，連 ${people.length} 人一起` : "（空的）";
    await appendRosterLog(payload.actorEmail, payload.actorRoleName,
      `${who} 把${where}${from}的「${team}」整隊搬到${to}${asName}${whom}`);
    return { success: true, moved: data.length, team: name, renamed: name !== team, people };
  },

  /* 改團名。

     要動三張表：roster_groups（團自己那一列）、roster_slots.grp（所有格子）、
     roster_commanders.grp（指揮）。指揮最多有四筆要搬：第一個的 grp 就是團名，
     其餘是「團名＋指揮二／指揮三／指揮四」，漏掉的話改個團名那幾欄就不見了。
     這裡不看 roster_groups.commanders 是幾，四個後綴一律搬 —— 萬一有人先把
     指揮欄收掉、列卻還在，照搬還是對的，反正搬不到的那幾筆是 0 列。 */
  renameRosterGroup: async (payload: any) => {
    const date = String(payload?.date ?? "").trim();
    const session = String(payload?.session || "1");
    const from = String(payload?.from ?? "").trim();
    const to = String(payload?.to ?? "").trim();
    if (!date || !from || !to) return { success: false, message: "缺少必要欄位" };
    if (from === to) return { success: true, moved: 0 };
    if (to.length > 20) return { success: false, message: "團名最多 20 個字" };
    const badSuffix = COMMANDER_SUFFIXES.filter((s) => s && to.endsWith(s))[0];
    if (badSuffix) return { success: false, message: `團名不能以「${badSuffix}」結尾` };

    await ensureRosterGroups(date, session);

    const { data: clash } = await db.from("roster_groups").select("id")
      .eq("date_label", date).eq("session", session).eq("name", to).limit(1);
    if (clash && clash.length) return { success: false, message: `這一場已經有一團叫「${to}」了` };

    const { error: e1 } = await db.from("roster_groups").update({ name: to, updated_at: new Date().toISOString() })
      .eq("date_label", date).eq("session", session).eq("name", from);
    if (e1) return { success: false, message: e1.message };

    const { data: moved } = await db.from("roster_slots").update({ grp: to })
      .eq("date_label", date).eq("session", session).eq("grp", from).select("id");
    for (const suffix of COMMANDER_SUFFIXES) {
      await db.from("roster_commanders").update({ grp: `${to}${suffix}` })
        .eq("date_label", date).eq("session", session).eq("grp", `${from}${suffix}`);
    }

    const who = payload.actorRoleName || payload.actorEmail || "有人";
    const where = `「${date}」（${session === "2" ? "第二場" : "第一場"}）`;
    await appendRosterLog(payload.actorEmail, payload.actorRoleName,
      `${who} 把${where}的「${from}」整團改名為「${to}」`);
    return { success: true, moved: (moved ?? []).length };
  },

  /* 刪一整團：它底下所有的隊、所有的格子、四個指揮欄一起走。
     跟刪隊一樣不碰 saveRoster 的「只寫不刪」。 */
  deleteRosterGroup: async (payload: any) => {
    const date = String(payload?.date ?? "").trim();
    const session = String(payload?.session || "1");
    const group = String(payload?.group ?? "").trim();
    if (!date || !group) return { success: false, message: "缺少必要欄位" };

    await ensureRosterGroups(date, session);

    const { data: left } = await db.from("roster_groups").select("id,name")
      .eq("date_label", date).eq("session", session);
    if ((left ?? []).length <= 1) return { success: false, message: "至少要留一團" };

    const { data: slots } = await db.from("roster_slots").select("name,team")
      .eq("date_label", date).eq("session", session).eq("grp", group);
    const people = (slots ?? []).map((r: any) => String(r.name || "").trim()).filter(Boolean);
    const teams = Array.from(new Set((slots ?? []).map((r: any) => String(r.team || "")).filter(Boolean)));

    const { error } = await db.from("roster_groups").delete()
      .eq("date_label", date).eq("session", session).eq("name", group);
    if (error) return { success: false, message: error.message };
    await db.from("roster_slots").delete()
      .eq("date_label", date).eq("session", session).eq("grp", group);
    await db.from("roster_commanders").delete()
      .eq("date_label", date).eq("session", session)
      .in("grp", COMMANDER_SUFFIXES.map((s) => `${group}${s}`));

    const who = payload.actorRoleName || payload.actorEmail || "有人";
    const where = `「${date}」（${session === "2" ? "第二場" : "第一場"}）`;
    const whom = people.length
      ? `，底下 ${teams.length} 隊、排著 ${people.length} 人：${people.slice(0, 6).join("、")}${people.length > 6 ? " …等" : ""}`
      : (teams.length ? `，底下 ${teams.length} 隊都是空的` : "（空的）");
    await appendRosterLog(payload.actorEmail, payload.actorRoleName,
      `${who} 刪掉了${where}的「${group}」整團${whom}`);
    return { success: true, teams: teams.length, people };
  },

  /* 收掉一團最後面那個指揮欄（畫面上的「✕」）。

     為什麼要獨立一支、不能等存檔：saveRoster 對指揮是 upsert，只寫不刪。
     指揮欄少一欄只會讓前端下次不再送那個 grp，資料庫那一列會原封不動留著 ——
     名字還在，那個人那天照樣拿得到指揮分，而且畫面上完全看不出來。
     所以按下去就真的刪掉那一列，跟刪隊、刪團同一個做法。

     只收最後一欄，所以新的欄數就是 index - 1。前端只在最後一欄放 ✕，
     這裡再擋一次：index 要在 2..ROSTER_MAX_COMMANDERS 之間（第一欄的 grp
     就是團名本身，刪掉等於把這團的主指揮弄不見，不開放）。 */
  deleteRosterCommander: async (payload: any) => {
    const date = String(payload?.date ?? "").trim();
    const session = String(payload?.session || "1");
    const group = String(payload?.group ?? "").trim();
    const index = Math.round(Number(payload?.index) || 0);
    if (!date || !group) return { success: false, message: "缺少必要欄位" };
    if (index < 2 || index > ROSTER_MAX_COMMANDERS) {
      return { success: false, message: "第一個指揮欄不能收掉" };
    }

    await ensureRosterGroups(date, session);

    const grp = `${group}${COMMANDER_SUFFIXES[index - 1]}`;
    const { data: had } = await db.from("roster_commanders").select("name")
      .eq("date_label", date).eq("session", session).eq("grp", grp).limit(1);
    const who2 = String((had ?? [])[0]?.name ?? "").trim();

    const { error } = await db.from("roster_commanders").delete()
      .eq("date_label", date).eq("session", session).eq("grp", grp);
    if (error) return { success: false, message: error.message };

    await db.from("roster_groups")
      .update({ commanders: index - 1, updated_at: new Date().toISOString() })
      .eq("date_label", date).eq("session", session).eq("name", group);

    const who = payload.actorRoleName || payload.actorEmail || "有人";
    const where = `「${date}」（${session === "2" ? "第二場" : "第一場"}）`;
    await appendRosterLog(payload.actorEmail, payload.actorRoleName,
      `${who} 收掉了${where}「${group}」的第 ${index} 個指揮欄` +
      (who2 ? `，原本掛著 ${who2}` : "（本來就是空的）"));
    return { success: true, had: who2 };
  },

  getAttendanceMonthOptions: async () => {
    const data = await fetchAll((a, b) =>
      db.from("attendance_records").select("date_label").order("id").range(a, b));
    const countByMonth: Record<number, number> = {};
    data.forEach((r) => {
      const m = parseMonthFromLabel(String(r.date_label));
      if (m === null) return;
      countByMonth[m] = (countByMonth[m] || 0) + 1;
    });
    return Object.keys(countByMonth).map((m) => ({ month: Number(m), count: countByMonth[Number(m)] }))
      .sort((a, b) => a.month - b.month);
  },
  exportAttendanceAll: async (month?: number) => {
    const members = await getAttendanceCandidates();
    const data = await fetchAll((a, b) =>
      db.from("attendance_records").select("date_label,name,status").order("id").range(a, b));
    const labelSet: Record<string, boolean> = {};
    const statusMap: Record<string, string> = {};
    data.forEach((r) => {
      const label = String(r.date_label);
      if (!label) return;
      if (month && parseMonthFromLabel(label) !== month) return;
      labelSet[label] = true;
      statusMap[label + "|" + r.name] = r.status;
    });
    const labels = Object.keys(labelSet).sort();
    // 六種狀態各給一欄合計。順序跟畫面上的統計框一致
    // （黃牌是 0023 加的，藍牌是 0026）。
    const STATUSES = ["出勤", "請假", "臨時請假", "X", "黃牌", "藍牌", "白牌"];
    const header = ["姓名", "職業", "身分組", ...labels, ...STATUSES.map((st) => st + "數")];
    const lines: string[][] = [header];

    const rowFor = (m: any): string[] => {
      const row: string[] = [m.name, m.job ?? "", m.squad ?? ""];
      const counts: Record<string, number> = {};
      STATUSES.forEach((st) => { counts[st] = 0; });
      labels.forEach((label) => {
        const status = statusMap[label + "|" + m.name] || "出勤";
        row.push(status);
        if (status in counts) counts[status]++;
      });
      STATUSES.forEach((st) => row.push(String(counts[st])));
      return row;
    };

    /* 只匯出主名單，依身分組分成三段，每段前面插一列標題。
       外援、試訓不列（使用者指定）—— 他們是另一回事，混在同一張表裡
       算出勤率會把分母弄歪。

       段內照職業排、同職業再照姓名，跟名單管理與出勤系統畫面上的順序同一套
       （前端的 JOB_OPTIONS / compareByJob_）。這兩邊的順序要是對不起來，
       拿匯出的表去跟畫面核對就會一直找不到人。 */
    const JOB_ORDER = ["龍吟", "碎夢", "素問", "九靈", "神相", "玄機", "潮光", "鐵衣", "血河", "滄瀾"];
    const jobIdx = (j: unknown) => {
      const i = JOB_ORDER.indexOf(String(j ?? ""));
      return i < 0 ? JOB_ORDER.length : i;
    };
    const SQUADS = ["幫眾", "俱樂部", "幫眾&俱樂部"];

    SQUADS.forEach((squad) => {
      const group = members
        .filter((m) => m.category === "member" && (m.squad || "幫眾") === squad)
        .sort((x, y) =>
          jobIdx(x.job) - jobIdx(y.job) ||
          String(x.name).localeCompare(String(y.name), "zh-Hant"));
      // 0 人的段落照樣留標題，才看得出是「真的沒有人」而不是漏掉了
      lines.push(["■ " + squad + "（" + group.length + " 人）"]);
      group.forEach((m) => lines.push(rowFor(m)));
    });
    const csv = "﻿" + lines.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const filename = `${GUILD_NAME}出勤總表${month ? "_" + month + "月" : ""}.csv`;
    return { success: true, csv, filename };
  },
  exportRoster: (_payload: any) => ({ success: false, message: "排表匯出改為前端產生" }),

  getAnnouncement: async () => {
    const { data } = await db.from("app_settings").select("value").eq("key", "challenge_announcement").maybeSingle();
    return { text: data?.value ?? "" };
  },
  saveAnnouncement: async (text: string) => {
    await chk(db.from("app_settings").upsert(
      { key: "challenge_announcement", value: String(text ?? ""), updated_at: new Date().toISOString() },
      { onConflict: "key" },
    ).select("key"));
    return { success: true };
  },
  getMonthTabs: async () => {
    const { data } = await db.from("app_settings").select("value").eq("key", "month_tabs").maybeSingle();
    if (!data || !data.value) return [];
    try {
      const arr = JSON.parse(data.value);
      return Array.isArray(arr) ? arr.filter((n: any) => typeof n === "number") : [];
    } catch {
      return [];
    }
  },
  saveMonthTabs: async (tabs: number[]) => {
    const clean = Array.isArray(tabs) ? tabs.filter((n) => typeof n === "number") : [];
    await chk(db.from("app_settings").upsert(
      { key: "month_tabs", value: JSON.stringify(clean), updated_at: new Date().toISOString() },
      { onConflict: "key" },
    ).select("key"));
    return { success: true };
  },

  saveVideoReport: async (record: any) => {
    const date = record.date, name = record.name, job = record.job;
    const u1 = String(record.url1 ?? "").trim();
    const u2 = String(record.url2 ?? "").trim();
    const { data: ex } = await db.from("video_uploads").select("url1,url2,uploaded_at1,uploaded_at2")
      .eq("date_label", date).eq("name", name).maybeSingle();
    const now = new Date().toISOString();
    const vis = record.visibility === "public" ? "public" : "private";
    const prev1 = ex?.url1 ?? "", prev2 = ex?.url2 ?? "";

    // 空白的欄位是「這一場不動」，不是「把這一場清掉」。
    // 上傳表單每次打開都是空的（重新整理、登出再登入都一樣），照字面寫進去的話，
    // 只補傳第二場就會把已經交的第一場洗掉，而且不會有任何提示。
    // 要清掉某一場請按那一場的「刪除此影片」，那條路徑才是真的刪。
    const n1 = u1 || prev1;
    const n2 = u2 || prev2;

    let t1 = ex?.uploaded_at1 ?? null, t2 = ex?.uploaded_at2 ?? null;
    if (n1) { if (prev1 !== n1 || !t1) t1 = now; } else { t1 = null; }
    if (n2) { if (prev2 !== n2 || !t2) t2 = now; } else { t2 = null; }
    await chk(db.from("video_uploads").upsert(
      { date_label: date, name, job, url1: n1, url2: n2, uploaded_at1: t1, uploaded_at2: t2, visibility: vis, updated_at: now },
      { onConflict: "date_label,name" },
    ).select("id"));
    const actorLabel = record.actorRoleName || record.actorEmail || "有人";
    const parts: string[] = [];
    if (prev1 !== n1) parts.push(n1 ? "第一場" : "清除第一場");
    if (prev2 !== n2) parts.push(n2 ? "第二場" : "清除第二場");
    if (parts.length) {
      await appendVideoLog(record.actorEmail, record.actorRoleName,
        `${actorLabel} 上傳了「${name}」（${date}）的${parts.join("、")}影片`);
    }
    return { success: true, time1: t1 ? String(t1).slice(0, 16).replace("T", " ") : "", time2: t2 ? String(t2).slice(0, 16).replace("T", " ") : "" };
  },
  getMyVideoStatus: async (date: string, name: string) => {
    const { data } = await db.from("video_uploads").select("url1,url2,visibility").eq("date_label", date).eq("name", name).maybeSingle();
    const pub = !!(data && data.visibility === "public");
    return {
      name,
      s1: !!(data && data.url1), s2: !!(data && data.url2),
      isPublic: pub,
      url1: pub && data ? (data.url1 || "") : "",
      url2: pub && data ? (data.url2 || "") : "",
    };
  },
  deleteVideoUrl: async (date: string, name: string, which: number, actorEmail?: string, actorRoleName?: string) => {
    const { data: ex } = await db.from("video_uploads").select("url1,url2").eq("date_label", date).eq("name", name).maybeSingle();
    if (!ex) return { success: false, message: "找不到紀錄" };
    const patch: Record<string, any> = { updated_at: new Date().toISOString() };
    if (Number(which) === 2) { patch.url2 = ""; patch.uploaded_at2 = null; } else { patch.url1 = ""; patch.uploaded_at1 = null; }
    await chk(db.from("video_uploads").update(patch).eq("date_label", date).eq("name", name).select("id"));
    const actorLabel = actorRoleName || actorEmail || "有人";
    const label = Number(which) === 2 ? "第二場" : "第一場";
    await appendVideoLog(actorEmail || "", actorRoleName || "", `${actorLabel} 刪除了「${name}」（${date}）的${label}影片`);
    return { success: true };
  },
  getVideoRoster: async (date: string) => {
    const { data } = await db.from("video_uploads").select("name,job,url1,url2,uploaded_at1,uploaded_at2,visibility").eq("date_label", date);
    return (data ?? []).map((r) => ({
      name: r.name, job: r.job, url1: r.url1 || "", url2: r.url2 || "",
      time1: r.uploaded_at1 ? String(r.uploaded_at1).slice(0, 16).replace("T", " ") : "",
      time2: r.uploaded_at2 ? String(r.uploaded_at2).slice(0, 16).replace("T", " ") : "",
      isPublic: r.visibility === "public",
    }));
  },
  getVideoActivityLog: async () => {
    const data = await fetchAll((a, b) =>
      db.from("video_activity_log").select("*").order("id", { ascending: false }).range(a, b));
    return data.map((r) => ({
      time: r.created_at ? String(r.created_at).slice(0, 19).replace("T", " ") : "",
      actorEmail: r.actor_email, actorRoleName: r.actor_role, description: r.description,
    }));
  },

  /* ── 戰績 ── */

  // 前端解析完 CSV 之後把整場送過來。同一場重傳會覆蓋，不會變成兩筆。
  saveBattle: async (payload: any) => {
    const date = String(payload.battleDate ?? "").trim();
    if (!date) return { success: false, message: "缺少戰鬥日期" };
    const players = Array.isArray(payload.players) ? payload.players : [];
    if (players.length === 0) return { success: false, message: "這場沒有任何玩家資料" };

    const sum = (side: string, key: string) =>
      players.filter((p: any) => p.side === side)
             .reduce((n: number, p: any) => n + (Number(p[key]) || 0), 0);
    // 擊敗含清泉，跟讀取端（withSpring）同一套。舊檔沒有 spring，
    // 前端會送 0 上來，所以重傳 11/27 之前的 CSV 結果完全一樣。
    const myKills = Math.round(sum("my", "kills") + sum("my", "spring"));
    const oppKills = Math.round(sum("opp", "kills") + sum("opp", "spring"));

    const time     = String(payload.battleTime ?? "").trim();
    const myGuild  = String(payload.myGuild ?? "").trim();
    const oppGuild = String(payload.oppGuild ?? "").trim();

    // 這一場是不是已經在庫裡了。唯一鍵就是這四欄，跟 onConflict 同一組。
    const { data: old } = await db.from("battles").select("id")
      .eq("battle_date", date).eq("battle_time", time)
      .eq("my_guild", myGuild).eq("opp_guild", oppGuild).maybeSingle();

    // CSV 裡有的東西：每次重傳都以檔案為準。
    // （類型不在 CSV 裡，但它是上傳卡片上看得到、每次都自己選的欄位，所以照送。）
    const row: Record<string, unknown> = {
      battle_date: date,
      battle_time: time,
      my_guild:    myGuild,
      opp_guild:   oppGuild,
      battle_type: BATTLE_TYPES.includes(payload.battleType) ? payload.battleType : "幫戰",
      my_kills:    myKills,
      opp_kills:   oppKills,
      file_name:   String(payload.fileName ?? "").trim(),
    };

    /* 人工填的那幾欄只有「第一次上傳」才給起始值，之後重傳一律不碰。
       upsert 只會賦值給它有送的欄位，所以沒放進 row 的就會原封不動留著。

       勝敗尤其要留：幫戰的實際勝負不是看擊敗數的，那是在「修改」裡手動
       改的（82 場裡有 4 場跟擊敗數不一致）。以前重傳會照擊敗數重算一次
       蓋回去，手動改好的就白改了。

       場次標籤、第幾場、備註同理 —— CSV 裡根本沒有這些東西，上傳卡片上
       也沒有這幾格，payload 一律是 undefined，送上去等於清成空的。

       進度那四欄本來就沒送，所以一直都是安全的，這裡只是把同一條規則
       補到其餘四欄身上。 */
    if (!old) {
      row.result     = myKills > oppKills ? "勝" : (myKills < oppKills ? "敗" : "平");
      row.date_label = payload.dateLabel || null;
      row.session    = payload.session === "1" || payload.session === "2" ? payload.session : null;
      row.note       = String(payload.note ?? "").trim();
    }

    const [battle] = await chk(db.from("battles").upsert(row,
      { onConflict: "battle_date,battle_time,my_guild,opp_guild" }).select());

    // 重傳同一場時先清掉舊的名單，避免新舊混在一起。
    //
    // 刪與寫走同一個資料庫函式（0015 migration），整個包在一個交易裡並用
    // battle_id 上鎖 —— 以前是兩個獨立的請求，同一場被連送兩次就會變成
    // 刪①→刪②→寫①→寫②，兩份都留下來。10/01 約戰 vs 夏夜淺酌就是這樣
    // 變成 240 筆／120 人的。
    const { data: written, error: wErr } = await db.rpc("save_battle_players", {
      p_battle_id: battle.id,
      p_rows: players,
    });
    if (wErr) throw new Error(wErr.message);

    return { success: true, id: battle.id, myKills, oppKills, result: battle.result, players: Number(written) || 0 };
  },

  listBattles: async () => {
    const { data } = await db.from("battles").select("*")
      .order("battle_date", { ascending: false }).order("battle_time", { ascending: false });
    return (data ?? []).map((b) => ({
      id: b.id, date: b.battle_date, time: b.battle_time,
      myGuild: b.my_guild, oppGuild: b.opp_guild, type: b.battle_type,
      myKills: b.my_kills, oppKills: b.opp_kills, result: b.result,
      dateLabel: b.date_label || "", session: b.session || "",
      note: b.note, fileName: b.file_name,
      // 進度是人工填的，null 代表還沒填 —— 要跟「填了 0」分開，所以不要 ?? 0
      myTotal: b.my_total, oppTotal: b.opp_total,
      myTower: b.my_tower, oppTower: b.opp_tower,
    }));
  },

  getBattle: async (id: string) => {
    const { data: b } = await db.from("battles").select("*").eq("id", id).maybeSingle();
    if (!b) return { found: false };
    const { data: ps } = await db.from("battle_players").select("*").eq("battle_id", id);
    withSpring(ps ?? []);
    // 帶上名單身分，好在戰報上看出誰是自己人、誰是外援或路人
    const { data: roster } = await db.from("roster_members").select("name,category");
    const cat: Record<string, string> = {};
    (roster ?? []).forEach((r) => { cat[r.name] = r.category; });
    // 改過名的人要顯示現在的名字，不然同一個人在不同場的戰報會是兩個名字
    const alias = await getAliasMap();
    return {
      found: true,
      battle: {
        id: b.id, date: b.battle_date, time: b.battle_time,
        myGuild: b.my_guild, oppGuild: b.opp_guild, type: b.battle_type,
        myKills: b.my_kills, oppKills: b.opp_kills, result: b.result,
        dateLabel: b.date_label || "", session: b.session || "", note: b.note,
        myTotal: b.my_total, oppTotal: b.opp_total,
        myTower: b.my_tower, oppTower: b.opp_tower,
      },
      players: (ps ?? []).map((p) => {
        // 只換我方：對方公會的人跟我們的曾用名無關
        const shown = p.side === "my" ? canon(alias, p.name) : p.name;
        return {
          side: p.side, guildName: p.guild_name, name: shown, job: p.job,
          formerName: shown !== p.name ? p.name : "",
          // kills 已經含清泉（withSpring 折好了）；spring 另外帶，
          // 前端才拆得出 30 (24+6)
          kills: p.kills, spring: p.spring ?? 0,
          assists: p.assists, res: p.res,
          pvp: Number(p.pvp), bld: Number(p.bld), heal: Number(p.heal), tank: Number(p.tank),
          heavy: p.heavy, feather: p.feather, bone: p.bone,
          rosterCategory: p.side === "my" ? (cat[shown] || "") : "",
        };
      }),
    };
  },

  // 修改單場的基本資料。勝敗預設是依擊敗數自動判定的，
  // 但幫戰的實際勝負不一定跟擊敗數一致，所以這裡可以手動改掉。
  updateBattle: async (id: string, patch: any, actorName?: string) => {
    const p: Record<string, any> = {};
    if (patch.battleDate !== undefined) p.battle_date = String(patch.battleDate).trim();
    if (patch.battleTime !== undefined) p.battle_time = String(patch.battleTime).trim();
    if (patch.myGuild !== undefined)    p.my_guild = String(patch.myGuild).trim();
    if (patch.oppGuild !== undefined)   p.opp_guild = String(patch.oppGuild).trim();
    if (patch.note !== undefined)       p.note = String(patch.note).trim();
    if (patch.dateLabel !== undefined)  p.date_label = patch.dateLabel || null;
    // 空字串＝清掉指定，回去用 battle_time 推斷
    if (patch.session !== undefined) {
      p.session = (patch.session === "1" || patch.session === "2") ? patch.session : null;
    }
    if (patch.battleType !== undefined) {
      if (!BATTLE_TYPES.includes(patch.battleType)) return { success: false, message: "類型不正確" };
      p.battle_type = patch.battleType;
    }
    if (patch.result !== undefined) {
      if (!["勝", "敗", "平"].includes(patch.result)) return { success: false, message: "勝敗不正確" };
      p.result = patch.result;
    }
    if (patch.myKills !== undefined)  p.my_kills = Math.round(Number(patch.myKills) || 0);
    if (patch.oppKills !== undefined) p.opp_kills = Math.round(Number(patch.oppKills) || 0);

    // 進度四欄：空字串＝清成「還沒填」(null)，不是 0。
    // 填了 0 跟沒填是兩回事 —— 沒填的場次在對手分析表上要留白，不能顯示 0。
    const progress = (v: unknown) => {
      const t = String(v ?? "").trim();
      if (t === "") return null;
      const num = Number(t);
      return Number.isFinite(num) ? Math.round(num) : null;
    };
    if (patch.myTotal  !== undefined) p.my_total  = progress(patch.myTotal);
    if (patch.oppTotal !== undefined) p.opp_total = progress(patch.oppTotal);
    if (patch.myTower  !== undefined) p.my_tower  = progress(patch.myTower);
    if (patch.oppTower !== undefined) p.opp_tower = progress(patch.oppTower);

    if (!p.battle_date && patch.battleDate !== undefined) return { success: false, message: "日期不能空白" };
    if (Object.keys(p).length === 0) return { success: false, message: "沒有要更新的欄位" };

    const { data, error } = await db.from("battles").update(p).eq("id", id).select().maybeSingle();
    if (error) {
      // 日期＋時間＋雙方公會有唯一鍵，改成跟別場一樣就會撞到
      if (String(error.message).indexOf("duplicate") >= 0 || String(error.code) === "23505") {
        return { success: false, message: "已經有另一場的日期、時間與雙方公會跟這樣一模一樣了" };
      }
      throw new Error(error.message);
    }
    if (!data) return { success: false, message: "找不到這場戰績" };
    await appendActivityLog(actorName || "", actorName || "",
      `${actorName || "有人"} 修改了戰績「${data.battle_date} vs ${data.opp_guild}」`);
    return { success: true };
  },

  deleteBattle: async (id: string, actorName?: string) => {
    const { data: b } = await db.from("battles").select("battle_date,opp_guild").eq("id", id).maybeSingle();
    await chk(db.from("battles").delete().eq("id", id).select("id"));
    if (b) {
      await appendActivityLog(actorName || "", actorName || "",
        `${actorName || "有人"} 刪除了戰績「${b.battle_date} vs ${b.opp_guild}」`);
    }
    return { success: true };
  },

  // 趨勢與最高紀錄：都要跨場次，所以一次撈回來，前端不用打兩趟。
  // trend  = 每一場我方的合計（依日期由舊到新）
  // records = 每個項目的單場最佳（誰、哪一場、多少）
  getBattleHistory: async (opts: any) => {
    const from = String(opts?.from ?? "").trim();
    const to = String(opts?.to ?? "").trim();
    const type = String(opts?.type ?? "").trim();

    let q = db.from("battles").select("*");
    if (from) q = q.gte("battle_date", from);
    if (to) q = q.lte("battle_date", to);
    if (type) q = q.eq("battle_type", type);
    const { data: battles } = await q;
    const list = (battles ?? []).sort((a, b) =>
      (a.battle_date + a.battle_time) < (b.battle_date + b.battle_time) ? -1 : 1);
    if (list.length === 0) return { trend: [], records: [] };

    const ids = list.map((b) => b.id);
    const ps = withSpring(await fetchAll((a, b) =>
      db.from("battle_players").select("*").in("battle_id", ids).eq("side", "my").order("id").range(a, b)));

    const KEYS = ["kills", "assists", "pvp", "bld", "heal", "tank", "heavy", "feather", "bone", "res"];
    const byBattle: Record<string, any> = {};
    list.forEach((b) => {
      byBattle[b.id] = { people: 0, ...Object.fromEntries(KEYS.map((k) => [k, 0])) };
    });

    // 單場最佳：同時記下是誰、哪一場
    const best: Record<string, any> = {};
    KEYS.forEach((k) => { best[k] = { value: 0, name: "", job: "", date: "", opp: "" }; });
    const dateOf: Record<string, any> = {};
    list.forEach((b) => { dateOf[b.id] = b; });

    ps.forEach((p) => {
      const t = byBattle[p.battle_id];
      if (t) {
        t.people += 1;
        KEYS.forEach((k) => { t[k] += Number((p as any)[k]) || 0; });
      }
      KEYS.forEach((k) => {
        const v = Number((p as any)[k]) || 0;
        if (v > best[k].value) {
          const b = dateOf[p.battle_id];
          best[k] = { value: v, name: p.name, job: p.job, date: b ? b.battle_date : "", opp: b ? b.opp_guild : "" };
        }
      });
    });

    return {
      trend: list.map((b) => ({
        id: b.id, date: b.battle_date, time: b.battle_time, type: b.battle_type,
        oppGuild: b.opp_guild, result: b.result,
        myKills: b.my_kills, oppKills: b.opp_kills,
        totals: byBattle[b.id],
      })),
      records: KEYS.map((k) => ({ key: k, ...best[k] })).filter((r) => r.value > 0),
    };
  },

  // 單人趨勢：同一組篩選條件下，某一個人每一場的數據。
  //
  // 除了本人的值，同時回傳該場「同職業」的平均與名次當對照組 ——
  // 光看自己的折線看不出是自己變強還是整團都變強。
  //
  // 對照組是同職業而不是全隊：全隊平均把素問跟血河混在一起算，
  // 輸出職一定遠高於它、輔助職一定遠低於它，那個差距大半來自職業
  // 而不是個人表現，拿來判斷「他打得好不好」沒有意義。
  //
  // 沒上場的那幾場會回 played:false，前端把線斷開而不是畫成 0。
  getPlayerTrend: async (opts: any) => {
    const from = String(opts?.from ?? "").trim();
    const to = String(opts?.to ?? "").trim();
    const type = String(opts?.type ?? "").trim();
    const name = String(opts?.name ?? "").trim();
    if (!name) return { name: "", points: [] };

    let q = db.from("battles").select("*");
    if (from) q = q.gte("battle_date", from);
    if (to) q = q.lte("battle_date", to);
    if (type) q = q.eq("battle_type", type);
    const { data: battles } = await q;
    const list = (battles ?? []).sort((a, b) =>
      (a.battle_date + a.battle_time) < (b.battle_date + b.battle_time) ? -1 : 1);
    if (list.length === 0) return { name, points: [] };

    const ids = list.map((b) => b.id);
    const ps = withSpring(await fetchAll((a, b) =>
      db.from("battle_players").select("*").in("battle_id", ids).eq("side", "my").order("id").range(a, b)));

    const KEYS = ["kills", "assists", "res", "pvp", "bld", "heal", "tank", "heavy", "feather", "bone"];

    // 傳進來的是現在的名字，但戰績裡可能是曾用名，兩邊都換算過再比對
    const alias = await getAliasMap();
    const target = canon(alias, name);

    // 一場一組：我方全部的人，之後再從裡面挑出同職業的當對照組
    const byBattle: Record<string, any[]> = {};
    ps.forEach((p) => {
      (byBattle[p.battle_id] ?? (byBattle[p.battle_id] = [])).push(p);
    });

    // 主要職業：這個區間裡上場時最常用的那個。
    // 沒上場的場次沒有 job 可用，拿它來挑對照組，那幾列才顯示得出職均。
    const jobCount: Record<string, number> = {};
    ps.forEach((p) => {
      if (canon(alias, p.name) === target && p.job) jobCount[p.job] = (jobCount[p.job] ?? 0) + 1;
    });
    let mainJob = "";
    Object.keys(jobCount).forEach((j) => {
      if (!mainJob || jobCount[j] > jobCount[mainJob]) mainJob = j;
    });

    return {
      name,
      points: list.map((b) => {
        const all = byBattle[b.id] ?? [];
        const me = all.filter((x) => canon(alias, x.name) === target)[0];

        // 那一場實際用的職業；沒上場就退回主要職業
        const cmpJob = me ? me.job : mainJob;
        const peers = cmpJob ? all.filter((x) => x.job === cmpJob) : [];

        const avg: Record<string, number> = {};
        KEYS.forEach((k) => {
          avg[k] = peers.length
            ? peers.reduce((t, x) => t + (Number((x as any)[k]) || 0), 0) / peers.length
            : 0;
        });

        const vals: Record<string, number> | null = me
          ? Object.fromEntries(KEYS.map((k) => [k, Number((me as any)[k]) || 0]))
          : null;

        // 名次：同一場「同職業」裡排第幾。並列算同名次（比自己高的人數 +1）
        const rank: Record<string, number> = {};
        if (me) {
          KEYS.forEach((k) => {
            const v = Number((me as any)[k]) || 0;
            rank[k] = peers.filter((x) => (Number((x as any)[k]) || 0) > v).length + 1;
          });
        }

        return {
          id: b.id, date: b.battle_date, time: b.battle_time, type: b.battle_type,
          oppGuild: b.opp_guild, result: b.result,
          myKills: b.my_kills, oppKills: b.opp_kills,
          people: all.length,        // 我方總人數（顯示用）
          jobPeople: peers.length,   // 同職業人數＝職均與名次的分母
          played: !!me,
          job: me ? me.job : "",
          cmpJob,
          vals, avg, rank,
        };
      }),
    };
  },

  // 累積統計：把區間內每個人的場次與各項數據加總，只算我方。
  //
  // byJob = true 時以「名字＋那一場打的職業」分組。
  // 幫裡十幾個人打過兩種以上職業，混在一起加的話，素問那幾場的治療會被
  // 算進他掛著玄機的那一列 —— 一個玄機不會有兩萬多萬的奶量，數字直接失真。
  getBattleAggregate: async (opts: any) => {
    const from = String(opts?.from ?? "").trim();
    const to = String(opts?.to ?? "").trim();
    const type = String(opts?.type ?? "").trim();

    let q = db.from("battles").select("id,battle_date,battle_type");
    if (from) q = q.gte("battle_date", from);
    if (to) q = q.lte("battle_date", to);
    if (type) q = q.eq("battle_type", type);
    const { data: battles } = await q;
    const ids = (battles ?? []).map((b) => b.id);
    if (ids.length === 0) return { battleCount: 0, rows: [] };

    const ps = withSpring(await fetchAll((a, b) =>
      db.from("battle_players").select("*").in("battle_id", ids).eq("side", "my").order("id").range(a, b)));
    const { data: roster } = await db.from("roster_members").select("name,job,category");
    const cat: Record<string, string> = {};
    (roster ?? []).forEach((r) => { cat[r.name] = r.category; });

    // 改名前後要算成同一個人，所以先把名字換算成現在的再分組
    const alias = await getAliasMap();

    const byJob = !!opts?.byJob;
    const KEYS = ["kills", "spring", "assists", "res", "pvp", "bld", "heal", "tank", "heavy", "feather", "bone"];
    const acc: Record<string, any> = {};
    ps.forEach((p) => {
      const nm = canon(alias, p.name);
      const job = p.job || "";
      const key = byJob ? nm + "\u0000" + job : nm;
      const a = acc[key] ?? (acc[key] = {
        name: nm, job, jobs: new Set<string>(), games: 0,
        ...Object.fromEntries(KEYS.map((k) => [k, 0])),
      });
      a.games += 1;
      if (job) a.jobs.add(job);
      KEYS.forEach((k) => { a[k] += Number((p as any)[k]) || 0; });
    });

    const rows = Object.values(acc).map((a: any) => {
      const avg: Record<string, number> = {};
      KEYS.forEach((k) => { avg[k] = a.games ? a[k] / a.games : 0; });
      const jobs = Array.from(a.jobs) as string[];
      // 不分職業的時候，職業欄把打過的都列出來 —— 只顯示其中一個會讓人
      // 把別的職業的數字當成那個職業的。
      return {
        ...a,
        jobs,
        job: byJob ? a.job : jobs.join("／"),
        multiJob: jobs.length > 1,
        rosterCategory: cat[a.name] || "",
        avg,
      };
    }).sort((x: any, y: any) => y.games - x.games || y.pvp - x.pvp);

    return { battleCount: ids.length, byJob, rows };
  },
};

// 用來限制登入頻率的來源識別。拿不到 IP 就退回一個共用桶子 ——
// 寧可全部人共用一個上限，也不要完全沒有限制。
function rateBucket(req: Request): string {
  const xff = req.headers.get("x-forwarded-for") || "";
  const ip = xff.split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "";
  return ip || "unknown";
}

// 輸入密碼換通行證。四位數密碼只有一萬種組合，所以一定要限制頻率，
// 不然直接對這支硬試幾分鐘就會被試出來。
async function doUnlock(req: Request, levelIn: unknown, passwordIn: unknown, nameIn: unknown) {
  const level = String(levelIn ?? "").trim();
  const password = String(passwordIn ?? "");
  const name = normName(nameIn);
  if (level !== "admin" && level !== "export" && level !== "commander") {
    return { ok: false, error: "BAD_LEVEL", message: "解鎖層級不正確" };
  }

  const bucket = rateBucket(req);
  const { data: rate } = await db.rpc("check_login_rate", { p_bucket: bucket });
  if (rate && rate.allowed === false) {
    const secs = Number(rate.retryAfterSec ?? 0);
    return {
      ok: false, error: "RATE_LIMITED",
      message: "密碼錯太多次了，請 " + Math.ceil(secs / 60) + " 分鐘後再試",
    };
  }

  const sec = await secrets();
  const want = level === "admin" ? sec.pw_admin
             : level === "commander" ? sec.pw_commander
             : sec.pw_export;
  const got = await sha256Hex((sec.pw_salt ?? "") + password);

  /* 管理密碼通吃：不管來解哪一級，打對管理密碼就發管理的通行證。
     跟原本前端的行為一致，也省得管理還要記另外兩組。 */
  const adminOk = sec.pw_admin ? got === sec.pw_admin : false;
  const pass = (!!want && got === want) || adminOk;

  if (!pass) {
    await db.rpc("note_login_fail", { p_bucket: bucket });
    return { ok: false, error: "BAD_PASSWORD", message: "密碼不正確" };
  }

  await db.rpc("clear_login_fails", { p_bucket: bucket });
  const lvl = adminOk ? "admin" : level;
  return { ok: true, result: { token: await issueToken(lvl, name), level: lvl } };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method !== "POST") return json({ ok: false, error: "只接受 POST" }, 405);

  let payload: { fn?: string; args?: any[]; token?: string };
  try { payload = await req.json(); } catch { return json({ ok: false, error: "格式錯誤" }, 400); }
  const fn = payload.fn ?? "";
  const args = Array.isArray(payload.args) ? payload.args : [];

  if (fn === "unlock") {
    try {
      const r = await doUnlock(req, args[0], args[1], args[2]);
      return json(r, r.ok ? 200 : 200);   // 密碼錯不是伺服器錯，用 200 帶訊息就好
    } catch (e) {
      return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }

  const handler = handlers[fn];
  if (!handler) return json({ ok: false, error: `未知的函式：${fn}` }, 404);

  // 需要權限的 API 一律在這裡擋掉。前端的身分組判斷只是畫面，
  // 真正的關卡在這裡 —— 直接打 API 也過不去。
  /* 權限分配只有總管理改得動。
     判斷用的是通行證上的名字 —— 那是解鎖的時候前端自己報的，
     所以這道關卡擋得住一般人，但擋不住「知道總管理密碼、又會自己發 HTTP 請求」
     的管理。要真的擋死，得另外給總管理一組只有他知道的密碼。 */
  if (fn === "savePermissions") {
    const t = await verifyToken(payload.token ?? "");
    if (!t || t.lvl !== "admin" || !isOwner(t.name)) {
      return json({ ok: false, error: "NEED_OWNER", message: "只有總管理能改功能權限" }, 403);
    }
  }

  /* 出勤類別是「值」層級的權限：同一支 API 能存六種狀態，所以不能靠
     allowedLevelsFor(fn)（那是整支 API 一個規則），要看這一次送上來的是哪一種。
     前端也會擋（選項灰掉、改了跳提示），這裡是第二道 —— 直接打 API 也過不去。 */
  if (fn === "saveAttendanceRecord") {
    const st = String((args[0] ?? {}).status ?? "");
    const needSt = await allowedLevelsForStatus(st);
    if (needSt) {
      const t = await verifyToken(payload.token ?? "");
      if (!t) {
        return json({ ok: false, error: "NEED_UNLOCK", message: `設「${st}」要先輸入密碼` }, 401);
      }
      if (needSt.indexOf(t.lvl) < 0) {
        return json({ ok: false, error: "NEED_ADMIN", message: `你輸入的密碼沒有設「${st}」的權限` }, 403);
      }
    }
  }

  const need = await allowedLevelsFor(fn);
  if (need) {
    const t = await verifyToken(payload.token ?? "");
    if (!t) {
      return json({ ok: false, error: "NEED_UNLOCK", message: "請重新輸入密碼" }, 401);
    }
    if (need.indexOf(t.lvl) < 0) {
      return json({ ok: false, error: "NEED_ADMIN", message: "你輸入的密碼沒有這個功能的權限" }, 403);
    }
  }

  try {
    const result = await handler(...args);
    return json({ ok: true, result });
  } catch (e) {
    return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
