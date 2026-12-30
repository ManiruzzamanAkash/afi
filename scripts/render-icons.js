// Renders the app icon and tray icon from assets/helper.svg (run with: electron scripts/render-icons.js).
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");


// App icon: an amber tile with the helper drawn in navy, its face cream, eyes navy.
const BODY = "M14 50a36 36 0 0 1 72 0v34a8 8 0 0 1-16 0v-4a5 5 0 0 0-5-5H35a5 5 0 0 0-5 5v4a8 8 0 0 1-16 0z";
const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <rect x="100" y="100" width="824" height="824" rx="185" fill="#FFB52E"/>
  <g transform="translate(212 200) scale(6)">
    <path fill="#1E1A33" d="${BODY}"/>
    <rect x="26" y="32" width="48" height="30" rx="15" fill="#FFF4DC"/>
    <rect x="38.5" y="38" width="7" height="17" rx="3.5" fill="#1E1A33"/>
    <rect x="54.5" y="38" width="7" height="17" rx="3.5" fill="#1E1A33"/>
  </g>
</svg>`;

// Tray: black-on-transparent template (macOS tints it), face and eyes cut out.
const tray = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <mask id="m"><rect width="100" height="100" fill="#fff"/><rect x="26" y="32" width="48" height="30" rx="15" fill="#000"/></mask>
  <path mask="url(#m)" d="M14 50a36 36 0 0 1 72 0v34a8 8 0 0 1-16 0v-4a5 5 0 0 0-5-5H35a5 5 0 0 0-5 5v4a8 8 0 0 1-16 0z"/>
  <rect x="38.5" y="38" width="7" height="17" rx="3.5"/><rect x="54.5" y="38" width="7" height="17" rx="3.5"/>
</svg>`;

// Windows tray: the Helper in its own colours (amber body, navy face, cream eyes).
const trayWin = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <path fill="#FFB52E" d="${BODY}"/>
  <rect x="26" y="32" width="48" height="30" rx="15" fill="#1E1A33"/>
  <rect x="38.5" y="38" width="7" height="17" rx="3.5" fill="#FFF4DC"/><rect x="54.5" y="38" width="7" height="17" rx="3.5" fill="#FFF4DC"/>
</svg>`;

async function render(svg, size, out) {
  const big = Math.max(size, 256); // tiny windows don't load; draw large, then shrink
  const w = new BrowserWindow({ width: big, height: big, show: false, transparent: true, frame: false });
  const tmp = path.join(require("node:os").tmpdir(), `afi-icon-${size}.html`);
  fs.writeFileSync(tmp, `<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${big}" height="${big}" `)}</body></html>`);
  await w.loadFile(tmp);
  await new Promise((r) => setTimeout(r, 300));
  const img = await w.webContents.capturePage();
  fs.writeFileSync(out, img.resize({ width: size, height: size }).toPNG());
  w.destroy();
}

app.on("window-all-closed", () => undefined); // keep going between renders
app.whenReady().then(async () => {
  try {
  app.dock?.hide();
  await render(appIcon, 1024, path.join(__dirname, "../build/icon.png"));
  await render(tray, 18, path.join(__dirname, "../assets/trayTemplate.png"));
  await render(tray, 36, path.join(__dirname, "../assets/trayTemplate@2x.png"));
  await render(trayWin, 32, path.join(__dirname, "../assets/tray-win.png"));
  console.log("icons rendered");
  } catch (e) {
    console.error(e);
  }
  app.quit();
});
