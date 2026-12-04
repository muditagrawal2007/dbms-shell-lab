#!/usr/bin/env node
/* Run every SQL reference solution through the engine and compare the result
   with the sample output recorded in the question bank. */
'use strict';
const fs = require('fs');
const path = require('path');
const SQL = require(path.join(__dirname, '..', 'sqlengine.js'));

const bankSrc = fs.readFileSync(path.join(__dirname, '..', 'bank.js'), 'utf8');
const BANK = eval(bankSrc.replace(/^[\s\S]*?const BANK = /, '').replace(/;\s*$/, ''));

/* parse the sample output block into {cols, rows} */
function parseSample(s){
  if (!s) return null;
  const raw = s.split('\n').map(l => l.replace(/\s+$/, ''));
  /* find the header row: the first line containing "|" that is followed by a rule of dashes */
  let start = -1;
  for (let i = 0; i < raw.length; i++){
    if (raw[i].includes('|') && i + 1 < raw.length && /^[-+|\s]+$/.test(raw[i+1]) && raw[i+1].includes('-')){ start = i; break; }
  }
  if (start < 0) return null;
  const lines = raw.slice(start);
  const cols = lines[0].split('|').map(c => c.trim());
  const rows = [];
  for (let i = 2; i < lines.length; i++){
    const l = lines[i];
    if (!l.trim()) continue;
    if (/^\(\d+ rows?\)$/.test(l.trim())) break;
    if (!l.includes('|')) break;
    const cells = l.split('|').map(c => c.trim());
    rows.push(cells);
  }
  return { cols, rows };
}
function cellVal(s){
  if (s === '' || s === 'NULL') return null;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d*\.\d+$/.test(s)) return parseFloat(s);
  return s;
}
function sameVal(a, b){
  if (a === null || b === null) return a === b;
  const an = a instanceof Number ? Number(a) : a;
  const bn = b instanceof Number ? Number(b) : b;
  if (typeof an === 'number' && typeof bn === 'number') return Math.abs(an - bn) < 1e-6;
  if (an instanceof Date) return an.toISOString().slice(0,10) === String(bn);
  if (bn instanceof Date) return String(an) === bn.toISOString().slice(0,10);
  return String(an) === String(bn);
}

let pass = 0, fail = 0;
const failures = [];
for (const q of BANK){
  if (q.kind !== 'SQL') continue;
  let db, res, err = null;
  try {
    db = SQL.createDb(q.tables || {});
    res = SQL.run(db, q.solution);
  } catch (e){
    err = e;
  }
  const expected = parseSample(q.sample_out);
  if (err){
    fail++; failures.push({ id: q.id, why: 'ERROR: ' + err.message }); continue;
  }
  /* the answer is the last statement; earlier ones are DDL/DML */
  const last = res[res.length - 1];
  if (!last || last.type !== 'select'){
    fail++; failures.push({ id: q.id, why: 'no select result' }); continue;
  }
  if (!expected){
    fail++; failures.push({ id: q.id, why: 'no sample output' }); continue;
  }
  const gotCols = last.cols.map(c => c.name);
  const colMismatch = gotCols.length !== expected.cols.length || gotCols.some((c, i) => c !== expected.cols[i]);
  if (colMismatch){
    fail++; failures.push({ id: q.id, why: `columns differ: got [${gotCols}] want [${expected.cols}]` }); continue;
  }
  if (last.rows.length !== expected.rows.length){
    fail++; failures.push({ id: q.id, why: `row count ${last.rows.length} != ${expected.rows.length}` }); continue;
  }
  let bad = null;
  for (let r = 0; r < last.rows.length && !bad; r++){
    for (let c = 0; c < gotCols.length; c++){
      const a = last.rows[r][c], b = cellVal(expected.rows[r][c]);
      if (!sameVal(a, b)){ bad = `row ${r} col "${gotCols[c]}": got ${JSON.stringify(a)} want ${JSON.stringify(b)}`; break; }
    }
  }
  if (bad){ fail++; failures.push({ id: q.id, why: bad }); continue; }
  pass++;
}

console.log(`SQL: ${pass} passed, ${fail} failed`);
for (const f of failures) console.log(`  FAIL ${f.id}: ${f.why}`);
process.exit(fail ? 1 : 0);
