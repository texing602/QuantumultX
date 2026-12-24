// Quantumult X - 联通流量报告计算 (单独任务, 不改原 10010.js)
// 读原脚本存在 BoxJS 的数据 @ChinaUnicom.10010v4.vars
// 只算通用 (免流已去掉): 本月已用, 剩余, 过去日均, 剩余日均, 扣350G结转后剩余日均
// Bark 推送: 复用本号 BoxJS 里已填的 Bark 地址, 没填则找另一个号/更新监测的, 都没有或推送失败才发本地通知
// task_local: 0 */6 * * * chinaunicom-monthly-v10.js, tag=联通流量报告, enabled=true

function parseMaybeJson(value) {
  if (!value) return null;
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch (e) { return null; }
}

function toGB(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "object") {
    if (value.raw !== undefined) return toGB(value.raw);
    if (value.value !== undefined) return toGB(value.value);
    return null;
  }
  if (typeof value === "number") {
    // raw 数值按 MB 处理 (原脚本最小用量阈值单位也是 M)
    return value / 1024;
  }
  var text = String(value).replace(/,/g, "").trim();
  var match = text.match(/(-?[0-9]+(?:\.[0-9]+)?)\s*([KMGT]?B?)/i);
  if (!match) return null;
  var num = parseFloat(match[1]);
  var unit = (match[2] || "").toUpperCase();
  if (unit.indexOf("T") === 0) return num * 1024;
  if (unit.indexOf("G") === 0) return num;
  if (unit.indexOf("M") === 0) return num / 1024;
  if (unit.indexOf("K") === 0) return num / 1048576;
  // 无单位的数字字符串按 MB 处理
  return num / 1024;
}

function collect(obj, path, out) {
  if (!obj || typeof obj !== "object") return;
  for (var key in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    var value = obj[key];
    var full = path ? path + "." + key : key;
    out[full] = value;
    if (value && typeof value === "object") collect(value, full, out);
  }
}

function findValue(flat, group, field) {
  // 优先 raw 数值, 其次普通值; 兼容扁平键和嵌套对象
  var candidates = [
    group + "." + field + ".raw",
    group + "." + field,
    "[" + group + "." + field + "].raw",
    "[" + group + "." + field + "]"
  ];
  var i, key;
  for (i = 0; i < candidates.length; i++) {
    if (flat[candidates[i]] !== undefined) {
      var gb = toGB(flat[candidates[i]]);
      if (gb !== null) return gb;
    }
  }
  for (key in flat) {
    if (key.indexOf(group) !== -1 && key.indexOf(field) !== -1) {
      var value = toGB(flat[key]);
      if (value !== null) return value;
    }
  }
  return null;
}

function fmt(gb) {
  if (gb === null || gb === undefined || isNaN(gb)) return "?";
  if (Math.abs(gb) >= 1) return gb.toFixed(2) + "G";
  return Math.round(gb * 1024) + "M";
}

var BARK_OWN_KEY="@ChinaUnicom.10010v4.bark";
var BARK_OTHER_KEY="@a.10010v4.bark";

function trimText(v){return v===null||v===undefined?"":String(v).trim();}
function getBoxValue(key){
  var m=String(key).match(/^@([^.]+)\.(.+)$/);
  if(!m) return $prefs.valueForKey(key);
  var root=parseMaybeJson($prefs.valueForKey(m[1])||"");
  if(!root) return null;
  var parts=m[2].split("."), cur=root;
  for(var i=0;i<parts.length;i++){ if(!cur||typeof cur!=="object") return null; cur=cur[parts[i]]; }
  return cur===undefined?null:cur;
}
function parseBarkUrl(value){
  var m=trimText(value).match(/^(https?:\/\/[^\/]+)\/([^\/?\s]+)(?:\/|$)/i);
  if(!m||m[2].indexOf("[")!==-1) return null;
  return {server:m[1],key:m[2]};
}
function getBarkConfig(){
  var own=parseBarkUrl(getBoxValue(BARK_OWN_KEY));
  if(own) return own;
  var other=parseBarkUrl(getBoxValue(BARK_OTHER_KEY));
  if(other) return other;
  var key=trimText(getBoxValue("@updateWatch.barkKey")||$prefs.valueForKey("BARK_KEY")||"");
  var server=trimText(getBoxValue("@updateWatch.barkServer")||"")||"https://api.day.app";
  return key?{server:server.replace(/\/+$/,""),key:key}:null;
}
function pushReport(title,subtitle,body){
  var bark=getBarkConfig();
  if(!bark){ console.log("[联通流量报告] 未找到 Bark 配置, 改用本地通知"); $notify(title,subtitle,body); $done({}); return; }
  $task.fetch({url:bark.server+"/push",method:"POST",headers:{"Content-Type":"application/json; charset=utf-8"},
    body:JSON.stringify({device_key:bark.key,title:title,subtitle:subtitle,body:body,group:"联通流量报告",sound:"paymentsuccess",isArchive:"1",icon:"https://raw.githubusercontent.com/anker1209/icon/main/zglt.png"})})
  .then(function(r){
    var d=parseMaybeJson(r&&r.body?r.body:"");
    if(!r||r.statusCode<200||r.statusCode>=300||(d&&d.code!==200)){
      console.log("[联通流量报告] Bark 推送失败, 改用本地通知");
      $notify(title,subtitle,body);
    } else console.log("[联通流量报告] Bark 推送成功");
    $done({});
  },function(){ console.log("[联通流量报告] Bark 请求失败, 改用本地通知"); $notify(title,subtitle,body); $done({}); });
}

var raw = $prefs.valueForKey("@ChinaUnicom.10010v4.vars")
  || $prefs.valueForKey("@ChinaUnicom.10010v4")
  || $prefs.valueForKey("ChinaUnicom.10010v4.vars")
  || "";
var data = parseMaybeJson(raw);
if (!data) {
  // BoxJS 实际存法: 根键 ChinaUnicom -> 10010v4 -> vars(扁平键 JSON 字符串)
  var rootData = parseMaybeJson($prefs.valueForKey("ChinaUnicom") || "");
  if (rootData && rootData["10010v4"]) {
    data = parseMaybeJson(rootData["10010v4"].vars) || rootData["10010v4"];
  }
}
if (!data) {
  $notify("联通流量报告", "没读到原脚本数据", "先让联通余量原任务跑一次");
  $done({});
} else {
  var flat = {};
  collect(data, "", flat);
  var now = new Date();
  var day = now.getDate();
  var daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  // 过完这天才算过去: 过去天数不含今天, 剩余天数含今天
  var pastDays = day - 1;
  var remainDays = daysInMonth - pastDays;
  var groups = [
    { label: "通用", key: "通用有限" }
  ];
  var lines = [];
  var i;
  for (i = 0; i < groups.length; i++) {
    var total = findValue(flat, groups[i].key, "总");
    var remain = findValue(flat, groups[i].key, "剩余");
    var used = findValue(flat, groups[i].key, "已用");
    if (used === null && total !== null && remain !== null) used = total - remain;
    if (remain === null && total !== null && used !== null) remain = total - used;
    if (used === null && remain === null) {
      lines.push(groups[i].label + " 无数据");
      continue;
    }
    var pastAvg = used !== null ? used / Math.max(pastDays, 1) : null;
    var remainAvg = remain !== null ? remain / remainDays : null;
    // 350G 可结转下月, 扣掉后才是本月要用的量
    var carryOver = 350;
    var remainAfterCarry = remain !== null ? Math.max(remain - carryOver, 0) : null;
    var remainAvgAfterCarry = remainAfterCarry !== null ? remainAfterCarry / remainDays : null;
    lines.push(pastDays + "天已用" + fmt(used) + " 剩 " + fmt(remain));
    lines.push(pastDays + "天日均 " + fmt(pastAvg) + " " + remainDays + "天剩余日均 " + fmt(remainAvg));
    lines.push("350G结转" + remainDays + "天剩余日均" + fmt(remainAvgAfterCarry));
  }
  var pkgName = flat["[套餐]"] || flat["套餐"] || "联通流量报告";
  pushReport(String(pkgName), "联通流量报告", lines.join("\n"));
}
