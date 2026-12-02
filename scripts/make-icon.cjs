// Draws the SQLPulse app icon (a database cylinder with a pulse line) and writes build/icon.png and resources/icon.png.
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
  app.quit()
})
