/*
 * 中国联通年终话费券 - 抢 50 元券（S5 场，2026-12-28 10:00）
 *
 * Quantumult X 任务脚本。只抢 50 元券，绝不碰 10/2 元。
 * 每人活动期间至多一张券，抢到小额就失去 50 元资格，所以本脚本
 * 只提交 50 元 taskId，确认不了 taskId 时用兜底值并通知，绝不乱抢。
 *
 * BoxJS / 持久化变量：
 *   UNICOM_COOKIE  （必填）activity.10010.com 的整串 Cookie，自己填，只存手机本地
 *   BARK_KEY       （可选）Bark Key，填了就额外推 Bark；不填只用 QX 通知
 *   UNICOM_SESSION （可选）场次，默认 S5
 *   UNICOM_GRAB_DRY（可选）填 1 = 只验证 Cookie/taskId/抢券地址，不提交（提前测试用）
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
 * 节奏：10:00:00.0 第一发，间隔约 250ms 重试，总量封顶 10 次，
 * 成功即停；0108 在开抢头几秒也重试（库存/放量可能有延迟）。
 */

const BASE = "https://activity.10010.com";
const FALLBACK_TASK_ID = "d24d00d9283f4fe0a1b60eeddee19d8e"; // 2026-12-27 的 50 元 taskId，明天可能变
const MAX_ATTEMPTS = 10;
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

const COOKIE = readVar("UNICOM_COOKIE").trim();
const BARK_KEY = readVar("BARK_KEY").trim();
const SESSION = (readVar("UNICOM_SESSION") || "S5").trim();
const DRY_RUN = readVar("UNICOM_GRAB_DRY").trim() === "1";

const HEADERS = {
  "Cookie": COOKIE,
  "Origin": "https://img.client.10010.com",
  "Referer": "https://img.client.10010.com/",
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "zh-CN,zh-Hans;q=0.9"
};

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

async function getJson(url) {
  const resp = await $task.fetch({ url: url, method: "GET", headers: HEADERS, timeout: 8 });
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
async function resolveTaskId() {
  try {
    const r = await getJson(BASE + "/activityRecharge2026/activity/getBaseicInfo");
    if (r.json) {
      const tasks = [];
      collectTasks(r.json, tasks, 0);
      const ids = tasks.map((t) => t.taskId);
      log("活动信息返回 taskId 共 " + ids.length + " 个");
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
    return { taskId: FALLBACK_TASK_ID, confirmed: false, note: "活动信息请求失败（" + e + "），用兜底值" };
  }
}

// 现取抢券地址，返回与 taskId 对应的 url（取不到返回空）
async function fetchGrabUrl(taskId) {
  const r = await getJson(BASE + "/activityRecharge2026/task/flowManagement?sessionId=" + encodeURIComponent(SESSION));
  if (!r.json) return { url: "", note: "flowManagement 非 JSON HTTP " + r.status };
  const urlList = findField(r.json, ["urlList"], 0);
  if (!Array.isArray(urlList)) return { url: "", note: "flowManagement 无 urlList" };
  for (const item of urlList) {
    if (item && item.taskId === taskId && item.url) return { url: item.url, note: "" };
  }
  return { url: "", note: "urlList 里没有 50 元 taskId 对应地址（共 " + urlList.length + " 条）" };
}

async function main() {
  if (!COOKIE) {
    notify("❌ 联通抢50元券", "没填 UNICOM_COOKIE（BoxJS 变量），无法抢券");
    return;
  }

  const now = new Date();
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0, 0);
  let waitMs = target.getTime() - now.getTime();

  if (!DRY_RUN && waitMs < -60000) {
    notify("⚠️ 联通抢50元券", "启动时已过 10:00 一分钟以上，仍尝试提交（库存大概率没了）");
  }

  // 开抢前 8 秒预取 taskId 和抢券地址，避免 10:00 整还串行等两个请求
  if (!DRY_RUN && waitMs > 8000) {
    log("距 10:00 还有 " + Math.round(waitMs / 1000) + " 秒，等待预取时机");
    await sleep(waitMs - 8000);
  }

  const resolved = await resolveTaskId();
  log(resolved.note);
  let grab = await fetchGrabUrl(resolved.taskId);
  log(grab.url ? "抢券地址已现取" : "抢券地址未取到：" + grab.note);

  if (DRY_RUN) {
    // 场次未开时 flowManagement 不下发 urlList（如 S5 明天才开），
    // 这不算失败：Cookie/taskId 验证通过即可，地址正式开抢前现取。
    if (grab.url) {
      notify("✅ 联通抢券测试", resolved.note + "；抢券地址可取，Cookie 有效（未提交）");
    } else if (resolved.confirmed) {
      notify("✅ 联通抢券测试",
        resolved.note + "，Cookie 有效（未提交）；抢券地址未取到（" + grab.note +
        "），场次未开时不下发，地址明天开抢前现取");
    } else {
      notify("❌ 联通抢券测试", resolved.note + "；" + grab.note);
    }
    return;
  }

  // 预取没拿到地址（场次未开不下发 urlList）：临近 10:00 反复重试取，
  // 到开抢前 1.5 秒停手，避免请求拖过 10:00:00.0
  while (!grab.url && Date.now() < target.getTime() - 1500) {
    await sleep(500);
    grab = await fetchGrabUrl(resolved.taskId);
    log(grab.url ? "抢券地址已现取" : "抢券地址未取到：" + grab.note + "，继续重试");
  }

  // 精准等到 10:00:00.0
  waitMs = target.getTime() - Date.now();
  if (waitMs > 0) await sleep(waitMs);

  let lastCode = "";
  let lastNote = "";
  let attempt = 0; // 只计真正发出的提交，取不到地址不占次数
  let urlMisses = 0;
  while (attempt < MAX_ATTEMPTS) {
    // 地址失效/未取到时现取；前 3 发用预取地址抢速度，之后每发刷新
    if (!grab.url || attempt >= 3) {
      grab = await fetchGrabUrl(resolved.taskId);
      if (!grab.url) {
        // urlList 可能开抢后才下发：250ms 间隔重试取地址，
        // 最多等到 10:00 后 10 秒，不消耗提交次数
        urlMisses++;
        lastNote = grab.note;
        log("无抢券地址（" + grab.note + "），重试取地址 " + urlMisses);
        if (Date.now() > target.getTime() + 10000 || urlMisses > 40) break;
        await sleep(RETRY_DELAY_MS);
        continue;
      }
    }
    attempt++;

    const sep = grab.url.indexOf("?") >= 0 ? "&" : "?";
    const submitUrl = grab.url + sep +
      "taskId=" + encodeURIComponent(resolved.taskId) +
      "&sessionId=" + encodeURIComponent(SESSION);

    try {
      const r = await getJson(submitUrl);
      const code = r.json ? String(findField(r.json, ["code", "resultCode", "retCode"], 0) || "") : "";
      const uuid = r.json ? findField(r.json, ["uuid"], 0) : undefined;
      const msg = r.json ? String(findField(r.json, ["msg", "message", "resultMsg"], 0) || "") : "";
      lastCode = code || ("HTTP " + r.status);
      lastNote = msg;
      log("第 " + attempt + " 发返回 code=" + lastCode + (msg ? " msg=" + msg : ""));

      if (code === "0000" && uuid) {
        // 中奖校验
        let verifyNote = "";
        try {
          const v = await getJson(BASE + "/activityRecharge2026/task/winningRecord?uuid=" + encodeURIComponent(uuid));
          const vCode = v.json ? String(findField(v.json, ["code"], 0) || "") : "";
          verifyNote = "校验返回 code=" + (vCode || ("HTTP " + v.status));
        } catch (e) {
          verifyNote = "校验请求失败（" + e + "），以提交成功为准，去卡券里确认";
        }
        notify("🎉 联通 50 元券抢到了",
          "第 " + attempt + " 发成功 code=0000；" + verifyNote + "；" + resolved.note);
        return;
      }
      if (code === "0000" && !uuid) {
        notify("⚠️ 联通抢50元券", "返回 code=0000 但无 uuid，去卡券里确认是否到账；" + resolved.note);
        return;
      }
      // 0108 库存不足：头几秒继续重试（放量延迟），封顶次数内不放弃
      // 其它 code 同样重试到封顶，地址每发刷新
      grab = { url: "", note: "" };
    } catch (e) {
      lastCode = "请求异常";
      lastNote = String(e);
      log("第 " + attempt + " 发异常：" + e);
      grab = { url: "", note: "" };
    }

    if (attempt < MAX_ATTEMPTS) await sleep(RETRY_DELAY_MS);
  }

  notify("❌ 联通 50 元券没抢到",
    "共提交 " + attempt + " 次" +
    (lastCode ? "，最后返回 " + lastCode : "") +
    (lastNote ? "（" + lastNote + "）" : "") + "；" + resolved.note);
}

main()
  .catch((e) => notify("❌ 联通抢50元券", "脚本异常：" + e))
  .finally(() => { try { $done(); } catch (e) {} });
