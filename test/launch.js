'use strict';
// Starts the real app (build/host, or ORCA_EXE for a packaged copy) and attaches Playwright to
// its WebView2 page over the Chrome DevTools Protocol.
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');
const { chromium } = require('playwright-core');

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch({ userData, args = [] }) {
  const exe = process.env.ORCA_EXE || path.join(__dirname, '..', 'build', 'host', 'OrcaPlayer.exe');
  const port = await freePort();
  const proc = spawn(exe, [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`, ...args], {
    env: { ...process.env, ORCA_TEST: '1' }, stdio: 'ignore',
  });
  let exited = false;
  proc.on('exit', () => { exited = true; });

  let browser;
  for (let i = 0; i < 150 && !browser; i += 1) {
    if (exited) throw new Error('OrcaPlayer exited during start-up');
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
    if (!browser) await wait(200);
  }
  if (!browser) throw new Error('Could not attach to OrcaPlayer');
  const context = browser.contexts()[0];
  let page;
  for (let i = 0; i < 150 && !page; i += 1) {
    page = context.pages().find((p) => p.url().includes('/ui/'));
    if (!page) await wait(100);
  }
  if (!page) throw new Error('OrcaPlayer did not open its window');
  if (process.env.ORCA_TRACE) page.on('response', (r) => { if (r.status() >= 400) console.log(`      HTTP ${r.status()} ${decodeURIComponent(r.url()).replace(/t=[0-9a-f]+/, 't=…')}`); });

  return {
    page,
    bounds: () => page.evaluate(() => window.orca.bounds()),
    async close() {
      await page.evaluate(() => window.orca.close()).catch(() => {});
      for (let i = 0; i < 50 && !exited; i += 1) await wait(100);
      if (!exited) proc.kill();
      await browser.close().catch(() => {});
    },
  };
}

module.exports = { launch };
