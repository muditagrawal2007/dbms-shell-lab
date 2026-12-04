#!/usr/bin/env node
/* Run every MongoDB reference solution through the mongosh engine and compare
   the printed output with the sample output recorded in the question bank. */
'use strict';
const fs = require('fs');
const path = require('path');
const M = require(path.join(__dirname, '..', 'engine.js'));

const bankSrc = fs.readFileSync(path.join(__dirname, '..', 'bank.js'), 'utf8');
const BANK = eval(bankSrc.replace(/^[\s\S]*?const BANK = /, '').replace(/;\s*$/, ''));

const strip = html => String(html || '').replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

let pass = 0, fail = 0;
const failures = [];
for (const q of BANK){
  if (q.kind !== 'MongoDB') continue;
  let res, err = null;
  try {
    M.seedState(q.collections || {});
    res = M.execute(q.solution);
  } catch (e){ err = e; }
  if (err){ fail++; failures.push({ id: q.id, why: 'ERROR: ' + err.message }); continue; }
  if (res.err){ fail++; failures.push({ id: q.id, why: 'ERROR: ' + res.err.message }); continue; }
  const got = strip(res.html).trim();
  const want = String(q.sample_out || '').trim();
  if (got === want){ pass++; continue; }
  fail++;
  failures.push({ id: q.id, why: 'output differs', got, want });
}

console.log(`MongoDB: ${pass} passed, ${fail} failed`);
for (const f of failures){
  console.log(`  FAIL ${f.id}: ${f.why}`);
  if (f.got !== undefined){
    console.log('    --- got ---\n' + f.got.split('\n').map(l => '    ' + l).join('\n'));
    console.log('    --- want ---\n' + f.want.split('\n').map(l => '    ' + l).join('\n'));
  }
}
process.exit(fail ? 1 : 0);
