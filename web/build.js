// Builds the web version into a folder: the desktop app's two screens (src/ui) plus web/app.js bundled for the browser.
// The feed copies (mirror/) are added separately by web/mirror.js.  usage: node web/build.js <outDir>
'use strict';
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..'), out = path.resolve(process.argv[2] || path.join(root, '_site'));
fs.mkdirSync(out, { recursive: true });

// 1. bundle web/app.js with the collector, swapping Node's fs/path/crypto for the browser stand-ins in web/shims
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
execFileSync(npx, ['--yes', 'esbuild@0.25.0', 'web/app.js', '--bundle', '--format=iife', '--platform=browser', '--target=es2020',
  '--alias:fs=./web/shims/fs.js', '--alias:path=./web/shims/path.js', '--alias:crypto=./web/shims/crypto.js',
  '--legal-comments=none', '--log-level=warning', '--outfile=' + path.join(out, 'ew.js')], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });

// 2. the screens: the same HTML as the desktop app, with the bundle loaded before the page's own script
const icon = '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 32 32%22%3E%3Ccircle cx=%2216%22 cy=%2216%22 r=%2214%22 fill=%22%23e0a030%22/%3E%3Cpath d=%22M16 7v11M16 22v3%22 stroke=%22%230b0e12%22 stroke-width=%224%22 stroke-linecap=%22round%22/%3E%3C/svg%3E">';
const meta = '<meta name="viewport" content="width=device-width, initial-scale=1">';
for (const [src, dst] of [['dashboard.html', 'index.html'], ['settings.html', 'settings.html']]) {
  let html = fs.readFileSync(path.join(root, 'src/ui', src), 'utf8');
  const i = html.indexOf('<script>'); if (i < 0) throw new Error(src + ': no <script> to load the bundle before');
  html = html.slice(0, i) + '<script src="ew.js"></script>\n' + html.slice(i);
  html = html.replace(/<head>/i, m => m + '\n' + meta + '\n' + icon);
  // the desktop pages may not connect anywhere (the app fetches for them); in a browser the page does the fetching itself
  if (!html.includes("connect-src 'none'")) throw new Error(src + ': expected connect-src \'none\' in its security policy');
  html = html.replace("connect-src 'none'", "connect-src 'self' https:");
  fs.writeFileSync(path.join(out, dst), html);
}
fs.writeFileSync(path.join(out, '.nojekyll'), '');
console.log('web version built in', out);
