// 中国联通 App 去升级弹窗：清空 getclientconfig 响应里的 versionSTR，DTO 全局配置原样保留
let body = $response.body;
try {
  let obj = JSON.parse(body);
  if (obj && typeof obj === "object" && "versionSTR" in obj) {
    obj.versionSTR = "{}";
    body = JSON.stringify(obj);
  }
} catch (e) {}
$done({ body });
