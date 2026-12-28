/*
 * 中国联通年终话费券 - 抢 50 元券（S5 场，2026-12-28 10:00）【多账号版】
 *
 * Quantumult X 任务脚本。只抢 50 元券，绝不碰 10/2 元。
 * 每人活动期间至多一张券，抢到小额就失去 50 元资格，所以本脚本
 * 只提交 50 元 taskId，确认不了 taskId 时用兜底值并通知，绝不乱抢。
 *
 * 多账号：UNICOM_COOKIE 里可放多串 Cookie，用换行或 ### 分隔，
 * 每个账号独立确认 taskId、现取抢券地址，10:00:00 并发提交，
 * 各自重试封顶 20 次、成功即停；通知汇总每个账号结果（只报序号和返回码）。
 * 同一账号的 Cookie 重复出现时自动去重（按账号标识字段判断，只留最新一串）。
 *
 * BoxJS / 持久化变量：
 *   UNICOM_COOKIE  （必填）activity.10010.com 的整串 Cookie，可多账号
 *                  （换行或 ### 分隔），自己填，只存手机本地
 *   BARK_KEY       （可选）Bark Key，填了就额外推 Bark；不填只用 QX 通知
 *   UNICOM_SESSION （可选）场次，默认 S5
 *   UNICOM_GRAB_DRY（可选）填 1 = 只验证每个账号的 Cookie/taskId/抢券地址，不提交
 *
 * QX 任务（12 月 28 日 9:59 启动，脚本内等到 10:00:00.0 发第一发）：
 *   59 9 28 12 * https://raw.githubusercontent.com/texing602/QuantumultX/main/Script/check_in/chinaunicom/unicom-grab-50.js, tag=联通抢50元券, img-url=https://raw.githubusercontent.com/texing602/QuantumultX/main/icon/chinaunicom2.png, enabled=true
 *
 * 接口（2026-12-27 抓包确认，全部 GET，纯 Cookie 鉴权，无签名）：
 *   活动信息 GET /activityRecharge2026/activity/getBaseicInfo
 *   抢券地址 GET /activityRecharge2026/task/flowManagement?sessionId=S5
 *            -> data.second + data.urlList[{taskId,url}]，url 每次变，临场现取
 *   提交     GET <url>?taskId=<50元taskId>&sessionId=S5
 *            -> 成功 code 0000 + uuid；0108 库存不足
 *   校验     GET /activityRecharge2026/task/winningRecord?uuid=<uuid>
 *
 * 节奏：每账号 10:00:00.0 第一发，间隔约 250ms 重试，总量封顶 20 次，
 * 成功即停；0108 在开抢头几秒也重试（库存/放量可能有延迟）。
 */

const BASE = "https://activity.10010.com";
const FALLBACK_TASK_ID = "d24d00d9283f4fe0a1b60eeddee19d8e"; // 2026-12-27 的 50 元 taskId，明天可能变
const MAX_ATTEMPTS = 20;
const RETRY_DELAY_MS = 250;

function readVar(key) {
  try {
    if (typeof $prefs !== "undefined") {
      const v = $prefs.valueForKey(key);
      if (v) return v;
    }
  } catch (e) {}
  try {
    if (typeof $persistentStore !== "undefined") {
      const v = $persistentStore.read(key);
      if (v) return v;
    }
  } catch (e) {}
  return "";
}

const BARK_KEY = readVar("BARK_KEY").trim();
const SESSION = (readVar("UNICOM_SESSION") || "S5").trim();
const DRY_RUN = readVar("UNICOM_GRAB_DRY").trim() === "1";

// 取 Cookie 里的账号标识（只用于本地去重判断，绝不打印/通知值）
// 注意：不能用 custId——同一实名下多个号码可能共用同一个客户 ID，
// 会把多账号误合并成一个。只用按号码区分的字段，与抓 Cookie 脚本一致。
function identityOf(cookie) {
  const pairs = {};
  cookie.split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) pairs[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  });
  for (const k of ["enc_acc", "c_mobile", "numToken"]) {
    if (pairs[k]) return k + "=" + pairs[k];
  }
  return "";
}

// 账号显示标签：能解出明文/脱敏号码只显示尾号 4 位，解不出显示标识短哈希。
// 绝不显示完整号码、不打印标识字段原值。
function labelOf(cookie) {
  const pairs = {};
  String(cookie).split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) pairs[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  });
  for (const k of ["c_mobile", "enc_acc", "numToken", "mobile", "phone", "acc", "account"]) {
    if (!pairs[k]) continue;
    let v = pairs[k];
    try { v = decodeURIComponent(v); } catch (e) {}
    const cands = [v];
    try { if (typeof atob === "function") cands.push(atob(v.replace(/-/g, "+").replace(/_/g, "/"))); } catch (e) {}
    for (const s of cands) {
      const masked = s.match(/(^|[^0-9A-Za-z])1[3-9]\d\*{2,}(\d{4})([^0-9A-Za-z]|$)/);
      if (masked) return "尾号" + masked[2];
      const plain = s.match(/(^|[^0-9A-Za-z])(1[3-9]\d{9})([^0-9A-Za-z]|$)/);
      if (plain) return "尾号" + plain[2].slice(-4);
    }
  }
  const id = identityOf(cookie) || String(cookie);
  let h = 5381;
  for (let i = 0; i < id.length; i++) h = ((h << 5) + h + id.charCodeAt(i)) >>> 0;
  return "标识#" + h.toString(16).padStart(8, "0").slice(-4);
}

// 解析多账号：换行或 ### 分隔；同一账号只留最后一串
function parseCookies(raw) {
  const parts = String(raw || "")
    .split(/###|\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 50);
  const byId = new Map();
  const noId = [];
  for (const c of parts) {
    const id = identityOf(c);
    if (id) byId.set(id, c);
    else if (noId.indexOf(c) < 0) noId.push(c);
  }
  return Array.from(byId.values()).concat(noId);
}

let cookieRaw = readVar("UNICOM_COOKIE");
let cookieFromBackup = false;
if (!cookieRaw.trim()) { cookieRaw = readVar("UNICOM_COOKIE_BAK"); cookieFromBackup = !!cookieRaw.trim(); }
const COOKIES = parseCookies(cookieRaw);
// 每次成功读到就自动备份一份到 UNICOM_COOKIE_BAK，防 BoxJS 误清主变量
try { if (cookieRaw.trim() && typeof $prefs !== "undefined") $prefs.setValueForKey(cookieRaw, "UNICOM_COOKIE_BAK"); } catch (e) {}
if (cookieFromBackup) console.log("[联通抢50] ⚠️ 主变量为空，已用备份 UNICOM_COOKIE_BAK");

function headersFor(cookie) {
  return {
    "Cookie": cookie,
    "Origin": "https://img.client.10010.com",
    "Referer": "https://img.client.10010.com/",
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh-Hans;q=0.9"
  };
}

function log(msg) {
  console.log("[联通抢50] " + msg);
}

function notify(title, body) {
  log(title + " " + body);
  try { $notify(title, "", body); } catch (e) {}
  if (BARK_KEY && typeof $task !== "undefined") {
    const url = "https://api.day.app/" + encodeURIComponent(BARK_KEY) + "/" +
      encodeURIComponent(title) + "/" + encodeURIComponent(body);
    $task.fetch({ url: url, method: "GET" }).catch(() => {});
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getJson(url, cookie) {
  const resp = await $task.fetch({ url: url, method: "GET", headers: headersFor(cookie), timeout: 8 });
  const status = resp.statusCode || resp.status || 0;
  let json = null;
  try { json = JSON.parse(resp.body || ""); } catch (e) {}
  return { status: status, json: json, body: resp.body || "" };
}

// 从任意层级的 JSON 里找 code / uuid
function findField(obj, names, depth) {
  if (!obj || typeof obj !== "object" || depth > 6) return undefined;
  for (const n of names) {
    if (obj[n] !== undefined && obj[n] !== null && obj[n] !== "") return obj[n];
  }
  for (const k of Object.keys(obj)) {
    const v = findField(obj[k], names, depth + 1);
    if (v !== undefined) return v;
  }
  return undefined;
}

// 递归收集带 taskId 的节点，附带同节点其它字段供判断面额/库存
function collectTasks(obj, out, depth) {
  if (!obj || typeof obj !== "object" || depth > 8) return;
  if (!Array.isArray(obj) && typeof obj.taskId === "string" && obj.taskId) {
    out.push(obj);
  }
  for (const k of Object.keys(obj)) collectTasks(obj[k], out, depth + 1);
}

function nodeText(node) {
  return Object.keys(node)
    .filter((k) => k !== "taskId")
    .map((k) => String(node[k]))
    .join(" ");
}

function looksLike50(node) {
  const t = nodeText(node);
  // 面额字段 50 / "50元" / 5000 分；排除 500 这类无关数字
  return /(^|[^0-9])50(\.0+)?([^0-9]|$)/.test(t) || t.indexOf("50元") >= 0;
}

function stockOf(node) {
  for (const k of Object.keys(node)) {
    if (/stock|inventory|remain|surplus|count|num/i.test(k)) {
      const n = Number(node[k]);
      if (!isNaN(n)) return n;
    }
  }
  return -1;
}

// 从 getBaseicInfo 确认 50 元 taskId；确认不了返回兜底值 + 标记
async function resolveTaskId(acct) {
  try {
    const r = await getJson(BASE + "/activityRecharge2026/activity/getBaseicInfo", acct.cookie);
    if (r.json) {
      const tasks = [];
      collectTasks(r.json, tasks, 0);
      const ids = tasks.map((t) => t.taskId);
      log(acct.label + " 活动信息返回 taskId 共 " + ids.length + " 个");
      const cands = tasks.filter(looksLike50);
      if (cands.length === 1) {
        return { taskId: cands[0].taskId, confirmed: true, note: "活动信息确认 50 元 taskId" };
      }
      if (cands.length > 1) {
        cands.sort((a, b) => stockOf(b) - stockOf(a));
        return { taskId: cands[0].taskId, confirmed: true, note: "多个 50 元候选，取库存最高" };
      }
      if (ids.indexOf(FALLBACK_TASK_ID) >= 0) {
        return { taskId: FALLBACK_TASK_ID, confirmed: true, note: "兜底 taskId 仍在任务表内" };
      }
      return { taskId: FALLBACK_TASK_ID, confirmed: false, note: "活动信息里确认不了 50 元 taskId，用 12-27 兜底值" };
    }
    return { taskId: FALLBACK_TASK_ID, confirmed: false, note: "活动信息非 JSON（HTTP " + r.status + "），用兜底值" };
  } catch (e) {
    return { taskId: FALLBACK_TASK_ID, confirmed: false, note: "活动信息请求失败，用兜底值" };
  }
}

// 现取抢券地址，返回与 taskId 对应的 url（取不到返回空）
async function fetchGrabUrl(acct) {
  try {
    const r = await getJson(BASE + "/activityRecharge2026/task/flowManagement?sessionId=" + encodeURIComponent(SESSION), acct.cookie);
    if (!r.json) return { url: "", note: "flowManagement 非 JSON HTTP " + r.status };
    const urlList = findField(r.json, ["urlList"], 0);
    if (!Array.isArray(urlList)) return { url: "", note: "flowManagement 无 urlList" };
    for (const item of urlList) {
      if (item && item.taskId === acct.resolved.taskId && item.url) return { url: item.url, note: "" };
    }
    return { url: "", note: "urlList 里没有 50 元 taskId 对应地址（共 " + urlList.length + " 条）" };
  } catch (e) {
    return { url: "", note: "flowManagement 请求失败" };
  }
}

// 单账号预取：确认 taskId + 现取抢券地址
async function prepare(acct) {
  acct.resolved = await resolveTaskId(acct);
  log(acct.label + " " + acct.resolved.note);
  acct.grab = await fetchGrabUrl(acct);
  log(acct.label + " " + (acct.grab.url ? "抢券地址已现取" : "抢券地址未取到：" + acct.grab.note));
  return acct;
}

// 单账号提交循环：各自重试封顶、成功即停，返回结果对象
async function grabOne(acct, target) {
  let grab = acct.grab;
  let lastCode = "";
  let lastNote = "";
  let attempt = 0; // 只计真正发出的提交，取不到地址不占次数
  let urlMisses = 0;
  while (attempt < MAX_ATTEMPTS) {
    // 地址失效/未取到时现取；前 3 发用预取地址抢速度，之后每发刷新
    if (!grab.url || attempt >= 3) {
      grab = await fetchGrabUrl(acct);
      if (!grab.url) {
        // urlList 可能开抢后才下发：250ms 间隔重试取地址，
        // 最多等到 10:00 后 10 秒，不消耗提交次数
        urlMisses++;
        lastNote = grab.note;
        log(acct.label + " 无抢券地址（" + grab.note + "），重试取地址 " + urlMisses);
        if (Date.now() > target.getTime() + 10000 || urlMisses > 40) break;
        await sleep(RETRY_DELAY_MS);
        continue;
      }
    }
    attempt++;

    const sep = grab.url.indexOf("?") >= 0 ? "&" : "?";
    const submitUrl = grab.url + sep +
      "taskId=" + encodeURIComponent(acct.resolved.taskId) +
      "&sessionId=" + encodeURIComponent(SESSION);

    try {
      const r = await getJson(submitUrl, acct.cookie);
      const code = r.json ? String(findField(r.json, ["code", "resultCode", "retCode"], 0) || "") : "";
      const uuid = r.json ? findField(r.json, ["uuid"], 0) : undefined;
      const msg = r.json ? String(findField(r.json, ["msg", "message", "resultMsg"], 0) || "") : "";
      lastCode = code || ("HTTP " + r.status);
      lastNote = msg;
      log(acct.label + " 第 " + attempt + " 发返回 code=" + lastCode + (msg ? " msg=" + msg : ""));

      if (code === "0000" && uuid) {
        let verifyNote = "";
        try {
          const v = await getJson(BASE + "/activityRecharge2026/task/winningRecord?uuid=" + encodeURIComponent(uuid), acct.cookie);
          const vCode = v.json ? String(findField(v.json, ["code"], 0) || "") : "";
          verifyNote = "校验 code=" + (vCode || ("HTTP " + v.status));
        } catch (e) {
          verifyNote = "校验请求失败，以提交成功为准";
        }
        return { idx: acct.idx, label: acct.label, ok: true, attempt: attempt, code: lastCode, note: verifyNote };
      }
      if (code === "0000" && !uuid) {
        return { idx: acct.idx, label: acct.label, ok: false, attempt: attempt, code: lastCode, note: "返回 0000 但无 uuid，去卡券里确认" };
      }
      // 0108 库存不足：头几秒继续重试（放量延迟），封顶次数内不放弃
      grab = { url: "", note: "" };
    } catch (e) {
      lastCode = "请求异常";
      lastNote = "";
      log(acct.label + " 第 " + attempt + " 发异常");
      grab = { url: "", note: "" };
    }

    if (attempt < MAX_ATTEMPTS) await sleep(RETRY_DELAY_MS);
  }
  return { idx: acct.idx, label: acct.label, ok: false, attempt: attempt, code: lastCode, note: lastNote };
}

async function main() {
  if (!COOKIES.length) {
    notify("❌ 联通抢50元券", "没填 UNICOM_COOKIE（BoxJS 变量），无法抢券");
    return;
  }
  const accounts = COOKIES.map((cookie, i) => ({ idx: i + 1, cookie: cookie, label: "账号" + (i + 1) + "（" + labelOf(cookie) + "）" }));
  log("共 " + accounts.length + " 个账号");

  const now = new Date();
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0, 0);
  let waitMs = target.getTime() - now.getTime();

  if (!DRY_RUN && waitMs < -60000) {
    notify("⚠️ 联通抢50元券", "启动时已过 10:00 一分钟以上，仍尝试提交（库存大概率没了）");
  }

  // 开抢前 8 秒预取各账号 taskId 和抢券地址
  if (!DRY_RUN && waitMs > 8000) {
    log("距 10:00 还有 " + Math.round(waitMs / 1000) + " 秒，等待预取时机");
    await sleep(waitMs - 8000);
  }

  await Promise.all(accounts.map(prepare));

  if (DRY_RUN) {
    // 场次未开时 flowManagement 不下发 urlList（如 S5 明天才开），
    // 这不算失败：Cookie/taskId 验证通过即可，地址正式开抢前现取。
    const lines = accounts.map((a) => {
      if (a.grab.url) return a.label + "：✅ " + a.resolved.note + "；抢券地址可取（未提交）";
      if (a.resolved.confirmed) return a.label + "：✅ " + a.resolved.note + "；抢券地址未取到（" + a.grab.note + "），场次未开时不下发，开抢前现取";
      return a.label + "：❌ " + a.resolved.note + "；" + a.grab.note;
    });
    const allOk = accounts.every((a) => a.resolved.confirmed);
    notify((allOk ? "✅" : "❌") + " 联通抢券测试（" + accounts.length + " 个账号）", lines.join("\n"));
    return;
  }

  // 预取没拿到地址的账号：临近 10:00 并发重试取，
  // 到开抢前 1.5 秒停手，避免请求拖过 10:00:00.0
  await Promise.all(accounts.map(async (acct) => {
    while (!acct.grab.url && Date.now() < target.getTime() - 1500) {
      await sleep(500);
      acct.grab = await fetchGrabUrl(acct);
      log(acct.label + " " + (acct.grab.url ? "抢券地址已现取" : "抢券地址未取到：" + acct.grab.note + "，继续重试"));
    }
  }));

  // 精准等到 10:00:00.0，各账号并发提交
  waitMs = target.getTime() - Date.now();
  if (waitMs > 0) await sleep(waitMs);

  const results = await Promise.all(accounts.map((acct) => grabOne(acct, target)));
  const winCount = results.filter((r) => r.ok).length;
  const lines = results.map((r) =>
    r.label + "：" + (r.ok ? "🎉 抢到了" : "❌ 没抢到") +
    "，共提交 " + r.attempt + " 次" +
    (r.code ? "，最后返回 " + r.code : "") +
    (r.note ? "（" + r.note + "）" : ""));
  const title = winCount === results.length
    ? "🎉 联通 50 元券全部抢到了（" + winCount + "/" + results.length + "）"
    : winCount > 0
      ? "🎉 联通 50 元券抢到 " + winCount + "/" + results.length + " 个账号"
      : "❌ 联通 50 元券都没抢到（0/" + results.length + "）";
  notify(title, lines.join("\n"));
}

main()
  .catch((e) => notify("❌ 联通抢50元券", "脚本异常：" + e))
  .finally(() => { try { $done(); } catch (e) {} });
