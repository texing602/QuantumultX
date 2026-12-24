// 中信银行开屏图拦截 v3（QX script-response-body）
// 合并 v1（612x792 网络图）+ v2（全屏 1500x3248/750x1624）
// 解析图片真实尺寸 + URL width/height 参数，命中返回 404，其余放行
(function () {
  const url = $request.url || "";
  const m = url.match(/[?&]width=(\d+)&height=(\d+)/);
  if (m) {
    const uw = +m[1], uh = +m[2];
    if ((uw === 612 && uh === 792) || (uw <= 1300 && uh >= 1500 && uh <= 2699)) {
      $done({ status: "HTTP/1.1 404 Not Found", headers: { "Content-Type": "text/plain" }, body: "" });
      return;
    }
  }
  const bytes = $response.bodyBytes || null;
  let w = 0, h = 0;
  if (bytes && bytes.length > 24) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50) {
      w = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
      h = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
    } else if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) { i++; continue; }
        const marker = bytes[i + 1];
        if (marker === 0xc0 || marker === 0xc2) {
          h = (bytes[i + 5] << 8) | bytes[i + 6];
          w = (bytes[i + 7] << 8) | bytes[i + 8];
          break;
        }
        const len = (bytes[i + 2] << 8) | bytes[i + 3];
        if (len < 2) break;
        i += 2 + len;
      }
    }
  }
  if ((w === 612 && h === 792) || (w >= 750 && h / w > 2.0)) {
    $done({ status: "HTTP/1.1 404 Not Found", headers: { "Content-Type": "text/plain" }, body: "" });
  } else {
    $done({});
  }
})();
