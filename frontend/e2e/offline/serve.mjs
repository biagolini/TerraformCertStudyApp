import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.join(import.meta.dirname, 'dist-e2e'); const port = 4311; const now = Date.now();
const types = { '.js':'text/javascript', '.css':'text/css', '.html':'text/html', '.json':'application/json', '.webmanifest':'application/manifest+json', '.png':'image/png', '.svg':'image/svg+xml' };
const q = (n) => ({ id:`q${n}`, packId:'p1', bankId:'b1', title:`Sample question ${n}`, domain:'Domain 1', stem:`Which option is right in sample ${n}?`,
  alternatives:[{letter:'A',text:`Right answer ${n}`,isCorrect:true,comment:'Because.'},{letter:'B',text:`Wrong answer ${n}`,isCorrect:false,comment:'No.'}],
  metadata:{topics:[],relatedServices:[]}, createdAt:now-n, updatedAt:now-n });
const state = { packName:'Sample Certification', writes:[] };
const dataset = () => ({ packs:[{ id:'p1', name:state.packName, code:'SMP-001', provider:'aws', description:'Sample', version:'1', color:'#6c5ce7',
  domains:[{name:'Domain 1',description:'',weight:100,order:1}], examDurationMinutes:60, examTotalQuestions:3, createdAt:now, updatedAt:now }],
  banks:[{id:'b1',packId:'p1',author:'Instructor A',version:'Set 1',createdAt:now,updatedAt:now}], authors:[], questions:[q(1),q(2),q(3)], scripts:[], chats:[], notes:[],
  settings:{activePackId:'p1',interfaceLanguage:'en'}, profile:{name:'Student',headline:'',bio:'',experienceLevel:'intermediate',linkedinUrl:'',githubUrl:'',interests:['aws'],otherInterests:'',tracks:{},studyGoal:'certification'} });
const cors = { 'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Headers':'*', 'Access-Control-Allow-Methods':'*' };
const json = (res, body, status=200) => { res.writeHead(status, { 'Content-Type':'application/json', ...cors }); res.end(JSON.stringify(body)); };
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (p === '/__state') return json(res, state);
  if (p === '/__rename') { state.packName = u.searchParams.get('to'); return json(res, state); }
  if (p === '/__reset') { state.packName='Sample Certification'; state.writes=[]; return json(res, state); }
  if (p === '/snapshot.json') return json(res, dataset());
  if (p.startsWith('/api/')) {
    const ap = p.slice(4);
    if (req.method === 'GET' && ap === '/data') return json(res, { url:`http://localhost:${port}/snapshot.json`, etag:`e-${state.packName}` });
    if (req.method === 'GET' && ap.startsWith('/data/attempts')) return json(res, { attempts: [] });
    if (req.method === 'PUT' || req.method === 'DELETE') { state.writes.push(`${req.method} ${ap}`); req.resume(); return json(res, { ok:true }); }
    return json(res, {}, 404);
  }
  let f = path.join(root, decodeURIComponent(p));
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, 'index.html');
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream', 'Cache-Control':'no-cache' });
  fs.createReadStream(f).pipe(res);
}).listen(port, () => console.log('e2e server', port));
