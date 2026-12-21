const { chromium } = require("playwright");
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1024, height: 1024 } });
  const svg = require("fs").readFileSync(process.argv[2], "utf8");
  await p.setContent(`<html><body style="margin:0">${svg.replace("<svg ", '<svg width="1024" height="1024" ')}</body></html>`);
  await p.screenshot({ path: process.argv[3] });
  // preview in Telegram's round crop
  await p.setContent(`<html><body style="margin:0;background:#17212b;display:flex;gap:40px;padding:40px"><div style="width:400px;height:400px;border-radius:50%;overflow:hidden">${svg.replace("<svg ", '<svg width="400" height="400" ')}</div><div style="width:56px;height:56px;border-radius:50%;overflow:hidden">${svg.replace("<svg ", '<svg width="56" height="56" ')}</div></body></html>`);
  await p.screenshot({ path: process.argv[4], clip: { x: 0, y: 0, width: 600, height: 480 } });
  await b.close();
})();
