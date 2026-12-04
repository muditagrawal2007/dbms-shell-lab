#!/usr/bin/env node
/* Turn the DBMS study-plan question bank into the data file the lab loads.
   Usage: node tools/build_bank.js [source.json] [out.js] */
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = process.argv[2] || '/tmp/opencode/ref/bank.json';
const OUT = process.argv[3] || path.join(__dirname, '..', 'bank.js');

const NULLS = new Set(['NULL', 'null', 'None', '\\N']);

/* ---------------------------------------------------------------- markdown */
const escHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function mdInline(s) {
  let t = escHtml(s);
  t = t.replace(/`([^`]+)`/g, (m, g) => '<code>' + g + '</code>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  t = t.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<i>$1</i>');
  return t;
}

function mdBlock(s) {
  const out = [];
  let buf = [];
  const flush = () => {
    if (buf.length) { out.push('<p>' + mdInline(buf.join(' ')) + '</p>'); buf = []; }
  };
  const lines = s.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*\d+\.\s+/.test(line)) {
      flush();
      const items = [];
      while (i < lines.length &&
             (/^\s*\d+\.\s+/.test(lines[i]) || (items.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*\d+\.\s+/.test(lines[i])))) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, '').trim());
        i++;
      }
      out.push('<ol>' + items.map(x => '<li>' + mdInline(x) + '</li>').join('') + '</ol>');
      continue;
    }
    if (!line.trim()) { flush(); i++; continue; }
    buf.push(line.trim());
    i++;
  }
  flush();
  return out.join('');
}

/* ---------------------------------------------------------------- sql tables */
function parseSqlTable(block) {
  const lines = block.split('\n').filter(l => l.trim());
  const cols = lines[0].split('|').map(c => c.trim());
  const n = cols.length;
  /* The blocks are laid out as " cell | cell | cell ": split on the bar and
     peel off the one space of padding that belongs to the separator. */
  const raw = lines.slice(2).map(l => l.split('|')).map(cells => cells.map((cell, i) => {
    let s = cell;
    if (s.startsWith(' ')) s = s.slice(1);
    if (i < n - 1 && s.endsWith(' ')) s = s.slice(0, -1);
    return s;
  }));
  /* Text columns are padded on the right, numbers on the left. */
  const align = cols.map((c, i) => {
    const vals = raw.map(r => (r[i] === undefined ? '' : r[i])).filter(v => v.trim() !== '');
    if (!vals.length) return 'left';
    const lead = vals.filter(v => /^\s/.test(v)).length;
    const trail = vals.filter(v => /\s$/.test(v)).length;
    if (lead === 0) return 'left';
    if (trail === 0) return 'right';
    return lead >= trail ? 'right' : 'left';
  });
  const rows = [];
  for (const cells of raw) {
    const vals = [];
    for (let c = 0; c < n; c++) {
      const cell = cells[c] === undefined ? '' : cells[c];
      const v = align[c] === 'right' ? cell.replace(/^\s+/, '') : cell.replace(/\s+$/, '');
      if (v === '' || NULLS.has(v)) vals.push(null);
      else if (/^-?\d+$/.test(v)) vals.push(parseInt(v, 10));
      else if (/^-?\d*\.\d+$/.test(v)) vals.push(parseFloat(v));
      else vals.push(v);
    }
    rows.push(vals);
  }
  const types = cols.map((_, c) => {
    const col = rows.map(r => r[c]).filter(v => v !== null);
    if (!col.length) return 'text';
    if (col.every(v => typeof v === 'number' && Number.isInteger(v))) return 'int';
    if (col.every(v => typeof v === 'number')) return 'num';
    if (col.every(v => /^\d{4}-\d{2}-\d{2}$/.test(String(v)))) return 'date';
    if (col.every(v => /^\d{2}:\d{2}:\d{2}$/.test(String(v)))) return 'time';
    return 'text';
  });
  return { cols, types, rows };
}

/* ---------------------------------------------------------------- mongodb docs */
function parseMongoDocs(block) {
  const out = [];
  for (const raw of block.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    // the sample blocks are JavaScript object literals, not strict JSON
    out.push(new Function('return (' + line + ');')());
  }
  return out;
}

/* ---------------------------------------------------------------- build */
function build() {
  const data = JSON.parse(fs.readFileSync(SRC, 'utf8'));
  const out = [];

  /* the platform orders the questions as five SQL then three MongoDB per day */
  let order = null;
  try { order = JSON.parse(fs.readFileSync(path.join(__dirname, 'platform-order.json'), 'utf8')).order; } catch(_){}
  if (order){
    const byTitle = new Map(data.questions.map(q => [q.title, q]));
    const sorted = [];
    for (const o of order){
      const q = byTitle.get(o.title);
      if (q) sorted.push({ q, meta:o });
    }
    data.meta = {};
    sorted.forEach(s => { data.meta[s.q.id] = s.meta; });
    data.questions = sorted.map(s => s.q);
  }
  const re = /\*\*Sample (table|collection): `([^`]+)`\*\*\s*\n\n```(?:text|json)\n([\s\S]*?)```/g;
  for (const q of data.questions) {
    const desc = q.desc;
    const tables = {}, colls = {};
    let pre = '', post = '';
    let m, last = 0;
    while ((m = re.exec(desc))) {
      pre += desc.slice(last, m.index);
      if (m[1] === 'table') tables[m[2]] = parseSqlTable(m[3]);
      else colls[m[2]] = parseMongoDocs(m[3]);
      last = re.lastIndex;
    }
    post = desc.slice(last);

    let tasksHtml = '';
    const tm = post.match(/\*\*Tasks\*\*\s*\n([\s\S]*)$/);
    if (tm) { tasksHtml = mdBlock(tm[1]); post = post.slice(0, tm.index); }

    const item = {
      id: q.id,
      kind: q.kind,
      title: q.title,
      day: q.day,
      diff: q.diff,
      minutes: q.minutes,
      pattern: q.pattern || '',
      keywords: q.keywords || '',
      topics: (data.meta && data.meta[q.id] && data.meta[q.id].topics && data.meta[q.id].topics.length)
        ? data.meta[q.id].topics : (q.topics || []),
      marks: data.meta && data.meta[q.id] ? data.meta[q.id].marks : null,
      intro: mdBlock((pre.trim() + '\n\n' + post.trim()).trim()),
      tasks: tasksHtml,
      sample_out: q.sample_out || '',
      solution: q.solution || '',
      traps: q.traps || '',
      steps: q.steps || [],
      starter: q.starter || '',
      starter_out: q.starter_out || '',
    };
    if (Object.keys(tables).length) item.tables = tables;
    if (Object.keys(colls).length) item.collections = colls;
    out.push(item);
  }

  const js = '/* DBMS Shell Lab - question bank (generated by tools/build_bank.js). Do not edit. */\n' +
             'const BANK = ' + JSON.stringify(out, null, 0) + ';\n';
  fs.writeFileSync(OUT, js);
  console.log(`${out.length} questions -> ${path.normalize(OUT)}`);
}

build();
