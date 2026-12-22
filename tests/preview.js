// 手元のブラウザで画面を試すための小さなサーバー。データは終了すると消える。
// 実行: node tests/preview.js → 表示されたURLを開く
const http = require('http');
const { fakeGoogle } = require('./fake-google');
const port = Number(process.argv[2]) || 8791;
const google = fakeGoogle(`http://localhost:${port}/`);
google.state.now = Date.now();
setInterval(() => { google.state.now = Date.now(); }, 1000);

// google.script.run の代わり。呼び出しをこのサーバーへ送る
const bridge = `<script>window.google={script:{get run(){let ok=()=>{},ng=()=>{};const p=new Proxy({},{get:(_,k)=>
k==='withSuccessHandler'?f=>(ok=f,p):k==='withFailureHandler'?f=>(ng=f,p):(...a)=>{fetch('/call',{method:'POST',body:JSON.stringify([k,...a])}).then(r=>r.json()).then(r=>r.error?ng(new Error(r.error)):ok(r.value))}});return p}}}</script>`;

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/call') {
    let body = '';
    for await (const part of req) body += part;
    let out;
    try { const [name, ...args] = JSON.parse(body); out = { value: google.call(name, ...args) }; } catch (e) { out = { error: e.message }; }
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify(out));
  }
  if (url.pathname === '/favicon.ico') { res.statusCode = 204; return res.end(); }
  if (url.pathname !== '/') { res.statusCode = 404; return res.end(); }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(google.page(Object.fromEntries(url.searchParams)).replace('<head>', '<head>' + bridge));
}).listen(port, '127.0.0.1', () => {
  console.log(`http://localhost:${port}/`);
  if (google.env.adminKey_) console.log(`管理ページ: http://localhost:${port}/?admin=${google.env.adminKey_()}`);
});
