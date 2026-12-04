#!/usr/bin/env node
/* Cross-check every answer in the lab against the Newton School platform's own
   expected outputs (the assignment API's "output" field). */
'use strict';
const fs = require('fs');
const path = require('path');
const SQL = require(path.join(__dirname, '..', 'sqlengine.js'));
const M = require(path.join(__dirname, '..', 'engine.js'));

const NS = process.argv[2] || '/tmp/opencode/ns_assignment.json';
const ns = JSON.parse(fs.readFileSync(NS, 'utf8'));
const qs = ns.assignment.assignment_questions;

const bankSrc = fs.readFileSync(path.join(__dirname, '..', 'bank.js'), 'utf8');
const BANK = eval(bankSrc.replace(/^[\s\S]*?const BANK = /, '').replace(/;\s*$/, ''));
const goldSrc = fs.readFileSync(path.join(__dirname, '..', 'golden.js'), 'utf8');
const GOLDEN = eval(goldSrc.replace(/^[\s\S]*?const GOLDEN = /, 'globalThis.GOLDEN = ').replace(/;\s*$/, ''));

const stripTags = s => String(s || '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/* ---- psql style table parsing ---- */
const cellsOf = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
const isSep = l => /^[-+|\s]+$/.test(l.trim()) && l.trim().indexOf('-') >= 0;
function parseTable(text){
  const lines = text.split('\n').filter(l => l.trim());
  for (let i = 0; i < lines.length; i++){
    const l = lines[i];
    if (!l.includes('|') || isSep(l)) continue;
    const cols = cellsOf(l);
    const nxt = lines[i+1] || '';
    if (!(isSep(nxt) || nxt.includes('|'))) continue;
    const rows = [];
    for (let j = i+1; j < lines.length; j++){
      const s = lines[j].trim();
      if (!s) continue;
      if (isSep(s)) continue;
      if (!s.includes('|')) break;
      const c = cellsOf(s);
      if (c.length !== cols.length) break;
      rows.push(c);
    }
    if (rows.length) return { cols, rows };
  }
  return null;
}
const numOf = s => {
  if (s === '' || s === 'NULL') return null;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d*\.\d+$/.test(s)) return parseFloat(s);
  return s;
};
function sameCells(a, b){
  const x = numOf(a), y = numOf(b);
  if (typeof x === 'number' && typeof y === 'number') return Math.abs(x - y) < 1e-6;
  if ((x === null) !== (y === null)) return false;
  return x === null || String(x) === String(y);
}
/* deep compare of two document structures */
function sameDoc(a, b, path){
  if (a === null || b === null) return a === b;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object'){
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (!sameDoc(a[k], b[k], path + '.' + k)) return false;
    return true;
  }
  return a === b;
}

let ok = 0, bad = 0, skipped = [];
for (const q of qs){
  const title = q.question_title;
  const b = BANK.find(x => x.title === title);
  if (!b){ skipped.push(title + ' (not in the bank)'); continue; }
  const g = GOLDEN[b.id];
  const nsOut = stripTags(q.output).trim();

  if (b.kind === 'SQL'){
    const ns = parseTable(nsOut);
    if (!ns){ skipped.push(title + ' (no table in the platform output)'); continue; }
    if (ns.cols.join('|') !== g.cols.join('|')){
      bad++; console.log('COLUMNS differ:', title, '\n  platform:', ns.cols, '\n  lab      :', g.cols); continue;
    }
    if (ns.rows.length !== g.rows.length){
      bad++; console.log('ROW COUNT differs:', title, ns.rows.length, 'vs', g.rows.length); continue;
    }
    let diff = null;
    for (let r = 0; r < g.rows.length && !diff; r++)
      for (let c = 0; c < g.cols.length && !diff; c++){
        let gv = g.rows[r][c] === null ? '' : String(g.rows[r][c]);
        if (/^\d{4}-\d{2}-\d{2}T/.test(gv)) gv = gv.slice(0, 10);
        if (!sameCells(ns.rows[r][c], gv))
          diff = `row ${r+1} column ${g.cols[c]}: platform "${ns.rows[r][c]}" vs lab "${gv}"`;
      }
    if (diff){ bad++; console.log('ROWS differ:', title, '|', diff); continue; }
    ok++;
  } else {
    let docs = null;
    try { docs = JSON.parse(nsOut); } catch(e){ skipped.push(title + ' (platform output is not json)'); continue; }
    /* run the reference answer again and take the documents it prints */
    M.seedState(b.collections || {});
    const res = M.execute(b.solution);
    if (res.err){ bad++; console.log('ERROR:', title, res.err.message); continue; }
    const mine = res.value && res.value.docs ? res.value.docs() : null;
    if (!mine){ skipped.push(title + ' (no documents)'); continue; }
    if (!Array.isArray(docs)) docs = [docs];
    if (mine.length !== docs.length){ bad++; console.log('COUNT differs:', title, mine.length, docs.length); continue; }
    let diff = null;
    for (let i = 0; i < mine.length && !diff; i++)
      if (!sameDoc(mine[i], docs[i], '')) diff = `document ${i+1}: ${JSON.stringify(mine[i])} vs ${JSON.stringify(docs[i])}`;
    if (diff){ bad++; console.log('DOCS differ:', title, '|', diff); continue; }
    ok++;
  }
}
console.log(`\ncross-check against the platform: ${ok} identical, ${bad} different, ${skipped.length} skipped`);
for (const s of skipped) console.log('  skipped:', s);
