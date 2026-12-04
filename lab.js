/* ============================================================
   DBMS Shell Lab — UI
   A SQL shell (PostgreSQL flavour) and a mongosh, side by side
   with the question, the sample data and the expected answer.
   ============================================================ */
(function (){
'use strict';

const $ = id => document.getElementById(id);
const h = s => String(s === null || s === undefined ? '' : s)
  .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

/* ---------------- chapters (one per study-plan day) ---------------- */
const DAY_TITLES = {
  1:'Joins, subqueries &amp; aggregation',      2:'Aggregation, CASE &amp; grouping',
  3:'Subqueries &amp; window functions',         4:'HAVING, EXISTS &amp; data quality',
  5:'CTEs, views &amp; rolling windows',         6:'String tools &amp; moving averages',
  7:'Date arithmetic &amp; streaks',             8:'Self joins &amp; set operations',
  9:'Set operations &amp; rankings',             10:'Transactions &amp; retention maths',
  11:'Correlated subqueries &amp; loyalty',      12:'Self joins &amp; growth over time',
  13:'Conditional aggregation &amp; hierarchies',14:'Recursive patterns &amp; referral maths'
};
const CHAPTERS = (() => {
  const days = [...new Set(BANK.map(q => q.day))].sort((a, b) => a - b);
  return days.map(d => {
    const tasks = BANK.filter(q => q.day === d);
    return {
      id: 'day-' + d, num: d, title: 'Day ' + d, story: DAY_TITLES[d] || 'Mixed SQL &amp; MongoDB practice',
      tasks, key: 'dbms-lab-day-' + d
    };
  });
})();
const flat = [];
CHAPTERS.forEach(c => c.tasks.forEach(t => flat.push(t)));

/* ---------------- state ---------------- */
let idx = 0;                       // index into `flat`
let done = new Set();              // indices of solved questions
let revealed = false;
let status = null;                 // {kind:'ok'|'err'|'hint', html}
let cmdHist = [], hPos = 0;
let dataView = null;               // which table / collection the data panel shows
let stepsOpen = false;              // whether the "think it through" panel is open
let db = null;                     // live SQL database for the current question
let mongoState = null;             // live MongoDB state for the current question
let stepState = {};                // answered steps per question

const KEY = 'dbms-lab-progress-v1';
function save(){
  try { localStorage.setItem(KEY, JSON.stringify({ idx, done:[...done] })); } catch(_){}
}
function load(){
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s){ idx = Math.min(Math.max(0, s.idx|0), flat.length-1); done = new Set(s.done || []); }
  } catch(_){}
}

/* ---------------- helpers ---------------- */
const Q = () => flat[idx];
const isSql = q => q.kind === 'SQL';
const goldenOf = q => GOLDEN[q.id] || null;
const numEq = (a, b) => {
  const an = a instanceof Number ? Number(a) : a;
  const bn = b instanceof Number ? Number(b) : b;
  if (typeof an === 'number' && typeof bn === 'number') return Math.abs(an - bn) < 1e-6;
  if (an instanceof Date) return an.toISOString() === (bn instanceof Date ? bn.toISOString() : String(bn));
  if (bn instanceof Date) return String(an) === bn.toISOString();
  return String(an) === String(bn);
};
const cellText = v => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0,10);
  if (v instanceof Number) return SQL.fmtNum(v);
  if (typeof v === 'number') return SQL.fmtNum(v);
  return String(v);
};

/* ---------------- dataset handling ---------------- */
function seedQuestion(q){
  dataView = null;
  stepState = {};
  if (isSql(q)){
    db = SQL.createDb(q.tables || {});
    mongoState = null;
  } else {
    db = null;
    mongoState = window.seedState(q.collections || {}, 'shop');
  }
}
function sqlStateSig(d){
  const parts = [];
  for (const name of Object.keys(d.tables).sort()){
    const tb = d.tables[name];
    parts.push(name + '|' + tb.cols.map(c => c.name).join(','));
    parts.push(JSON.stringify(tb.rows.map(r => tb.cols.map(c => {
      const v = r[c.name];
      return v instanceof Date ? v.toISOString() : v;
    }))));
  }
  return parts.join('\n');
}
const mongoStateSig = () => window.stateSignature();
function datasetCode(q){
  if (isSql(q)){
    const out = [];
    for (const name in q.tables){
      const t = q.tables[name];
      const cols = t.cols.map((c, i) => `${c} ${sqlTypeName(t.types[i])}`).join(', ');
      out.push(`CREATE TABLE ${name} (\n  ${cols}\n);`);
      const rows = t.rows.map(r => '  (' + t.cols.map((c, i) => sqlLiteral(r[i])).join(', ') + ')').join(',\n');
      out.push(`INSERT INTO ${name} VALUES\n${rows};`);
    }
    return out.join('\n\n');
  }
  const out = [];
  for (const name in q.collections){
    out.push(`db.${name}.insertMany(${JSON.stringify(q.collections[name], null, 2)});`);
  }
  return out.join('\n\n');
}
const sqlTypeName = t => t === 'int' ? 'INT' : t === 'num' ? 'NUMERIC' : t === 'date' ? 'DATE' : t === 'time' ? 'TIME' : 'TEXT';
function sqlLiteral(v){
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (v instanceof Date) return `'${v.toISOString().slice(0,10)}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

/* ---------------- shell ---------------- */
const out = $('out'), cmd = $('cmd');
function line(html, cls){ const d = document.createElement('div'); d.className = 'l' + (cls ? ' '+cls : ''); d.innerHTML = html; out.appendChild(d); out.scrollTop = out.scrollHeight; }
function setPrompt(){
  const q = Q();
  $('prompt').textContent = isSql(q) ? 'dbms=#' : 'db>';
  $('shTitle').textContent = isSql(q) ? 'PSQL' : 'MONGOSH';
  $('conn').textContent = isSql(q) ? 'dbms · local' : 'shop · local';
}
function banner(){
  const q = Q();
  line(isSql(q)
    ? 'PostgreSQL 16.2 (dbms-lab) · sample data loaded for <b>' + h(q.id) + '</b>'
    : 'Using Mongosh: 2.3.8 · <b>shop</b> · sample data loaded for ' + h(q.id), 'dim');
  line('', 'dim');
}
function runSql(src){
  const text = src.trim();
  if (!text) return null;
  const stmts = splitSql(text);
  let last = null, err = null;
  for (const s of stmts){
    let res;
    try { res = SQL.run(db, s); }
    catch(e){ err = e; break; }
    const r = res[res.length-1];
    last = r;
    if (r.type === 'select'){
      const cols = r.cols.map(c => ({ name: c.name }));
      line(h(SQL.renderTable(cols, r.rows)));
    } else line(h(psqlTag(r)), 'dim');
  }
  return { last, err };
}
function psqlTag(r){
  switch (r.type){
    case 'insert': return `INSERT 0 ${r.count}`;
    case 'update': return `UPDATE ${r.count}`;
    case 'delete': return `DELETE ${r.count}`;
    case 'createView': return 'CREATE VIEW';
    case 'alterAdd': return 'ALTER TABLE';
    case 'begin': return 'BEGIN';
    case 'commit': return 'COMMIT';
    case 'rollback': return 'ROLLBACK';
    case 'savepoint': return 'SAVEPOINT';
    case 'rollbackTo': return 'ROLLBACK';
    default: return r.type.toUpperCase();
  }
}
function splitSql(text){
  const parts = []; let depth = 0, cur = '', inStr = false;
  for (let i = 0; i < text.length; i++){
    const c = text[i];
    if (inStr){ cur += c; if (c === "'"){ if (text[i+1] === "'"){ cur += text[++i]; } else inStr = false; } continue; }
    if (c === "'"){ inStr = true; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ';' && depth === 0){ parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts.map(s => s.trim()).filter(Boolean);
}
function runMongo(src){
  const text = src.trim();
  if (!text) return null;
  const res = window.execute(text);
  if (res.err) return { err: res.err };
  if (res.html) line(res.html);
  return { out: res.html };
}

/* ---------------- checking ---------------- */
function judge(){
  const q = Q(), g = goldenOf(q);
  if (!g) return null;
  if (isSql(q)){
    if (!g.mutates) return null;
    const now = sqlStateSig(db), want = g.state;
    if (now === want) return { ok:true, kind:'ok', html:'<strong>✓ Correct.</strong> The tables now hold exactly the data the answer produces.' };
    return { ok:false, kind:'hint', html:'The tables are not in the state the answer produces yet. ' + stateDiff(now, want) };
  }
  if (!g.mutates) return null;
  const now = mongoStateSig(window.currentState()), want = g.state;
  if (now === want) return { ok:true, kind:'ok', html:'<strong>✓ Correct.</strong> The collections now hold exactly the data the answer produces.' };
  return { ok:false, kind:'hint', html:'The collections are not in the state the answer produces yet.' };
}
function stateDiff(now, want){
  const a = now.split('\n'), b = want.split('\n');
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if (a[i] !== b[i]) return 'First difference: expected <code>' + h((b[i]||'').slice(0,120)) + '</code>.';
  return '';
}
/* compare what the learner just printed with the expected answer */
function judgeOutput(sqlLast, mongoOut){
  const q = Q(), g = goldenOf(q);
  if (!g) return null;
  if (isSql(q)){
    if (!sqlLast || sqlLast.type !== 'select'){
      return { ok:false, kind:'hint', html:'Run the <code>SELECT</code> that returns the answer — the lab compares the rows you print with the expected ones.' };
    }
    const gotCols = sqlLast.cols.map(c => c.name);
    if (gotCols.join('|') !== g.cols.join('|'))
      return { ok:false, kind:'hint', html:'Your query returned the columns <code>' + h(gotCols.join(', ')) + '</code>. The answer returns <code>' + h(g.cols.join(', ')) + '</code>.' };
    if (sqlLast.rows.length !== g.rows.length)
      return { ok:false, kind:'hint', html:`Your query returned <strong>${sqlLast.rows.length}</strong> row${sqlLast.rows.length===1?'':'s'}; the answer returns <strong>${g.rows.length}</strong>.` };
    for (let r = 0; r < g.rows.length; r++)
      for (let c = 0; c < g.cols.length; c++)
        if (!numEq(sqlLast.rows[r][c], g.rows[r][c]))
          return { ok:false, kind:'hint', html:`Row ${r+1}, column <code>${h(g.cols[c])}</code>: you got <code>${h(cellText(sqlLast.rows[r][c]))}</code>, the answer gives <code>${h(cellText(g.rows[r][c]))}</code>.` };
    const st = judge();
    if (st && !st.ok) return st;
    return { ok:true, kind:'ok', html:'<strong>✓ Correct.</strong> Your query returns exactly the rows the answer does.' };
  }
  const got = String(mongoOut || '').trim();
  const want = String(g.out || '').trim();
  if (got !== want){
    return { ok:false, kind:'hint', html:'That is not the output the answer produces. Compare your result with the expected output below.' };
  }
  const st = judge();
  if (st && !st.ok) return st;
  return { ok:true, kind:'ok', html:'<strong>✓ Correct.</strong> Your command returns exactly the documents the answer does.' };
}

/* ---------------- outline ---------------- */
let closed = new Set(), sideOff = false;
const OKEY = 'dbms-lab-outline';
try { const o = JSON.parse(localStorage.getItem(OKEY) || 'null'); if (o){ closed = new Set(o.closed || []); sideOff = !!o.sideOff; } } catch(_){}
function saveOutline(){ try { localStorage.setItem(OKEY, JSON.stringify({ closed:[...closed], sideOff })); } catch(_){} }
const CHEV = '<svg class="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function renderOutline(){
  const curDay = Q().day;
  const html = CHAPTERS.map(c => {
    const shut = closed.has(c.id);
    const n = c.tasks.filter(t => done.has(flat.indexOf(t))).length;
    const head = `<span class="chap-num">${c.num}</span><span class="chap-title">${h(c.title)}<small>${c.story}</small></span><span class="chap-count">${n}/${c.tasks.length}</span>`;
    const topics = ['SQL','MongoDB'].map(kind => {
      const items = c.tasks.filter(t => t.kind === kind);
      if (!items.length) return '';
      const key = c.id + ':' + kind;
      const tshut = closed.has(key);
      const dn = items.filter(t => done.has(flat.indexOf(t))).length;
      const rows = items.map(t => {
        const i = flat.indexOf(t);
        const cls = `qi${done.has(i)?' done':''}${i===idx?' cur':''}`;
        return `<button type="button" class="${cls}" data-i="${i}"${i===idx?' aria-current="step"':''}><span class="st">${done.has(i)?'✓':i+1}</span><span>${h(t.title.replace(/^\[Day \d+\]\s*/, ''))}</span></button>`;
      }).join('');
      return `<button type="button" class="topic${tshut?' shut':''}" data-tog="${key}" aria-expanded="${!tshut}">${CHEV}<span class="tn">${kind}</span><span class="tc">${dn}/${items.length}</span></button><div class="items"${tshut?' hidden':''}>${rows}</div>`;
    }).join('');
    return `<section class="chap${c.num===curDay?' on':''}${shut?' shut':''}"><button type="button" class="chap-head" data-tog="${c.id}" aria-expanded="${!shut}">${head}${CHEV}</button><div class="topics"${shut?' hidden':''}>${topics}</div></section>`;
  }).join('');
  $('outline').innerHTML = `<div class="ol-bar"><span class="ol-label">Study plan</span><button type="button" class="ol-act" data-all="open">Expand</button><button type="button" class="ol-act" data-all="close">Collapse</button><button type="button" class="ol-hide" id="olHide" title="Hide outline">«</button></div>${html}`;
  $('progText').textContent = `Day ${Q().day} · ${done.size} of ${flat.length} complete`;
  $('progBar').style.width = (100*done.size/flat.length) + '%';
}

/* ---------------- question panel ---------------- */
function renderQ(){
  const q = Q(), g = goldenOf(q);
  const box = $('q');
  const keepScroll = box.scrollTop;
  const okText = isSql(q) ? 'Your query returns exactly the rows the answer does.'
                           : 'Your command returns exactly the documents the answer does.';
  let st;
  if (status && status.kind === 'ok') st = `<div class="status ok">${status.html}</div>`;
  else if (done.has(idx)) st = `<div class="status ok"><strong>✓ Correct.</strong> ${okText}</div>`;
  else if (status) st = `<div class="status ${status.kind || (status.ok ? 'ok' : 'hint')}">${status.html}</div>`;
  else st = `<div class="status wait">Type your answer in the shell and press Enter.</div>`;

  /* when the answer is not right yet, put the expected output right under the
     verdict so it can be compared straight away */
  const showExpected = g && g.out && !done.has(idx) && status && status.kind !== 'ok';
  const expectHtml = showExpected ? `<details class="expect" open>
      <summary>Expected output — check your result against this</summary>
      <div class="codebox"><pre>${h(g.out)}</pre></div>
    </details>` : '';

  box.innerHTML = `
    <div class="qhead"><span class="tag">${isSql(q) ? 'PostgreSQL' : 'MongoDB'}</span>
      <span class="qn">Day ${q.day} · Question ${idx+1} of ${flat.length} · ${q.diff} · ${q.minutes} min${q.marks ? ' · ' + q.marks + ' marks' : ''}</span></div>
    <h1>${h(q.title.replace(/^\[Day \d+\]\s*/, ''))}</h1>
    ${q.topics && q.topics.length ? `<div class="chips">${q.topics.map(t => `<span class="chip">${h(t)}</span>`).join('')}</div>` : ''}
    ${q.intro ? `<div class="story">${q.intro}</div>` : ''}
    ${q.tasks ? `<div class="tasks">${q.tasks}</div>` : ''}
    ${starterHtml(q)}
    ${stepsHtml(q)}
    ${st}
    ${expectHtml}
    <div class="btnrow">
      <button class="btn${done.has(idx)?'':' primary'}" id="rev" type="button">${revealed ? 'Hide answer' : 'Show answer'}</button>
      <button class="btn" id="rst" type="button" title="Load the sample data again and clear the shell">↺ Reset to this question</button>
    </div>
    ${revealed ? revealHtml(q, g) : ''}`;
  $('rev').onclick = () => { revealed = !revealed; renderQ(); };
  const ls = $('loadStarter');
  if (ls) ls.onclick = () => { cmd.value = q.starter; cmd.focus(); cmd.scrollIntoView({ block:'nearest' }); };
  $('rst').onclick = () => { goTo(idx, true); };
  box.querySelectorAll('[data-opt]').forEach(b => b.onclick = () => pickStep(q, b));
  box.querySelectorAll('.copy').forEach(b => b.onclick = () => copyText(b.dataset.txt, b));
  const det = box.querySelector('details.steps');
  if (det){
    det.open = stepsOpen;
    det.addEventListener('toggle', () => { stepsOpen = det.open; });
  }
  box.scrollTop = keepScroll;
}
/* the questions that ship an AI-written, still-wrong query */
function starterHtml(q){
  if (!q.starter) return '';
  return `<div class="starter">
    <div class="shead"><b>AI-generated code</b><span>it runs, but the result is wrong — debug it</span></div>
    <div class="codebox"><pre>${h(q.starter)}</pre><button type="button" class="copy" data-txt="${h(q.starter)}">Copy</button></div>
    <div class="srow"><button type="button" class="mini" id="loadStarter">Load into the shell</button>
      ${q.starter_out ? `<details class="sout"><summary>What it prints right now</summary><pre>${h(q.starter_out)}</pre></details>` : ''}
    </div>
  </div>`;
}
function stepsHtml(q){
  if (!q.steps || !q.steps.length) return '';
  return `<details class="steps">
    <summary>Think it through first — ${q.steps.length} step${q.steps.length===1?'':'s'}</summary>
    <ol>${q.steps.map((s, i) => stepHtml(q, s, i)).join('')}</ol>
  </details>`;
}
function stepHtml(q, s, i){
  const picked = stepState[q.id + ':' + i];
  const opts = s.o.map((o, j) => {
    let cls = 'opt';
    if (picked !== undefined){
      if (j === s.k) cls += ' right';
      else if (j === picked) cls += ' wrong';
      else cls += ' dim';
    }
    return `<button type="button" class="${cls}" data-opt="${i}:${j}"${picked!==undefined?' disabled':''}><span class="lt">${String.fromCharCode(65+j)}</span><span class="ot">${h(o)}</span></button>`;
  }).join('');
  const fb = picked === undefined ? '' : `<div class="fb${picked===s.k?' good':' bad'}">${h(s.a)}${s.c ? ` <code>${h(s.c)}</code>` : ''}</div>`;
  return `<li class="step"><div class="sn">Step ${i+1}</div><h3>${h(s.t)}</h3><p class="sq">${h(s.q)}</p><div class="opts">${opts}</div>${fb}</li>`;
}
function pickStep(q, b){
  const [i, j] = b.dataset.opt.split(':').map(Number);
  const key = q.id + ':' + i;
  if (stepState[key] !== undefined) return;
  stepState[key] = j;
  stepsOpen = true;
  renderQ();
  const step = $('q').querySelector('[data-opt="' + i + ':' + j + '"]');
  if (step && step.scrollIntoView) step.scrollIntoView({ block:'nearest' });
}
function revealHtml(q, g){
  const steps = (q.steps || []).map(s => `<li><b>${h(s.t)}</b> — ${h(s.a)}${s.c ? ` <code>${h(s.c)}</code>` : ''}</li>`).join('');
  return `<div class="reveal">
    <div class="codebox"><pre>${h(q.solution)}</pre><button type="button" class="copy" data-txt="${h(q.solution)}">Copy</button></div>
    ${q.traps ? `<div class="trap"><b>Watch out:</b> ${h(q.traps)}</div>` : ''}
    ${steps ? `<div class="stepsout"><b>How to think about it</b><ol>${steps}</ol></div>` : ''}
    ${g && g.out ? `<div class="expected"><span>Expected output</span><div class="codebox"><pre>${h(g.out)}</pre></div></div>` : ''}
  </div>`;
}
function copyText(text, btn){
  const done = () => { const t = btn.textContent; btn.textContent = 'Copied'; btn.classList.add('ok'); setTimeout(() => { btn.textContent = t; btn.classList.remove('ok'); }, 1200); };
  if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => {});
  else done();
}

/* ---------------- data panel ---------------- */
function renderData(){
  const q = Q();
  const dbody = $('dbody'), chips = $('dchips');
  if (isSql(q)){
    const names = Object.keys(db.tables);
    if (dataView !== 'all' && !names.includes(dataView)) dataView = names[0] || null;
    $('dcrumb').textContent = 'dbms' + (dataView === 'all' ? ' › all tables' : dataView ? ' › ' + dataView : '');
    chips.innerHTML = `<button type="button" class="chip${dataView==='all'?' on':''}" data-c="all">database · ${names.length}</button>` +
      names.map(n => `<button type="button" class="chip${n===dataView?' on':''}" data-c="${h(n)}">${h(n)} · ${db.tables[n].rows.length}</button>`).join('');
    if (dataView === 'all'){
      dbody.innerHTML = names.map(n => {
        const tb = db.tables[n];
        const cols = tb.cols.map(c => c.name);
        return `<div class="dblock"><div class="dtitle">${h(n)} <span>${tb.rows.length} rows</span></div>
          <table><tr>${cols.map(c => `<th>${h(c)}</th>`).join('')}</tr>${
          tb.rows.map(r => `<tr>${cols.map(c => `<td>${h(cellText(r[c]))}</td>`).join('')}</tr>`).join('')}</table></div>`;
      }).join('');
      return;
    }
    if (!dataView){ dbody.innerHTML = '<div class="empty">No tables in this question.</div>'; return; }
    const tb = db.tables[dataView];
    const cols = tb.cols.map(c => c.name);
    dbody.innerHTML = `<table><tr>${cols.map(c => `<th>${h(c)}</th>`).join('')}</tr>${
      tb.rows.map(r => `<tr>${cols.map(c => `<td>${h(cellText(r[c]))}</td>`).join('')}</tr>`).join('')}</table>`;
  } else {
    const st = window.currentState();
    const dbn = Object.keys(st.dbs)[0] || 'shop';
    const names = Object.keys(st.dbs[dbn] ? st.dbs[dbn].colls : {});
    if (dataView !== 'all' && !names.includes(dataView)) dataView = names[0] || null;
    $('dcrumb').textContent = dbn + (dataView === 'all' ? ' › all collections' : dataView ? ' › ' + dataView : '');
    chips.innerHTML = `<button type="button" class="chip${dataView==='all'?' on':''}" data-c="all">database · ${names.length}</button>` +
      names.map(n => `<button type="button" class="chip${n===dataView?' on':''}" data-c="${h(n)}">${h(n)} · ${st.dbs[dbn].colls[n].docs.length}</button>`).join('');
    if (dataView === 'all'){
      dbody.innerHTML = names.map(n => {
        const docs = st.dbs[dbn].colls[n].docs;
        return `<div class="dblock"><div class="dtitle">${h(n)} <span>${docs.length} documents</span></div>${
          docs.map(d => `<pre class="pdoc">${h(JSON.stringify(d, null, 1))}</pre>`).join('')}</div>`;
      }).join('');
      return;
    }
    if (!dataView){ dbody.innerHTML = '<div class="empty">No collections in this question.</div>'; return; }
    const docs = st.dbs[dbn].colls[dataView].docs;
    dbody.innerHTML = docs.map(d => `<pre class="pdoc">${h(JSON.stringify(d, null, 1))}</pre>`).join('');
  }
}

/* ---------------- navigation ---------------- */
function goTo(i, rebuild){
  idx = Math.min(Math.max(0, i), flat.length-1);
  revealed = false; status = null;
  seedQuestion(Q());
  stepsOpen = false;
  cmd.value = Q().starter || '';
  out.innerHTML = '';
  banner();
  line(`── Question ${idx+1} · ${Q().id} ──`, 'sep');
  try { history.replaceState(null, '', '#q' + (idx+1)); } catch(_){}
  save(); renderAll();
  cmd.focus();
}
function renderNav(){
  $('prev').disabled = idx === 0;
  const nx = $('next');
  nx.textContent = idx === flat.length-1 ? 'Finish ✓' : 'Next →';
  nx.disabled = false;
  nx.classList.toggle('go', done.has(idx));
  const q = Q();
  $('crumb').textContent = `Day ${q.day} › ${q.kind} › Q${idx+1}`;
}
function renderAll(){ renderOutline(); renderQ(); renderNav(); renderData(); setPrompt(); }

/* ---------------- events ---------------- */
function submit(){
  const src = cmd.value;
  if (!src.trim()) return;
  cmdHist.push(src); hPos = cmdHist.length;
  cmd.value = '';
  const q = Q();
  line(`<span class="pr">${h(isSql(q) ? 'dbms=#' : 'db>')}</span> ${h(src)}`);
  let res;
  if (isSql(q)){
    res = runSql(src);
    if (res && res.err){
      line(`<span class="er">ERROR: ${h(res.err.message)}</span>`);
      status = { kind:'err', html:`<strong>That did not run.</strong> ${h(res.err.message)}` };
      renderQ(); return;
    }
    if (res && res.last){
      const j = judgeOutput(res.last, null);
      if (j){ status = j; if (j.ok) done.add(idx); save(); }
    }
  } else {
    res = runMongo(src);
    if (res && res.err){
      line(`<span class="er">${h(res.err.name || 'Error')}: ${h(res.err.message)}</span>`);
      status = { kind:'err', html:`<strong>That did not run.</strong> ${h(res.err.message)}` };
      renderQ(); return;
    }
    const j = judgeOutput(null, res ? res.out : '');
    if (j){ status = j; if (j.ok) done.add(idx); save(); }
  }
  renderOutline(); renderQ(); renderData(); renderNav();
}
cmd.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); submit(); return; }
  if (e.key === 'ArrowUp'){ e.preventDefault(); if (hPos > 0){ hPos--; cmd.value = cmdHist[hPos] || ''; } return; }
  if (e.key === 'ArrowDown'){ e.preventDefault(); if (hPos < cmdHist.length-1){ hPos++; cmd.value = cmdHist[hPos] || ''; } else { hPos = cmdHist.length; cmd.value = ''; } return; }
});
cmd.addEventListener('input', () => { cmd.style.height = 'auto'; cmd.style.height = Math.min(cmd.scrollHeight, 160) + 'px'; });

$('clr').onclick = () => { out.innerHTML = ''; banner(); };
$('prev').onclick = () => goTo(idx-1);
$('next').onclick = () => {
  if (idx === flat.length-1){ done.add(idx); save(); renderAll(); return; }
  goTo(idx+1);
};
/* On a wide screen the outline is a sidebar, so the menu button collapses it.
   On a narrow screen it is an off-canvas overlay, so the button slides it in. */
const NARROW = () => window.innerWidth <= 1240;
function outlineOpen(on){
  $('outline').classList.toggle('open', on);
  $('scrim').classList.toggle('on', on);
  $('menu').setAttribute('aria-expanded', on ? 'true' : 'false');
}
function setSide(on){
  sideOff = !on;
  document.body.classList.toggle('side-off', sideOff);
  saveOutline();
}
$('menu').onclick = () => {
  if (NARROW()) outlineOpen(!$('outline').classList.contains('open'));
  else setSide(document.body.classList.contains('side-off'));
};
$('scrim').onclick = () => outlineOpen(false);
$('fs').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); };
window.addEventListener('resize', () => { if (!NARROW()) outlineOpen(false); });
$('dtog').onclick = () => { const d = $('data'); d.classList.toggle('min'); $('dtog').textContent = d.classList.contains('min') ? 'Show' : 'Hide'; };
$('dsBtn').onclick = () => showDataset();
$('outline').addEventListener('click', e => {
  const t = e.target;
  const tog = t.closest('[data-tog]');
  if (tog){
    const key = tog.dataset.tog;
    if (closed.has(key)) closed.delete(key); else closed.add(key);
    saveOutline(); renderOutline(); return;
  }
  const all = t.closest('[data-all]');
  if (all){
    if (all.dataset.all === 'open') closed.clear(); else CHAPTERS.forEach(c => closed.add(c.id));
    saveOutline(); renderOutline(); return;
  }
  if (t.id === 'olHide'){
    if (NARROW()) outlineOpen(false); else setSide(false);
    return;
  }
  const qi = t.closest('[data-i]');
  if (qi){ goTo(+qi.dataset.i); return; }
});
$('dchips').addEventListener('click', e => {
  const chip = e.target.closest('[data-c]');
  if (!chip) return;
  dataView = chip.dataset.c;
  renderData();
});
function showDataset(){
  const q = Q();
  const code = datasetCode(q);
  const wrap = document.createElement('div');
  wrap.className = 'modal';
  wrap.innerHTML = `<div class="modal-card">
    <div class="modal-head"><div><span class="tag">Dataset</span><h2>Sample data for ${h(q.id)}</h2></div>
      <button class="modal-x" type="button" aria-label="Close">×</button></div>
    <p class="modal-note">This is the data the shell starts with. Paste it into your own PostgreSQL or mongosh to try the question there.</p>
    <div class="codebox"><pre>${h(code)}</pre></div>
    <p class="modal-foot">Load it with <code>\\i</code> in psql, or paste it into mongosh.</p>
  </div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.querySelector('.modal-x').onclick = close;
  wrap.onclick = e => { if (e.target === wrap) close(); };
}

/* ---------------- boot ---------------- */
function boot(){
  load();
  document.body.classList.toggle('side-off', sideOff);
  const m = location.hash.match(/^#q(\d+)$/);
  if (m) idx = Math.min(Math.max(0, (+m[1])-1), flat.length-1);
  seedQuestion(Q());
  banner();
  line(`── Question ${idx+1} · ${Q().id} ──`, 'sep');
  renderAll();
  cmd.focus();
}
boot();

/* a small hook so the checks can be exercised from a test page */
window.__lab = { goTo, runSql, runMongo, judgeOutput, judge, seedQuestion, flat, current: () => flat[idx] };

})();
