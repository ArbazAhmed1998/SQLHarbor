// Draws the SQLHarbor app icon (a database cylinder with a pulse line) and writes build/icon.png, icon.ico, icon.icns and resources/icon.png.
// Run: npx electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('node:fs')

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3b82f6"/><stop offset="1" stop-color="#1d4ed8"/></linearGradient></defs>
  <rect x="32" y="32" width="960" height="960" rx="224" fill="url(#g)"/>
  <g fill="none" stroke="#fff" stroke-width="44" stroke-linecap="round" stroke-linejoin="round">
    <ellipse cx="512" cy="300" rx="250" ry="92"/>
    <path d="M262 300v424c0 51 112 92 250 92s250-41 250-92V300"/>
    <path d="M262 512c0 51 112 92 250 92s250-41 250-92"/>
  </g>
  <path d="M150 590h230l70-170 92 300 70-190h60l-30 0h192" fill="none" stroke="#fbbf24" stroke-width="40" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, useContentSize: true })
  await win.loadURL('data:text/html,' + encodeURIComponent(`<style>html,body{margin:0;background:transparent}</style>${svg}`))
  await new Promise((r) => setTimeout(r, 400))
  const img = (await win.webContents.capturePage()).resize({ width: 1024, height: 1024 })
  writeFileSync('build/icon.png', img.toPNG())
  writeFileSync('resources/icon.png', img.resize({ width: 512, height: 512 }).toPNG())
  // Windows .ico and macOS .icns can hold PNG images directly
  const png = (w) => img.resize({ width: w, height: w, quality: 'best' }).toPNG()
  const sizes = [256, 128, 64, 48, 32, 16]
  const imgs = sizes.map(png)
  const head = Buffer.alloc(6 + 16 * sizes.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(sizes.length, 4)
  let offset = head.length
  sizes.forEach((w, i) => {
    const e = 6 + 16 * i
    head[e] = w === 256 ? 0 : w
    head[e + 1] = w === 256 ? 0 : w
    head.writeUInt16LE(1, e + 4)
    head.writeUInt16LE(32, e + 6)
    head.writeUInt32LE(imgs[i].length, e + 8)
    head.writeUInt32LE(offset, e + 12)
    offset += imgs[i].length
  })
  writeFileSync('build/icon.ico', Buffer.concat([head, ...imgs]))
  const chunk = (type, data) => {
    const h = Buffer.alloc(8)
    h.write(type, 0, 'ascii')
    h.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([h, data])
  }
  const parts = [chunk('ic07', png(128)), chunk('ic08', png(256)), chunk('ic09', png(512)), chunk('ic10', png(1024))]
  const icnsHead = Buffer.alloc(8)
  icnsHead.write('icns', 0, 'ascii')
  icnsHead.writeUInt32BE(8 + parts.reduce((n, b) => n + b.length, 0), 4)
  writeFileSync('build/icon.icns', Buffer.concat([icnsHead, ...parts]))
  app.quit()
})
