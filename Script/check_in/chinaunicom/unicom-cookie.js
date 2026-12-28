/*
联通活动 Cookie 抓取（Quantumult X 重写脚本）【多账号追加版 v2】

用途：命中 activity.10010.com 请求时，把整串 Cookie 追加存入持久化变量
UNICOM_COOKIE（BoxJS 可见），供 unicom-grab-50.js 抢券脚本读取。
多账号：切号后重复进活动页，每个账号自动追加一串（### 分隔）；
已存在的账号不重复加（按账号标识字段判断，同一账号只更新为最新一串）。
Cookie 只存手机本地，不上传、不外传；通知只报序号/长度/时间，不报值。

用法：
1. 先在联通 App 切到要抢券的号码（没抢过券的那个）。
2. 启用下面这条重写和 MitM 主机名。
3. 打开联通 App「年终大促」活动页，收到「账号N 已保存」通知即成功。
4. 要加更多账号：切到下一个号，再进活动页，自动追加为账号N+1。
5. 全部抓完立刻禁用这条重写，避免之后切号时追加/更新。

[rewrite_local]
^https://activity\.10010\.com/ url script-request-header https://raw.githubusercontent.com/texing602/QuantumultX/main/Script/check_in/chinaunicom/unicom-cookie.js

[mitm]
hostname = activity.10010.com
*/

const KEY = "UNICOM_COOKIE";
const TIME_KEY = "UNICOM_COOKIE_TIME";

function notify(subtitle, body) {
  if (typeof $notify !== "undefined") $notify("联通 Cookie 抓取", subtitle, body);
}

// 取 Cookie 里的账号标识（只用于本地去重判断，绝不打印/通知值）
// 注意：不能用 custId——同一实名下多个号码可能共用同一个客户 ID，
// 切号会被误判成同一账号而覆盖。只用按号码区分的字段。
function identityOf(cookie) {
  const pairs = {};
  String(cookie).split(";").forEach((p) => {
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

function parseCookies(raw) {
  return String(raw || "")
    .split(/###|\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 50);
}

try {
  const headers = ($request && $request.headers) || {};
  let cookie = "";
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === "cookie") { cookie = headers[k] || ""; break; }
  }
  cookie = String(cookie).trim();

  if (cookie.length >= 50) {
    const list = parseCookies($prefs.valueForKey(KEY) || "");
    const id = identityOf(cookie);
    let idx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i] === cookie || (id && identityOf(list[i]) === id)) { idx = i; break; }
    }

    if (idx >= 0 && list[idx] === cookie) {
      // 已存在且完全相同：不重复加、不刷通知
    } else {
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const time = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
      let action;
      if (idx >= 0) {
        list[idx] = cookie; // 同一账号：更新为最新一串，不新增
        action = "已更新";
      } else {
        list.push(cookie); // 新账号：追加
        idx = list.length - 1;
        action = "已保存";
      }
      $prefs.setValueForKey(list.join("\n###\n"), KEY);
      $prefs.setValueForKey(list.join("\n###\n"), "UNICOM_COOKIE_BAK");
      $prefs.setValueForKey(time, TIME_KEY);
      notify(`账号${idx + 1}（${labelOf(cookie)}） ${action} ✅`,
        `共 ${list.length} 个账号，长度 ${cookie.length}，识别字段 ${id ? id.split("=")[0] : "无（整串判重）"}，时间 ${time}。切号再进活动页可追加下一个；全部抓完请禁用这条重写。`);
    }
  }
} catch (e) {
  notify("抓取失败 ❌", String(e && e.message ? e.message : e));
}

$done({});
