/* ============================================================
   A small PostgreSQL-flavoured SQL engine that runs in the browser.
   It covers the dialect used by the DBMS placement questions:
   SELECT / INSERT / UPDATE / DELETE / CREATE VIEW / ALTER TABLE,
   joins, subqueries, CTEs, GROUP BY, HAVING, window functions,
   set operations, transactions and the usual scalar functions.
   ============================================================ */
(function (global) {
'use strict';

class SqlError extends Error { constructor(msg){ super(msg); this.name = 'sql'; } }

/* ---------------- values ---------------- */
class Dec extends Number {
  constructor(v, scale){ super(v); this.scale = scale; }
}
class Interval {
  constructor(months, days, ms){ this.months = months||0; this.days = days||0; this.ms = ms||0; }
}
const isNull = v => v === null || v === undefined;
const isNum = v => typeof v === 'number' || v instanceof Number;
const plain = v => v instanceof Number ? Number(v) : v;

function cmpVals(a, b){
  if (isNull(a) && isNull(b)) return 0;
  if (isNull(a)) return 1;
  if (isNull(b)) return -1;
  if (isNum(a) && isNum(b)){ const x = plain(a), y = plain(b); return x < y ? -1 : x > y ? 1 : 0; }
  if (a instanceof Date || b instanceof Date){
    const x = a instanceof Date ? a.getTime() : (typeof a === 'string' ? Date.parse(a+'T00:00:00Z') : a);
    const y = b instanceof Date ? b.getTime() : (typeof b === 'string' ? Date.parse(b+'T00:00:00Z') : b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') return (a?1:0) - (b?1:0);
  const x = String(a), y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
const eqVals = (a,b) => {
  if (isNull(a) || isNull(b)) return isNull(a) && isNull(b);
  if (isNum(a) && isNum(b)) return plain(a) === plain(b);
  let x = a, y = b;
  if (x instanceof Date && !(y instanceof Date)){ const p = parseDate(String(y)); if (p) y = p; }
  else if (y instanceof Date && !(x instanceof Date)){ const p = parseDate(String(x)); if (p) x = p; }
  if (x instanceof Date && y instanceof Date) return x.getTime() === y.getTime();
  return String(x) === String(y);
};
const truthy = v => v === true || (v !== false && !isNull(v) && v !== 0 && v !== 'f' && v !== 'false');

/* ---------------- dates ---------------- */
function parseDate(s){
  if (s instanceof Date) return s;
  if (typeof s !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2]-1, +m[3]));
}
function addInterval(d, iv){
  const t = new Date(d.getTime());
  if (iv.months){
    const day = t.getUTCDate();
    t.setUTCDate(1);
    t.setUTCMonth(t.getUTCMonth() + iv.months);
    const dim = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth()+1, 0)).getUTCDate();
    t.setUTCDate(Math.min(day, dim));
  }
  if (iv.days) t.setUTCDate(t.getUTCDate() + iv.days);
  if (iv.ms) t.setTime(t.getTime() + iv.ms);
  return t;
}
const diffDays = (a, b) => Math.round((a.getTime() - b.getTime()) / 86400000);
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const pad2 = n => String(n).padStart(2,'0');
function toChar(v, fmt){
  if (v instanceof Date){
    const f = fmt || 'YYYY-MM-DD';
    return f.replace(/YYYY/g, v.getUTCFullYear())
            .replace(/MM/g, pad2(v.getUTCMonth()+1))
            .replace(/DD/g, pad2(v.getUTCDate()))
            .replace(/Mon/g, MONTHS[v.getUTCMonth()]);
  }
  return String(v);
}

/* ---------------- decimal-safe rounding ---------------- */
function decRound(v, digits){
  v = plain(v);
  if (typeof v !== 'number' || !isFinite(v)) return v;
  const neg = v < 0, a = Math.abs(v);
  const f = Math.pow(10, digits);
  const scaled = BigInt(Math.round(a * f * 1e6));
  const div = 1000000n;
  let q = scaled / div, r = scaled % div;
  if (r * 2n >= div) q += 1n;
  const s = q.toString().padStart(digits+1, '0');
  const ip = digits ? s.slice(0, s.length-digits) : s;
  const fp = digits ? '.' + s.slice(s.length-digits) : '';
  const out = ip + fp;
  return (neg && Number(out) !== 0 ? '-' : '') + out;
}
function fmtNum(v){
  if (v instanceof Dec) return Number(v).toFixed(v.scale);
  if (typeof v !== 'number' || !isFinite(v)) return String(v);
  if (Number.isInteger(v)) return String(v);
  return String(Number(decRound(v, 10)));
}

/* ============================================================
   Tokenizer
   ============================================================ */
const KEYWORDS = new Set(('select from where group by having order limit offset join left right inner full cross outer on as '+
  'distinct all union intersect except with case when then else end over partition rows range between is not null true false '+
  'and or in like ilike exists asc desc nulls first last insert into values update set delete create view alter table add column '+
  'default begin commit rollback savepoint to cast interval using natural recursive materialized if replace explain truncate '+
  'returning conflict do nothing fetch only filter within grouping cube rollup primary key preceding following unbounded current row for').split(' '));

function tokenize(src){
  const out = []; let i = 0; const n = src.length;
  while (i < n){
    const c = src[i];
    if (/\s/.test(c)){ i++; continue; }
    if (c === '-' && src[i+1] === '-'){ while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i+1] === '*'){ i += 2; while (i < n && !(src[i] === '*' && src[i+1] === '/')) i++; i += 2; continue; }
    if (c === '"'){
      i++; let s = '';
      while (i < n && src[i] !== '"'){ if (src[i] === '\\' && i+1 < n){ s += src[i+1]; i += 2; } else s += src[i++]; }
      i++;
      out.push({ t:'id', v:s, quoted:true }); continue;
    }
    if (c === "'"){
      i++; let s = '';
      while (i < n){
        if (src[i] === "'"){ if (src[i+1] === "'"){ s += "'"; i += 2; continue; } i++; break; }
        s += src[i++];
      }
      out.push({ t:'str', v:s }); continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i+1] || ''))){
      let s = '', isInt = true;
      while (i < n && /[0-9]/.test(src[i])) s += src[i++];
      if (src[i] === '.'){ isInt = false; s += src[i++]; while (i < n && /[0-9]/.test(src[i])) s += src[i++]; }
      if (/[eE]/.test(src[i] || '')){
        isInt = false; s += src[i++];
        if (/[+-]/.test(src[i] || '')) s += src[i++];
        while (i < n && /[0-9]/.test(src[i])) s += src[i++];
      }
      out.push({ t:'num', v:parseFloat(s), isInt }); continue;
    }
    if (/[A-Za-z_]/.test(c)){
      let s = '';
      while (i < n && /[A-Za-z0-9_$]/.test(src[i])) s += src[i++];
      const low = s.toLowerCase();
      if (KEYWORDS.has(low)) out.push({ t:'kw', v:low });
      else out.push({ t:'id', v:low, raw:s });
      continue;
    }
    const two = src.substr(i, 2);
    if (two === '::'){ out.push({ t:'op', v:'::' }); i += 2; continue; }
    if (two === '<=' || two === '>=' || two === '<>' || two === '!=' || two === '||'){
      out.push({ t:'op', v: two === '!=' ? '<>' : two }); i += 2; continue;
    }
    if ('=<>+-*/%(),;.'.includes(c)){ out.push({ t:'op', v:c }); i++; continue; }
    throw new SqlError(`unexpected character "${c}"`);
  }
  out.push({ t:'eof' });
  return out;
}

/* ============================================================
   Parser
   ============================================================ */
const AGGREGATES = new Set(['count','sum','avg','min','max']);
const WINDOW_ONLY = new Set(['row_number','rank','dense_rank','lag','lead','ntile','percent_rank','cume_dist']);

function parse(src){
  const toks = tokenize(src);
  let p = 0, winSeq = 0;
  const peek = (k=0) => toks[p+k];
  const at = (t,v) => { const x = toks[p]; return x.t === t && (v === undefined || x.v === v); };
  const atKw = (...ks) => { const x = toks[p]; return x.t === 'kw' && ks.includes(x.v); };
  const next = () => toks[p++];
  const expect = (t, v) => {
    const x = toks[p];
    if (x.t !== t || (v !== undefined && x.v !== v)) throw new SqlError(`expected ${v || t} but found "${x.v || x.t}"`);
    return toks[p++];
  };
  const eat = (t, v) => { if (at(t,v)) { p++; return true; } return false; };
  const eatKw = (...ks) => { if (atKw(...ks)) { p++; return true; } return false; };

  /* ---- expressions ---- */
  function parseExpr(){ return parseOr(); }
  function parseOr(){
    let l = parseAnd();
    while (atKw('or')){ next(); l = { k:'bin', op:'or', l, r:parseAnd() }; }
    return l;
  }
  function parseAnd(){
    let l = parseNot();
    while (atKw('and')){ next(); l = { k:'bin', op:'and', l, r:parseNot() }; }
    return l;
  }
  function parseNot(){
    if (atKw('not')){ next(); return { k:'un', op:'not', e:parseNot() }; }
    return parseCompare();
  }
  function parseCompare(){
    let l = parseConcat();
    for(;;){
      if (at('op','=') || at('op','<>') || at('op','<') || at('op','<=') || at('op','>') || at('op','>=')){
        const op = next().v; l = { k:'bin', op, l, r:parseConcat() }; continue;
      }
      if (atKw('is')){
        next();
        const not = eatKw('not');
        if (eatKw('null')){ l = { k:'isnull', e:l, not }; continue; }
        if (eatKw('distinct')){ expect('kw','from'); l = { k:'isdistinct', l, r:parseConcat(), not }; continue; }
        if (eatKw('true')){ l = { k:'istrue', e:l, not }; continue; }
        if (eatKw('false')){ l = { k:'isfalse', e:l, not }; continue; }
        throw new SqlError('unsupported IS clause');
      }
      if (atKw('between')){
        next();
        const lo = parseConcat(); expect('kw','and'); const hi = parseConcat();
        l = { k:'between', e:l, lo, hi }; continue;
      }
      if (atKw('in')){
        next(); expect('op','(');
        if (atKw('select') || atKw('with')){
          const sel = parseSelectStatement();
          expect('op',')'); l = { k:'inSub', e:l, sel }; continue;
        }
        const list = [];
        if (!at('op',')')){ list.push(parseExpr()); while (eat('op',',')) list.push(parseExpr()); }
        expect('op',')'); l = { k:'in', e:l, list }; continue;
      }
      if (atKw('like') || atKw('ilike')){
        const ci = next().v === 'ilike';
        const pat = parseConcat();
        l = { k:'like', e:l, pat, ci }; continue;
      }
      break;
    }
    return l;
  }
  function parseConcat(){
    let l = parseAdditive();
    for(;;){
      if (at('op','||')){ next(); l = { k:'bin', op:'||', l, r:parseAdditive() }; continue; }
      break;
    }
    return l;
  }
  function parseAdditive(){
    let l = parseMul();
    for(;;){
      if (at('op','+') || at('op','-')){ const op = next().v; l = { k:'bin', op, l, r:parseMul() }; continue; }
      break;
    }
    return l;
  }
  function parseMul(){
    let l = parseUnary();
    for(;;){
      if (at('op','*') || at('op','/') || at('op','%')){ const op = next().v; l = { k:'bin', op, l, r:parseUnary() }; continue; }
      break;
    }
    return l;
  }
  function parseUnary(){
    if (at('op','-')){ next(); return { k:'un', op:'-', e:parseUnary() }; }
    if (at('op','+')){ next(); return parseUnary(); }
    return parsePostfix();
  }
  function parsePostfix(){
    let e = parsePrimary();
    while (at('op','::')){
      next();
      const t = next();
      e = { k:'cast', e, to:(t.t === 'id' || t.t === 'kw') ? String(t.v).toUpperCase() : 'TEXT' };
    }
    return e;
  }
  function parseWindowSpec(){
    expect('kw','over'); expect('op','(');
    const w = { partitionBy:[], orderBy:[] };
    if (atKw('partition')){ next(); expect('kw','by'); w.partitionBy.push(parseExpr()); while (eat('op',',')) w.partitionBy.push(parseExpr()); }
    if (atKw('order')){ next(); expect('kw','by'); w.orderBy.push(parseOrderItem()); while (eat('op',',')) w.orderBy.push(parseOrderItem()); }
    if (atKw('rows') || atKw('range')){
      const type = next().v;
      w.frame = { type };
      if (eatKw('between')){
        w.frame.start = parseFrameBound();
        expect('kw','and');
        w.frame.end = parseFrameBound();
      } else w.frame.start = parseFrameBound();
    }
    expect('op',')');
    return w;
  }
  function parseFrameBound(){
    if (eatKw('unbounded')){
      if (eatKw('preceding')) return { kind:'unboundedPreceding' };
      expect('kw','following'); return { kind:'unboundedFollowing' };
    }
    if (eatKw('current')){ expect('kw','row'); return { kind:'current' }; }
    const n = expect('num').v;
    if (eatKw('preceding')) return { kind:'nPreceding', n };
    expect('kw','following'); return { kind:'nFollowing', n };
  }
  function parseOrderItem(){
    const e = parseExpr();
    let dir = 'asc', nulls = null;
    if (eatKw('asc')) dir = 'asc';
    else if (atKw('desc')){ next(); dir = 'desc'; }
    if (atKw('nulls')){ next(); if (eatKw('first')) nulls = 'first'; else { expect('kw','last'); nulls = 'last'; } }
    return { e, dir, nulls };
  }
  function parsePrimary(){
    const x = peek();
    if (x.t === 'num'){ next(); return { k:'lit', v:x.v, type: x.isInt ? 'int' : 'num' }; }
    if (x.t === 'str'){ next(); return { k:'lit', v:x.v, type:'text' }; }
    if (x.t === 'op' && x.v === '('){
      next();
      if (atKw('select') || atKw('with')){
        const sel = parseSelectStatement();
        expect('op',')');
        return { k:'sub', sel };
      }
      const e = parseExpr();
      expect('op',')');
      return e;
    }
    if (x.t === 'kw'){
      if (x.v === 'null'){ next(); return { k:'lit', v:null, type:'unknown' }; }
      if (x.v === 'true'){ next(); return { k:'lit', v:true, type:'bool' }; }
      if (x.v === 'false'){ next(); return { k:'lit', v:false, type:'bool' }; }
      if (x.v === 'case') return parseCase();
      if (x.v === 'cast'){
        next(); expect('op','('); const e = parseExpr(); expect('kw','as');
        const t = next(); expect('op',')');
        return { k:'cast', e, to:String(t.v).toUpperCase() };
      }
      if (x.v === 'interval'){ next(); const s = expect('str').v; return { k:'interval', text:s }; }
      if (x.v === 'exists'){
        next(); expect('op','(');
        const sel = parseSelectStatement();
        expect('op',')');
        return { k:'exists', sel };
      }
      if (x.v === 'not'){ next(); return { k:'un', op:'not', e:parseUnary() }; }
      if (x.v === 'extract'){
        next(); expect('op','(');
        const f = next(); expect('kw','from');
        const e = parseExpr(); expect('op',')');
        return { k:'extract', field:String(f.v).toLowerCase(), e };
      }
      if (x.v === 'substring'){
        next(); expect('op','(');
        const e = parseExpr();
        if (eatKw('from')){
          const from = parseExpr();
          let len = null;
          if (eatKw('for')) len = parseExpr();
          expect('op',')');
          return { k:'substring', e, from, len };
        }
        const args = [e];
        while (eat('op',',')) args.push(parseExpr());
        expect('op',')');
        return { k:'substring', e:args[0], from:args[1], len:args[2] };
      }
      if (x.v === 'trim'){
        next(); expect('op','(');
        let mode = 'both';
        if (eatKw('both')) mode = 'both';
        else if (eatKw('leading')) mode = 'leading';
        else if (eatKw('trailing')) mode = 'trailing';
        let chars = null, e;
        if (atKw('from')){ next(); e = parseExpr(); }
        else {
          e = parseExpr();
          if (eatKw('from')){ chars = e; e = parseExpr(); }
        }
        expect('op',')');
        return { k:'trim', e, chars, mode };
      }
      if (x.v === 'position'){
        next(); expect('op','(');
        const needle = parseExpr(); expect('kw','in');
        const hay = parseExpr(); expect('op',')');
        return { k:'position', needle, hay };
      }
      throw new SqlError(`unexpected keyword "${x.v}"`);
    }
    if (x.t === 'id'){
      if (peek(1).t === 'op' && peek(1).v === '('){
        const name = next().v; next();
        const lname = name.toLowerCase();
        /* special call syntaxes */
        if (lname === 'extract'){
          const f = next(); expect('kw','from');
          const e = parseExpr(); expect('op',')');
          return { k:'extract', field:String(f.v).toLowerCase(), e };
        }
        if (lname === 'substring'){
          const e = parseExpr();
          if (eatKw('from')){
            const from = parseExpr();
            let len = null;
            if (eatKw('for')) len = parseExpr();
            expect('op',')');
            return { k:'substring', e, from, len };
          }
          const args = [e];
          while (eat('op',',')) args.push(parseExpr());
          expect('op',')');
          return { k:'substring', e:args[0], from:args[1], len:args[2] };
        }
        if (lname === 'trim'){
          let mode = 'both';
          if (eatKw('both')) mode = 'both';
          else if (eatKw('leading')) mode = 'leading';
          else if (eatKw('trailing')) mode = 'trailing';
          let chars = null, e;
          if (atKw('from')){ next(); e = parseExpr(); }
          else {
            e = parseExpr();
            if (eatKw('from')){ chars = e; e = parseExpr(); }
          }
          expect('op',')');
          return { k:'trim', e, chars, mode };
        }
        if (lname === 'position'){
          const needle = parseExpr(); expect('kw','in');
          const hay = parseExpr(); expect('op',')');
          return { k:'position', needle, hay };
        }
        let distinct = false;
        if (eatKw('distinct')) distinct = true; else eatKw('all');
        const args = [];
        if (at('op','*') && peek(1).t === 'op' && peek(1).v === ')'){ next(); args.push({ k:'star' }); }
        else if (!at('op',')')){
          args.push(parseExpr());
          while (eat('op',',')) args.push(parseExpr());
        }
        expect('op',')');
        let over = null;
        if (atKw('over')) over = parseWindowSpec();
        const node = { k:'func', name, args, distinct, over };
        node.__id = 'w' + (++winSeq);
        return node;
      }
      next();
      if (at('op','.')){
        next();
        const c = next();
        if (c.t === 'op' && c.v === '*') return { k:'star', qualifier: x.v };
        return { k:'col', qualifier:x.v, name:String(c.v).toLowerCase() };
      }
      return { k:'col', qualifier:null, name:x.v };
    }
    throw new SqlError(`unexpected token "${x.v || x.t}"`);
  }
  function parseCase(){
    expect('kw','case');
    let operand = null;
    if (!atKw('when')) operand = parseExpr();
    const whens = [];
    while (atKw('when')){
      next();
      const w = parseExpr();
      expect('kw','then');
      const t = parseExpr();
      whens.push({ w, t });
    }
    let els = null;
    if (eatKw('else')) els = parseExpr();
    expect('kw','end');
    return { k:'case', operand, whens, els };
  }

  /* ---- select ---- */
  function parseSelectList(){
    const items = [];
    do {
      if (at('op','*')){ next(); items.push({ star:true }); }
      else {
        const e = parseExpr();
        let alias = null;
        if (eatKw('as')) alias = String(next().v);
        else if (peek().t === 'id' && !atKw('from','where','group','having','order','limit','offset','union','intersect','except','on','join','left','right','inner','full','cross')){
          alias = String(next().v);
        }
        items.push({ e, alias });
      }
    } while (eat('op',','));
    return items;
  }
  function parseFrom(){
    let left = parseFromItem();
    for(;;){
      let type = null;
      if (atKw('cross')){ next(); expect('kw','join'); type = 'cross'; }
      else if (atKw('inner')){ next(); expect('kw','join'); type = 'inner'; }
      else if (atKw('left')){ next(); eatKw('outer'); expect('kw','join'); type = 'left'; }
      else if (atKw('right')){ next(); eatKw('outer'); expect('kw','join'); type = 'right'; }
      else if (atKw('full')){ next(); eatKw('outer'); expect('kw','join'); type = 'full'; }
      else if (atKw('join')){ next(); type = 'inner'; }
      else if (at('op',',')){ next(); type = 'cross'; }
      else break;
      const right = parseFromItem();
      let on = null;
      if (eatKw('on')) on = parseExpr();
      left = { k:'join', type, left, right, on };
    }
    return left;
  }
  function parseFromItem(){
    if (at('op','(')){
      next();
      if (atKw('select') || atKw('with')){
        const sel = parseSelectStatement();
        expect('op',')');
        let alias = null;
        if (eatKw('as')) alias = String(next().v);
        else if (peek().t === 'id') alias = String(next().v);
        return { k:'sub', sel, alias };
      }
      const inner = parseFrom();
      expect('op',')');
      return inner;
    }
    const name = String(next().v);
    if (at('op','.')){ next(); const c = next(); name = name + '.' + c.v; }
    let alias = null;
    if (eatKw('as')) alias = String(next().v);
    else if (peek().t === 'id' && !atKw('on','where','group','having','order','limit','join','left','right','inner','full','cross','union','intersect','except')) alias = String(next().v);
    return { k:'table', name, alias };
  }
  function parseSelectCore(){
    expect('kw','select');
    let distinct = false;
    if (eatKw('distinct')) distinct = true; else eatKw('all');
    const items = parseSelectList();
    let from = null;
    if (eatKw('from')) from = parseFrom();
    let where = null;
    if (eatKw('where')) where = parseExpr();
    let groupBy = null;
    if (atKw('group')){ next(); expect('kw','by'); groupBy = []; groupBy.push(parseExpr()); while (eat('op',',')) groupBy.push(parseExpr()); }
    let having = null;
    if (eatKw('having')) having = parseExpr();
    return { distinct, items, from, where, groupBy, having };
  }
  function parseSelectStatement(){
    let ctes = null;
    if (atKw('with')){
      next(); ctes = [];
      do {
        const name = String(next().v);
        expect('kw','as');
        expect('op','(');
        const sel = parseSelectStatement();
        expect('op',')');
        ctes.push({ name, sel });
      } while (eat('op',','));
    }
    const branches = [parseSelectCore()];
    const ops = [];
    for(;;){
      if (atKw('union') || atKw('intersect') || atKw('except')){
        const op = next().v;
        const all = eatKw('all');
        if (!all) eatKw('distinct');
        ops.push({ op, all });
        branches.push(parseSelectCore());
        continue;
      }
      break;
    }
    let orderBy = null, limit = null, offset = null;
    if (atKw('order')){ next(); expect('kw','by'); orderBy = []; orderBy.push(parseOrderItem()); while (eat('op',',')) orderBy.push(parseOrderItem()); }
    if (eatKw('limit')) limit = parseExpr();
    if (eatKw('offset')) offset = parseExpr();
    return { k:'select', ctes, branches, ops, orderBy, limit, offset };
  }

  /* ---- statements ---- */
  function parseStatement(){
    if (atKw('select') || atKw('with')) return parseSelectStatement();
    if (atKw('insert')){
      next(); expect('kw','into');
      const table = String(next().v);
      let cols = null;
      if (at('op','(')){
        next(); cols = []; cols.push(String(next().v)); while (eat('op',',')) cols.push(String(next().v)); expect('op',')');
      }
      if (eatKw('values')){
        const rows = [];
        do {
          expect('op','(');
          const vals = []; vals.push(parseExpr()); while (eat('op',',')) vals.push(parseExpr());
          expect('op',')');
          rows.push(vals);
        } while (eat('op',','));
        return { k:'insert', table, cols, rows };
      }
      const sel = parseSelectStatement();
      return { k:'insertSelect', table, cols, sel };
    }
    if (atKw('update')){
      next();
      const table = String(next().v);
      let alias = null;
      if (eatKw('as')) alias = String(next().v);
      else if (peek().t === 'id' && !atKw('set')) alias = String(next().v);
      expect('kw','set');
      const sets = [];
      do {
        const col = String(next().v);
        expect('op','=');
        sets.push({ col, e:parseExpr() });
      } while (eat('op',','));
      let where = null;
      if (eatKw('where')) where = parseExpr();
      return { k:'update', table, alias, sets, where };
    }
    if (atKw('delete')){
      next(); expect('kw','from');
      const table = String(next().v);
      let alias = null;
      if (eatKw('as')) alias = String(next().v);
      else if (peek().t === 'id' && !atKw('where')) alias = String(next().v);
      let where = null;
      if (eatKw('where')) where = parseExpr();
      return { k:'delete', table, alias, where };
    }
    if (atKw('create')){
      next();
      eatKw('or'); eatKw('replace'); eatKw('temp'); eatKw('temporary');
      if (eatKw('view')){
        const name = String(next().v);
        expect('kw','as');
        const sel = parseSelectStatement();
        return { k:'createView', name, sel };
      }
      throw new SqlError('only CREATE VIEW is supported here');
    }
    if (atKw('alter')){
      next(); expect('kw','table');
      const table = String(next().v);
      expect('kw','add');
      expect('kw','column');
      const col = String(next().v);
      let type = 'TEXT';
      if (peek().t === 'id' || peek().t === 'kw'){ const t = next(); type = String(t.v).toUpperCase(); }
      let def = null;
      if (eatKw('default')) def = parseExpr();
      return { k:'alterAdd', table, col, type, def };
    }
    if (atKw('begin')){ next(); eatKw('work'); eatKw('transaction'); return { k:'begin' }; }
    if (atKw('commit')){ next(); eatKw('work'); eatKw('transaction'); return { k:'commit' }; }
    if (atKw('rollback')){
      next();
      if (eatKw('to')){ eatKw('savepoint'); const name = String(next().v); return { k:'rollbackTo', name }; }
      eatKw('work'); eatKw('transaction');
      return { k:'rollback' };
    }
    if (atKw('savepoint')){ next(); const name = String(next().v); return { k:'savepoint', name }; }
    throw new SqlError(`unsupported statement starting with "${peek().v || peek().t}"`);
  }

  const st = parseStatement();
  if (peek().t !== 'eof') throw new SqlError(`unexpected trailing input near "${peek().v}"`);
  return st;
}

/* ============================================================
   Type inference (PostgreSQL-ish: int vs numeric distinction)
   ============================================================ */
function inferType(node, env){
  if (!node) return 'unknown';
  switch (node.k){
    case 'lit': return node.type;
    case 'col': return env ? (env.get(node.qualifier, node.name) || 'unknown') : 'unknown';
    case 'bin': {
      if (node.op === 'and' || node.op === 'or') return 'bool';
      if (node.op === '||') return 'text';
      const a = inferType(node.l, env), b = inferType(node.r, env);
      if (node.op === '/') return (a === 'int' && b === 'int') ? 'int' : 'num';
      if (a === 'num' || b === 'num') return 'num';
      if (a === 'date' || b === 'date') return 'date';
      return 'int';
    }
    case 'un': return node.op === 'not' ? 'bool' : inferType(node.e, env);
    case 'cast': {
      const t = node.to;
      if (t === 'INT' || t === 'INTEGER' || t === 'BIGINT' || t === 'SMALLINT') return 'int';
      if (t === 'NUMERIC' || t === 'DECIMAL' || t === 'REAL' || t === 'DOUBLE' || t === 'FLOAT') return 'num';
      if (t === 'DATE') return 'date';
      if (t === 'TEXT' || t === 'VARCHAR' || t === 'CHAR') return 'text';
      return 'unknown';
    }
    case 'func': {
      const n = node.name;
      if (n === 'count') return 'int';
      if (n === 'sum'){ const t = node.args.length ? inferType(node.args[0], env) : 'int'; return (t === 'num' || t === 'unknown') ? 'num' : t; }
      if (n === 'avg') return 'num';
      if (n === 'min' || n === 'max') return node.args.length ? inferType(node.args[0], env) : 'unknown';
      if (n === 'round') return 'num';
      if (n === 'abs' || n === 'floor' || n === 'ceil' || n === 'ceiling') return node.args.length ? inferType(node.args[0], env) : 'num';
      if (n === 'length' || n === 'char_length' || n === 'character_length') return 'int';
      if (n === 'extract') return 'num';
      if (n === 'coalesce' || n === 'nullif') return node.args.length ? inferType(node.args[0], env) : 'unknown';
      if (n === 'case') return node.whens.length ? inferType(node.whens[0].t, env) : 'unknown';
      if (n === 'substring' || n === 'split_part' || n === 'trim' || n === 'upper' || n === 'lower' || n === 'concat' || n === 'to_char' || n === 'replace') return 'text';
      if (n === 'date' || n === 'now' || n === 'current_timestamp' || n === 'current_date') return 'date';
      if (WINDOW_ONLY.has(n)) return 'int';
      return 'unknown';
    }
    case 'case': return node.whens.length ? inferType(node.whens[0].t, env) : 'unknown';
    case 'extract': return 'num';
    case 'substring': case 'trim': case 'position': case 'like': case 'between': case 'in': case 'isnull':
    case 'isdistinct': case 'exists': case 'inSub': case 'istrue': case 'isfalse':
      return 'bool';
    case 'sub': return node.__rel ? node.__rel.cols[0].type : 'unknown';
    case 'interval': return 'interval';
    default: return 'unknown';
  }
}

/* ============================================================
   Executor
   ============================================================ */
function clone(v){
  if (v instanceof Date) return new Date(v.getTime());
  if (Array.isArray(v)) return v.map(clone);
  if (v && typeof v === 'object'){ const o = {}; for (const k in v) o[k] = clone(v[k]); return o; }
  return v;
}
function cloneTables(db){
  const t = {};
  for (const name in db.tables){
    const tb = db.tables[name];
    t[name] = { cols: tb.cols.map(c => ({...c})), rows: tb.rows.map(clone) };
  }
  return t;
}
function restoreTables(db, snap){
  const copy = clone({ tables: snap }).tables;
  for (const name in snap) db.tables[name] = copy[name];
}

class Env {
  constructor(parent){ this.map = new Map(); this.parent = parent || null; }
  add(alias, cols){
    cols.forEach(c => {
      const q = alias ? alias + '.' + c.name : c.name;
      if (!this.map.has(q)) this.map.set(q, c.type);
      if (!this.map.has(c.name)) this.map.set(c.name, c.type);
    });
  }
  get(qualifier, name){
    if (qualifier){
      const v = this.map.get(qualifier + '.' + name);
      if (v) return v;
      return this.parent ? this.parent.get(qualifier, name) : undefined;
    }
    const v = this.map.get(name);
    if (v) return v;
    return this.parent ? this.parent.get(null, name) : undefined;
  }
}

function createEngine(){
  const engine = {};

  /* ---------- scalar functions ---------- */
  function evalScalar(name, args, node){
    const a = args;
    switch (name){
      case 'coalesce': { for (const v of a) if (!isNull(v)) return v; return null; }
      case 'nullif': return eqVals(a[0], a[1]) ? null : a[0];
      case 'upper': return isNull(a[0]) ? null : String(a[0]).toUpperCase();
      case 'lower': return isNull(a[0]) ? null : String(a[0]).toLowerCase();
      case 'trim': {
        if (isNull(a[0])) return null;
        const chars = a.length > 1 && !isNull(a[1]) ? String(a[1]) : ' ';
        const mode = node.mode || 'both';
        const set = new Set(chars.split(''));
        const s = String(a[0]);
        let i = 0, j = s.length;
        if (mode !== 'trailing') while (i < j && set.has(s[i])) i++;
        if (mode !== 'leading') while (j > i && set.has(s[j-1])) j--;
        return s.slice(i, j);
      }
      case 'length': case 'char_length': case 'character_length':
        return isNull(a[0]) ? null : String(a[0]).length;
      case 'substring': {
        if (isNull(a[0])) return null;
        const s = String(a[0]);
        const from = a[1] === null || a[1] === undefined ? 1 : Number(a[1]);
        const len = a[2] === null || a[2] === undefined ? undefined : Number(a[2]);
        const start = Math.max(0, from - 1);
        return len === undefined ? s.slice(start) : s.slice(start, start + len);
      }
      case 'split_part': {
        if (isNull(a[0])) return null;
        const parts = String(a[0]).split(String(a[1]));
        const idx = Number(a[2]);
        if (idx < 1 || idx > parts.length) return '';
        return parts[idx-1];
      }
      case 'concat': return a.map(v => isNull(v) ? '' : String(v)).join('');
      case 'position': {
        if (isNull(a[0]) || isNull(a[1])) return null;
        return String(a[1]).indexOf(String(a[0])) + 1;
      }
      case 'round': {
        const v = a[0];
        if (isNull(v)) return null;
        const d = a.length > 1 && a[1] !== null ? Math.trunc(Number(a[1])) : 0;
        const r = decRound(Number(plain(v)), d);
        return r === '' ? null : new Dec(Number(r), d);
      }
      case 'abs': return isNull(a[0]) ? null : Math.abs(Number(a[0]));
      case 'floor': return isNull(a[0]) ? null : Math.floor(Number(a[0]));
      case 'ceil': case 'ceiling': return isNull(a[0]) ? null : Math.ceil(Number(a[0]));
      case 'greatest': { const vals = a.filter(v => !isNull(v)); return vals.length ? vals.reduce((x,y) => cmpVals(x,y) >= 0 ? x : y) : null; }
      case 'least': { const vals = a.filter(v => !isNull(v)); return vals.length ? vals.reduce((x,y) => cmpVals(x,y) <= 0 ? x : y) : null; }
      case 'now': case 'current_timestamp': return new Date();
      case 'current_date': { const n = new Date(); return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())); }
      case 'date': return a[0] instanceof Date ? a[0] : parseDate(String(a[0]));
      case 'to_char': return isNull(a[0]) ? null : toChar(a[0], a[1]);
      default: return null;
    }
  }
  function evalInterval(text){
    const iv = new Interval(0,0,0);
    const re = /(-?\d+)\s*(year|month|week|day|hour|minute|second)s?/gi;
    let m;
    while ((m = re.exec(text))){
      const n = parseInt(m[1], 10), u = m[2].toLowerCase();
      if (u === 'year') iv.months += n*12;
      else if (u === 'month') iv.months += n;
      else if (u === 'week') iv.days += n*7;
      else if (u === 'day') iv.days += n;
      else if (u === 'hour') iv.ms += n*3600000;
      else if (u === 'minute') iv.ms += n*60000;
      else if (u === 'second') iv.ms += n*1000;
    }
    return iv;
  }

  /* ---------- expression evaluation ---------- */
  function evalExpr(node, ctx){
    switch (node.k){
      case 'lit': return node.v;
      case 'col': {
        if (ctx.row){
          const v = ctx.row.vals[node.qualifier ? node.qualifier + '.' + node.name : node.name];
          if (v !== undefined) return v;
        }
        if (ctx.outer) return evalExpr(node, ctx.outer);
        throw new SqlError(`column "${node.qualifier ? node.qualifier + '.' : ''}${node.name}" does not exist`);
      }
      case 'bin': {
        const op = node.op;
        if (op === 'and'){
          const l = evalExpr(node.l, ctx);
          if (l === false) return false;
          const r = evalExpr(node.r, ctx);
          if (r === false) return false;
          if (isNull(l) || isNull(r)) return null;
          return true;
        }
        if (op === 'or'){
          const l = evalExpr(node.l, ctx);
          if (l === true) return true;
          const r = evalExpr(node.r, ctx);
          if (r === true) return true;
          if (isNull(l) || isNull(r)) return null;
          return false;
        }
        const l = evalExpr(node.l, ctx), r = evalExpr(node.r, ctx);
        return binOp(op, l, r, node, ctx);
      }
      case 'un': {
        const v = evalExpr(node.e, ctx);
        if (node.op === 'not') return isNull(v) ? null : !truthy(v);
        if (isNull(v)) return null;
        return -Number(v);
      }
      case 'cast': {
        const v = evalExpr(node.e, ctx);
        if (isNull(v)) return null;
        switch (node.to){
          case 'INT': case 'INTEGER': case 'BIGINT': case 'SMALLINT': return Math.trunc(Number(v));
          case 'NUMERIC': case 'DECIMAL': case 'REAL': case 'DOUBLE': case 'FLOAT': return Number(v);
          case 'TEXT': case 'VARCHAR': case 'CHAR': return String(v);
          case 'DATE': return parseDate(String(v));
          case 'BOOLEAN': return truthy(v);
          default: return v;
        }
      }
      case 'func': {
        if (AGGREGATES.has(node.name) && !node.over){
          if (!ctx.agg) throw new SqlError(`aggregate ${node.name}() is not allowed here`);
          return aggregate(node, ctx);
        }
        if (node.over){
          const c = ctx.win;
          if (!c) return null;
          return (node.__id in c) ? c[node.__id] : null;
        }
        const args = node.args.map(x => x.k === 'star' ? 1 : evalExpr(x, ctx));
        return evalScalar(node.name, args, node);
      }
      case 'case': {
        if (node.operand){
          const o = evalExpr(node.operand, ctx);
          for (const w of node.whens) if (eqVals(o, evalExpr(w.w, ctx))) return evalExpr(w.t, ctx);
        } else {
          for (const w of node.whens) if (truthy(evalExpr(w.w, ctx))) return evalExpr(w.t, ctx);
        }
        return node.els ? evalExpr(node.els, ctx) : null;
      }
      case 'isnull': {
        const v = evalExpr(node.e, ctx);
        const isN = isNull(v);
        return node.not ? !isN : isN;
      }
      case 'istrue': {
        const v = evalExpr(node.e, ctx);
        const t = truthy(v);
        return node.not ? !t : t;
      }
      case 'isfalse': {
        const v = evalExpr(node.e, ctx);
        const t = truthy(v);
        return node.not ? t : !t;
      }
      case 'isdistinct': {
        const l = evalExpr(node.l, ctx), r = evalExpr(node.r, ctx);
        const same = isNull(l) && isNull(r) ? true : (isNull(l) || isNull(r) ? false : eqVals(l,r));
        return node.not ? same : !same;
      }
      case 'between': {
        const v = evalExpr(node.e, ctx);
        const lo = evalExpr(node.lo, ctx), hi = evalExpr(node.hi, ctx);
        if (isNull(v) || isNull(lo) || isNull(hi)) return null;
        return cmpVals(v, lo) >= 0 && cmpVals(v, hi) <= 0;
      }
      case 'in': {
        const v = evalExpr(node.e, ctx);
        if (isNull(v)) return null;
        for (const item of node.list) if (eqVals(v, evalExpr(item, ctx))) return true;
        return false;
      }
      case 'inSub': {
        const v = evalExpr(node.e, ctx);
        const rel = execSelect(node.sel, subCtx(ctx));
        if (isNull(v)) return false;
        for (const row of rel.rows) if (eqVals(v, row.arr[0])) return true;
        return false;
      }
      case 'like': {
        const v = evalExpr(node.e, ctx), pat = evalExpr(node.pat, ctx);
        if (isNull(v) || isNull(pat)) return null;
        return likeToRegExp(String(pat), node.ci).test(String(v));
      }
      case 'exists': return execSelect(node.sel, subCtx(ctx)).rows.length > 0;
      case 'sub': {
        const rel = execSelect(node.sel, subCtx(ctx));
        node.__rel = rel;
        if (!rel.rows.length) return null;
        return rel.rows[0].arr[0];
      }
      case 'interval': return evalInterval(node.text);
      case 'extract': {
        const v = evalExpr(node.e, ctx);
        if (isNull(v)) return null;
        const f = node.field;
        if (v instanceof Date){
          switch (f){
            case 'year': return v.getUTCFullYear();
            case 'month': return v.getUTCMonth() + 1;
            case 'day': return v.getUTCDate();
            case 'dow': return v.getUTCDay();
            case 'doy': return Math.floor((v - Date.UTC(v.getUTCFullYear(), 0, 0)) / 86400000);
            case 'epoch': return Math.floor(v.getTime() / 1000);
          }
        }
        const tm = /^(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(v));
        if (tm){
          if (f === 'hour') return parseInt(tm[1], 10);
          if (f === 'minute') return parseInt(tm[2], 10);
          if (f === 'second') return parseInt(tm[3] || '0', 10);
        }
        const dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
        if (dm){
          if (f === 'year') return parseInt(dm[1], 10);
          if (f === 'month') return parseInt(dm[2], 10);
          if (f === 'day') return parseInt(dm[3], 10);
        }
        return null;
      }
      case 'substring': return evalScalar('substring', [evalExpr(node.e, ctx), node.from ? evalExpr(node.from, ctx) : null, node.len ? evalExpr(node.len, ctx) : null], node);
      case 'trim': return evalScalar('trim', [evalExpr(node.e, ctx), node.chars ? evalExpr(node.chars, ctx) : null], node);
      case 'position': return evalScalar('position', [evalExpr(node.needle, ctx), evalExpr(node.hay, ctx)], node);
      case 'star': return 1;
      default: throw new SqlError('cannot evaluate expression');
    }
  }
  function subCtx(ctx){
    return { db: ctx.db, env: ctx.env, outer: ctx, ctes: ctx.ctes, row: ctx.row, agg: ctx.agg };
  }

  function binOp(op, l, r, node, ctx){
    if (op === '||'){
      if (isNull(l) || isNull(r)) return null;
      return String(l) + String(r);
    }
    if (isNull(l) || isNull(r)) return null;
    if (l instanceof Interval || r instanceof Interval){
      if (op === '+'){
        if (l instanceof Interval && r instanceof Interval) return new Interval(l.months+r.months, l.days+r.days, l.ms+r.ms);
        if (l instanceof Date) return addInterval(l, r);
        return addInterval(r, l);
      }
      if (op === '-'){
        if (l instanceof Interval && r instanceof Interval) return new Interval(l.months-r.months, l.days-r.days, l.ms-r.ms);
        if (l instanceof Date && r instanceof Interval) return addInterval(l, new Interval(-r.months, -r.days, -r.ms));
      }
      return null;
    }
    if (l instanceof Date && r instanceof Date){
      if (op === '-') return diffDays(l, r);
      if (op === '<') return l < r;
      if (op === '>') return l > r;
      if (op === '<=') return l <= r;
      if (op === '>=') return l >= r;
      return l.getTime() === r.getTime();
    }
    switch (op){
      case '+': return Number(plain(l)) + Number(plain(r));
      case '-': return Number(plain(l)) - Number(plain(r));
      case '*': return Number(plain(l)) * Number(plain(r));
      case '/': {
        const a = Number(l), b = Number(r);
        if (b === 0) throw new SqlError('division by zero');
        const lt = inferType(node.l, ctx.env), rt = inferType(node.r, ctx.env);
        if (lt === 'int' && rt === 'int') return Math.trunc(a / b);
        return a / b;
      }
      case '%': { const b = Number(r); if (b === 0) throw new SqlError('division by zero'); return Number(l) % b; }
      case '=': return eqVals(l, r);
      case '<>': return !eqVals(l, r);
      case '<': return cmpVals(l, r) < 0;
      case '<=': return cmpVals(l, r) <= 0;
      case '>': return cmpVals(l, r) > 0;
      case '>=': return cmpVals(l, r) >= 0;
    }
    throw new SqlError(`unsupported operator "${op}"`);
  }
  function likeToRegExp(pat, ci){
    let rx = '';
    for (let i = 0; i < pat.length; i++){
      const c = pat[i];
      if (c === '%') rx += '[\\s\\S]*';
      else if (c === '_') rx += '[\\s\\S]';
      else rx += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp('^' + rx + '$', ci ? 'i' : '');
  }

  /* ---------- aggregates ---------- */
  function aggregate(node, ctx){
    const rows = ctx.agg.rows;
    const name = node.name;
    const arg = node.args[0];
    if (name === 'count'){
      if (!arg || arg.k === 'star') return rows.length;
      const vals = rows.map(r => evalExpr(arg, { ...ctx, row: r }));
      if (node.distinct){
        const seen = new Set();
        vals.forEach(v => { if (!isNull(v)) seen.add(sig(v)); });
        return seen.size;
      }
      return vals.filter(v => !isNull(v)).length;
    }
    const vals = rows.map(r => evalExpr(arg, { ...ctx, row: r })).filter(v => !isNull(v));
    switch (name){
      case 'sum': return vals.length ? vals.reduce((a,b) => a + Number(b), 0) : null;
      case 'avg': return vals.length ? vals.reduce((a,b) => a + Number(b), 0) / vals.length : null;
      case 'min': return vals.length ? vals.reduce((a,b) => cmpVals(a,b) <= 0 ? a : b) : null;
      case 'max': return vals.length ? vals.reduce((a,b) => cmpVals(a,b) >= 0 ? a : b) : null;
    }
    throw new SqlError(`unknown aggregate ${name}`);
  }
  function sig(v){
    if (isNull(v)) return 'N';
    if (isNum(v)) return 'n:' + plain(v);
    if (v instanceof Date) return 'd:' + v.getTime();
    return 's:' + String(v);
  }

  /* ---------- FROM ---------- */
  function qualify(rows, alias, cols){
    return rows.map(r => {
      const o = {};
      for (const c of cols){
        const v = r[c.name];
        o[alias ? alias + '.' + c.name : c.name] = v;
        if (!(c.name in o)) o[c.name] = v;
      }
      return o;
    });
  }
  function buildSource(item, ctx){
    if (item.k === 'table'){
      if (ctx.ctes && ctx.ctes.has(item.name)){
        const ct = ctx.ctes.get(item.name);
        const alias = item.alias || item.name;
        return { aliases:[{ alias, cols: ct.cols }], cols: ct.cols, rows: qualify(ct.rows.map(r => r.vals), alias, ct.cols) };
      }
      const view = ctx.db.views[item.name];
      if (view){
        const rel = execSelect(view.sel, { db: ctx.db, outer: ctx, env: new Env(ctx.env), ctes: ctx.ctes });
        const alias = item.alias || item.name;
        return { aliases:[{ alias, cols: rel.cols }], cols: rel.cols, rows: qualify(rel.rows.map(r => r.vals), alias, rel.cols) };
      }
      const tb = ctx.db.tables[item.name];
      if (!tb) throw new SqlError(`relation "${item.name}" does not exist`);
      const alias = item.alias || item.name;
      return { aliases:[{ alias, cols: tb.cols }], cols: tb.cols, rows: qualify(tb.rows, alias, tb.cols) };
    }
    if (item.k === 'sub'){
      const rel = execSelect(item.sel, { db: ctx.db, outer: ctx, env: new Env(ctx.env), ctes: ctx.ctes });
      const alias = item.alias || null;
      return { aliases:[{ alias, cols: rel.cols }], cols: rel.cols, rows: qualify(rel.rows.map(r => r.vals), alias, rel.cols) };
    }
    if (item.k === 'join'){
      const L = buildSource(item.left, ctx);
      const R = buildSource(item.right, ctx);
      const cols = L.cols.concat(R.cols);
      const env = new Env(ctx.env);
      L.aliases.forEach(a => env.add(a.alias, a.cols));
      R.aliases.forEach(a => env.add(a.alias, a.cols));
      const rows = [];
      const usedRight = new Set();
      const matches = (lrow, rrow) => {
        const row = Object.assign({}, rrow, lrow);
        if (!item.on) return true;
        return truthy(evalExpr(item.on, { db: ctx.db, env, row: { vals: row, types:{} }, agg: null, ctes: ctx.ctes }));
      };
      for (const lrow of L.rows){
        let any = false;
        R.rows.forEach((rrow, ri) => {
          if (matches(lrow, rrow)){ any = true; usedRight.add(ri); rows.push(Object.assign({}, rrow, lrow)); }
        });
        if (!any && (item.type === 'left' || item.type === 'full')){
          const rr = {};
          R.cols.forEach(c => { rr[c.name] = null; });
          rows.push(Object.assign({}, qualify([rr], R.aliases[0] ? R.aliases[0].alias : null, R.cols)[0], lrow));
        }
      }
      if (item.type === 'right' || item.type === 'full'){
        R.rows.forEach((rrow, ri) => {
          if (!usedRight.has(ri)){
            const lr = {};
            L.cols.forEach(c => { lr[c.name] = null; });
            rows.push(Object.assign({}, rrow, qualify([lr], L.aliases[0] ? L.aliases[0].alias : null, L.cols)[0]));
          }
        });
      }
      return { aliases: L.aliases.concat(R.aliases), cols, rows };
    }
    throw new SqlError('bad FROM item');
  }

  /* ---------- select ---------- */
  function execSelect(node, ctx){
    if (node.k !== 'select') throw new SqlError('expected a select');
    let ctes = ctx.ctes || new Map();
    if (node.ctes){
      ctes = new Map(ctes);
      for (const cte of node.ctes){
        const rel = execSelect(cte.sel, { db: ctx.db, outer: ctx, env: new Env(ctx.env), ctes });
        ctes.set(cte.name, rel);
      }
    }
    const local = { db: ctx.db, outer: ctx.outer, env: ctx.env, ctes };
    let rel;
    if (node.branches.length === 1) rel = execCore(node.branches[0], local, node);
    else rel = execSetOp(node, local);

    if (node.orderBy) rel = applyOrder(rel, node.orderBy, local);
    if (node.limit) rel = limitRel(rel, evalExpr(node.limit, local));
    if (node.offset) rel = offsetRel(rel, evalExpr(node.offset, local));
    return rel;
  }

  function execSetOp(node, ctx){
    const groups = [[node.branches[0]]], ops = [];
    for (let i = 0; i < node.ops.length; i++){
      const op = node.ops[i];
      if (op.op === 'intersect') groups[groups.length-1].push(node.branches[i+1]);
      else { groups.push([node.branches[i+1]]); ops.push(op); }
    }
    let acc = null;
    for (let g = 0; g < groups.length; g++){
      let groupRel = execCore(groups[g][0], ctx, node);
      for (let i = 1; i < groups[g].length; i++) groupRel = combine('intersect', false, groupRel, execCore(groups[g][i], ctx, node));
      acc = acc === null ? groupRel : combine(ops[g-1].op, ops[g-1].all, acc, groupRel);
    }
    return acc;
  }
  function combine(op, all, a, b){
    const cols = a.cols;
    const key = r => cols.map((c, i) => sig(r.arr[i])).join('\u0001');
    const remap = r => ({
      vals: cols.reduce((m, c, i) => { m[c.name] = r.arr[i]; return m; }, {}),
      arr: r.arr, cols: r.cols, srcRow: r.srcRow, group: r.group, env: r.env
    });
    const rows = [], seen = new Set();
    if (op === 'union'){
      for (const r of a.rows.concat(b.rows)){
        const k = key(r);
        if (!all && seen.has(k)) continue;
        seen.add(k); rows.push(remap(r));
      }
    } else if (op === 'intersect'){
      const bset = new Set(b.rows.map(key));
      for (const r of a.rows){
        const k = key(r);
        if (!bset.has(k)) continue;
        if (!all && seen.has(k)) continue;
        seen.add(k); rows.push(remap(r));
      }
    } else if (op === 'except'){
      const bset = new Set(b.rows.map(key));
      for (const r of a.rows){
        const k = key(r);
        if (bset.has(k)) continue;
        if (!all && seen.has(k)) continue;
        seen.add(k); rows.push(remap(r));
      }
    }
    return { cols, rows };
  }

  function execCore(core, ctx, stmt){
    const env = new Env(ctx.env);
    let src = { aliases:[], cols:[], rows:[] };
    if (core.from){
      src = buildSource(core.from, { ...ctx, env });
      src.aliases.forEach(a => env.add(a.alias, a.cols));
    } else {
      src = { aliases:[], cols:[], rows:[{}] };
    }
    let rows = src.rows.map(v => ({ vals:v, types:{} }));

    if (core.where){
      rows = rows.filter(r => evalExpr(core.where, { ...ctx, env, row: r, agg: null }) === true);
    }

    const hasAgg = core.items.some(it => !it.star && exprHasAggregate(it.e)) ||
                   (core.having ? exprHasAggregate(core.having) : false) ||
                   !!(core.groupBy && core.groupBy.length);
    const groups = [];
    if (hasAgg){
      if (core.groupBy && core.groupBy.length){
        const exprs = core.groupBy.map(g => resolveGroupExpr(g, core, env));
        const map = new Map();
        for (const r of rows){
          const keyVals = exprs.map(e => evalExpr(e, { ...ctx, env, row: r, agg: null }));
          const k = keyVals.map(sig).join('\u0001');
          if (!map.has(k)) map.set(k, { keyVals, rows:[], exprs });
          map.get(k).rows.push(r);
        }
        for (const g of map.values()) groups.push(g);
      } else {
        groups.push({ keyVals:[], rows, exprs:[] });
      }
    } else {
      for (const r of rows) groups.push({ keyVals:[], rows:[r], exprs:[] });
    }

    let kept = groups;
    if (core.having){
      kept = groups.filter(g => {
        const c = { ...ctx, env, row: g.rows[0] || { vals:{} }, agg: { rows: g.rows } };
        return evalExpr(core.having, c) === true;
      });
    }

    const winNodes = [];
    core.items.forEach(it => { if (!it.star) collectWindows(it.e, winNodes); });

    const outRows = [];
    for (const g of kept){
      const base = { ...ctx, env, row: g.rows[0] || { vals:{} }, agg: { rows: g.rows } };
      const vals = {}, arr = [], cols = [];
      core.items.forEach((it, idx) => {
        if (it.star){
          src.cols.forEach(c => {
            cols.push({ name:c.name, type:c.type });
            const v = base.row.vals[c.name];
            vals[c.name] = v; arr.push(v);
          });
          return;
        }
        const name = it.alias || defaultColName(it.e, idx);
        const t = inferType(it.e, env);
        cols.push({ name, type:t });
        const v = evalWithWindows(it.e, base, winNodes, false);
        vals[name] = v; arr.push(v);
      });
      outRows.push({ vals, arr, cols, srcRow: g.rows[0], group: g, env });
    }

    if (winNodes.length){
      for (const wn of winNodes){
        const perGroup = kept.map(g => {
          const c = { ...ctx, env, row: g.rows[0] || { vals:{} }, agg: { rows: g.rows } };
          return { part: wn.over.partitionBy.map(e => evalExpr(e, c)), ord: wn.over.orderBy.map(o => evalExpr(o.e, c)) };
        });
        const wvals = computeWindow(wn, perGroup, kept, ctx, env);
        kept.forEach((g, i) => { g.__win = g.__win || {}; g.__win[wn.__id] = wvals[i]; });
        outRows.forEach((r, i) => {
          const g = kept[i];
          const c = { ...ctx, env, row: g.rows[0] || { vals:{} }, agg: { rows: g.rows }, win: g.__win || {} };
          core.items.forEach((it, idx) => {
            if (it.star) return;
            const name = it.alias || defaultColName(it.e, idx);
            const v = evalWithWindows(it.e, c, winNodes, true);
            r.vals[name] = v; r.arr[idx] = v;
          });
        });
      }
    }

    let rel = { cols: outRows.length ? outRows[0].cols : core.items.map((it, idx) => ({ name: it.alias || defaultColName(it.e, idx), type:'unknown' })), rows: outRows };

    if (core.distinct){
      const seen = new Set();
      rel.rows = rel.rows.filter(r => {
        const k = rel.cols.map((c, i) => sig(r.arr[i])).join('\u0001');
        if (seen.has(k)) return false;
        seen.add(k); return true;
      });
    }
    return rel;
  }

  function resolveGroupExpr(g, core, env){
    if (g.k === 'lit' && typeof g.v === 'number' && Number.isInteger(g.v) && g.type === 'int'){
      const idx = g.v - 1;
      if (idx < 0 || idx >= core.items.length) throw new SqlError(`GROUP BY position ${g.v} is out of range`);
      const it = core.items[idx];
      if (it.star) throw new SqlError('GROUP BY position refers to *');
      return it.e;
    }
    if (g.k === 'col' && !g.qualifier){
      const hit = core.items.find(it => it.alias === g.name);
      if (hit && !hit.star && !env.get(null, g.name)) return hit.e;
    }
    return g;
  }
  function defaultColName(e, idx){
    if (e.k === 'col') return e.name;
    if (e.k === 'func') return e.name;
    if (e.k === 'case') return 'case';
    return '?column?';
  }

  function exprHasAggregate(node){
    let found = false;
    (function walk(n){
      if (!n || typeof n !== 'object' || found) return;
      if (Array.isArray(n)){ n.forEach(walk); return; }
      if (n.k === 'sub' || n.k === 'exists' || n.k === 'inSub') return;
      if (n.k === 'func' && AGGREGATES.has(n.name) && !n.over){ found = true; return; }
      for (const k in n){
        if (k === 'over'){
          if (n.over){
            n.over.orderBy.forEach(o => walk(o.e));
            n.over.partitionBy.forEach(e => walk(e));
          }
          continue;
        }
        walk(n[k]);
      }
    })(node);
    return found;
  }
  function collectWindows(node, out){
    (function walk(n){
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)){ n.forEach(walk); return; }
      if (n.k === 'func' && n.over){
        if (!out.some(w => w.__id === n.__id)) out.push(n);
        return;
      }
      for (const k in n) if (k !== 'over') walk(n[k]);
    })(node);
  }
  function evalWithWindows(node, ctx, winNodes, resolving){
    return evalExpr(node, ctx);
  }

  function computeWindow(wn, perGroup, groups, ctx, env){
    const n = groups.length;
    const out = new Array(n).fill(null);
    const partIdx = new Map();
    perGroup.forEach((p, i) => {
      const k = p.part.map(sig).join('\u0001');
      if (!partIdx.has(k)) partIdx.set(k, []);
      partIdx.get(k).push(i);
    });
    const name = wn.name;
    const ordSpec = wn.over.orderBy;
    for (const [, idxs] of partIdx){
      const sorted = idxs.slice().sort((a, b) => {
        for (let o = 0; o < ordSpec.length; o++){
          const dir = ordSpec[o].dir === 'desc' ? -1 : 1;
          const va = perGroup[a].ord[o], vb = perGroup[b].ord[o];
          const nullsFirst = ordSpec[o].nulls ? ordSpec[o].nulls === 'first' : (dir < 0);
          if (isNull(va) || isNull(vb)){
            if (isNull(va) && isNull(vb)) continue;
            if (isNull(va)) return nullsFirst ? -1 : 1;
            return nullsFirst ? 1 : -1;
          }
          const c = cmpVals(va, vb);
          if (c) return c * dir;
        }
        return 0;
      });

      if (name === 'row_number'){ sorted.forEach((gi, i) => { out[gi] = i + 1; }); continue; }
      if (name === 'rank' || name === 'dense_rank'){
        let rank = 1, dense = 1;
        for (let i = 0; i < sorted.length; i++){
          if (i > 0){
            const changed = ordSpec.some((o, oi) => !eqVals(perGroup[sorted[i]].ord[oi], perGroup[sorted[i-1]].ord[oi]));
            if (changed){ rank = i + 1; dense++; }
          }
          out[sorted[i]] = name === 'rank' ? rank : dense;
        }
        continue;
      }
      if (name === 'lag' || name === 'lead'){
        const off = wn.args.length > 1 ? Number(evalInGroup(wn.args[1], groups[idxs[0]], ctx, env)) : 1;
        const dflt = wn.args.length > 2 ? evalInGroup(wn.args[2], groups[idxs[0]], ctx, env) : null;
        sorted.forEach((gi, i) => {
          const j = name === 'lag' ? i - off : i + off;
          out[gi] = (j < 0 || j >= sorted.length) ? dflt : evalInGroup(wn.args[0], groups[sorted[j]], ctx, env);
        });
        continue;
      }
      const frame = wn.over.frame;
      for (let i = 0; i < sorted.length; i++){
        const gi = sorted[i];
        let lo = 0, hi = sorted.length - 1;
        if (frame){
          lo = boundIdx(frame.start, i, sorted.length);
          hi = boundIdx(frame.end || frame.start, i, sorted.length);
        } else if (ordSpec.length){
          lo = 0; hi = i;
          const ov = perGroup[gi].ord;
          while (hi + 1 < sorted.length && ordSpec.every((o, oi) => eqVals(perGroup[sorted[hi+1]].ord[oi], ov[oi]))) hi++;
        }
        const sub = [];
        for (let k = lo; k <= hi; k++) sub.push(groups[sorted[k]]);
        out[gi] = computeAggOver(name, wn, sub, ctx, env);
      }
    }
    return out;
  }
  function boundIdx(b, i, len){
    switch (b.kind){
      case 'unboundedPreceding': return 0;
      case 'unboundedFollowing': return len - 1;
      case 'current': return i;
      case 'nPreceding': return Math.max(0, i - b.n);
      case 'nFollowing': return Math.min(len - 1, i + b.n);
    }
    return i;
  }
  function evalInGroup(expr, group, ctx, env){
    const c = { db: ctx.db, env, row: group.rows[0] || { vals:{} }, agg: { rows: group.rows } };
    return evalExpr(expr, c);
  }
  function computeAggOver(name, wn, groups, ctx, env){
    const arg = wn.args[0];
    if (name === 'count' && (!arg || arg.k === 'star')) return groups.length;
    const vals = [];
    for (const g of groups){
      const v = evalInGroup(arg, g, ctx, env);
      if (!isNull(v)) vals.push(v);
    }
    switch (name){
      case 'count': {
        if (wn.distinct){ const s = new Set(); vals.forEach(v => s.add(sig(v))); return s.size; }
        return vals.length;
      }
      case 'sum': return vals.length ? vals.reduce((a,b) => a + Number(b), 0) : null;
      case 'avg': return vals.length ? vals.reduce((a,b) => a + Number(b), 0) / vals.length : null;
      case 'min': return vals.length ? vals.reduce((a,b) => cmpVals(a,b) <= 0 ? a : b) : null;
      case 'max': return vals.length ? vals.reduce((a,b) => cmpVals(a,b) >= 0 ? a : b) : null;
    }
    throw new SqlError(`unsupported window function ${name}`);
  }

  /* ---------- ORDER BY ---------- */
  function applyOrder(rel, orderBy, ctx){
    const decorated = rel.rows.map((r, i) => ({ r, i, keys: orderBy.map(o => {
      if (o.e.k === 'lit' && typeof o.e.v === 'number' && Number.isInteger(o.e.v) && o.e.type === 'int'){
        const c = rel.cols[o.e.v - 1];
        return c ? r.arr[rel.cols.indexOf(c)] : null;
      }
      if (o.e.k === 'col' && !o.e.qualifier){
        const idx = rel.cols.findIndex(c => c.name === o.e.name);
        if (idx >= 0) return r.arr[idx];
      }
      const c = { db: ctx.db, env: r.env || ctx.env, row: r.srcRow || r, agg: r.group ? { rows: r.group.rows } : null, outer: ctx };
      return evalExpr(o.e, c);
    }) }));
    decorated.sort((x, y) => {
      for (let o = 0; o < orderBy.length; o++){
        const spec = orderBy[o];
        const dir = spec.dir === 'desc' ? -1 : 1;
        const va = x.keys[o], vb = y.keys[o];
        const nullsFirst = spec.nulls ? spec.nulls === 'first' : (dir < 0);
        if (isNull(va) || isNull(vb)){
          if (isNull(va) && isNull(vb)) continue;
          if (isNull(va)) return nullsFirst ? -1 : 1;
          return nullsFirst ? 1 : -1;
        }
        const c = cmpVals(va, vb);
        if (c) return c * dir;
      }
      return x.i - y.i;
    });
    rel.rows = decorated.map(d => d.r);
    return rel;
  }
  function limitRel(rel, n){
    const k = Number(n);
    if (!isFinite(k) || k < 0) return rel;
    rel.rows = rel.rows.slice(0, k);
    return rel;
  }
  function offsetRel(rel, n){
    const k = Number(n);
    if (!isFinite(k) || k < 0) return rel;
    rel.rows = rel.rows.slice(k);
    return rel;
  }

  /* ---------- statements ---------- */
  engine.run = function(db, sql){
    const out = [];
    for (const s of splitStatements(sql)){
      const ast = parse(s);
      out.push(execStatement(ast, { db, outer: null, env: new Env(null), ctes: new Map() }));
    }
    return out;
  };

  function execStatement(ast, ctx){
    switch (ast.k){
      case 'select': {
        const rel = execSelect(ast, ctx);
        return { type:'select', cols: rel.cols, rows: rel.rows.map(r => rel.cols.map((c, i) => r.arr[i])) };
      }
      case 'insert': {
        const tb = ctx.db.tables[ast.table];
        if (!tb) throw new SqlError(`relation "${ast.table}" does not exist`);
        const cols = ast.cols || tb.cols.map(c => c.name);
        let n = 0;
        for (const vals of ast.rows){
          const row = {};
          tb.cols.forEach(c => { row[c.name] = tb.defaults && c.name in tb.defaults ? castToType(tb.defaults[c.name], c.type) : null; });
          cols.forEach((cn, i) => {
            const c = tb.cols.find(x => x.name === cn);
            row[cn] = c ? castToType(evalExpr(vals[i], ctx), c.type) : evalExpr(vals[i], ctx);
          });
          tb.rows.push(row);
          n++;
        }
        return { type:'insert', count:n };
      }
      case 'insertSelect': {
        const tb = ctx.db.tables[ast.table];
        if (!tb) throw new SqlError(`relation "${ast.table}" does not exist`);
        const rel = execSelect(ast.sel, ctx);
        const cols = ast.cols || rel.cols.map(c => c.name);
        rel.rows.forEach(r => {
          const row = {};
          tb.cols.forEach(c => { row[c.name] = tb.defaults && c.name in tb.defaults ? castToType(tb.defaults[c.name], c.type) : null; });
          cols.forEach((cn, i) => {
            const c = tb.cols.find(x => x.name === cn);
            row[cn] = c ? castToType(r.arr[i], c.type) : r.arr[i];
          });
          tb.rows.push(row);
        });
        return { type:'insert', count: rel.rows.length };
      }
      case 'update': {
        const tb = ctx.db.tables[ast.table];
        if (!tb) throw new SqlError(`relation "${ast.table}" does not exist`);
        const alias = ast.alias || ast.table;
        const env = new Env(ctx.env);
        env.add(alias, tb.cols);
        let n = 0;
        for (const row of tb.rows){
          const c = { ...ctx, env, row: { vals: qualify([row], alias, tb.cols)[0], types:{} }, agg: null };
          if (ast.where && evalExpr(ast.where, c) !== true) continue;
          for (const s of ast.sets){
            const col = tb.cols.find(x => x.name === s.col);
            const v = evalExpr(s.e, c);
            row[s.col] = col ? castToType(v, col.type) : v;
          }
          n++;
        }
        return { type:'update', count:n };
      }
      case 'delete': {
        const tb = ctx.db.tables[ast.table];
        if (!tb) throw new SqlError(`relation "${ast.table}" does not exist`);
        const alias = ast.alias || ast.table;
        const env = new Env(ctx.env);
        env.add(alias, tb.cols);
        const keep = [];
        let n = 0;
        for (const row of tb.rows){
          const c = { ...ctx, env, row: { vals: qualify([row], alias, tb.cols)[0], types:{} }, agg: null };
          if (ast.where && evalExpr(ast.where, c) === true){ n++; continue; }
          keep.push(row);
        }
        tb.rows = keep;
        return { type:'delete', count:n };
      }
      case 'createView': {
        ctx.db.views[ast.name] = { sel: ast.sel };
        return { type:'createView', name: ast.name };
      }
      case 'alterAdd': {
        const tb = ctx.db.tables[ast.table];
        if (!tb) throw new SqlError(`relation "${ast.table}" does not exist`);
        if (!tb.cols.some(c => c.name === ast.col)){
          const ty = typeFromName(ast.type);
          tb.cols.push({ name: ast.col, type: ty });
          const dv = ast.def ? evalExpr(ast.def, ctx) : null;
          if (!tb.defaults) tb.defaults = {};
          tb.defaults[ast.col] = dv;
          tb.rows.forEach(r => { r[ast.col] = castToType(dv, ty); });
        }
        return { type:'alterAdd' };
      }
      case 'begin':
        if (!ctx.db.tx) ctx.db.tx = [{ name:'__begin__', snap: cloneTables(ctx.db) }];
        return { type:'begin' };
      case 'commit':
        ctx.db.tx = null;
        return { type:'commit' };
      case 'rollback':
        if (ctx.db.tx){ const s = ctx.db.tx[0].snap; ctx.db.tx = null; restoreTables(ctx.db, s); }
        return { type:'rollback' };
      case 'savepoint':
        if (!ctx.db.tx) ctx.db.tx = [{ name:'__begin__', snap: cloneTables(ctx.db) }];
        ctx.db.tx.push({ name: ast.name, snap: cloneTables(ctx.db) });
        return { type:'savepoint', name: ast.name };
      case 'rollbackTo': {
        const tx = ctx.db.tx || [];
        const i = tx.map(x => x.name).lastIndexOf(ast.name);
        if (i >= 0){ restoreTables(ctx.db, tx[i].snap); tx.length = i + 1; }
        return { type:'rollbackTo', name: ast.name };
      }
    }
    throw new SqlError('unsupported statement');
  }
  function typeFromName(n){
    const t = String(n).toUpperCase();
    if (t === 'INT' || t === 'INTEGER' || t === 'BIGINT' || t === 'SMALLINT') return 'int';
    if (t === 'NUMERIC' || t === 'DECIMAL' || t === 'REAL' || t === 'DOUBLE' || t === 'FLOAT') return 'num';
    if (t === 'DATE') return 'date';
    if (t === 'TIME') return 'time';
    return 'text';
  }
  function castToType(v, type){
    if (isNull(v)) return null;
    switch (type){
      case 'int': return Math.round(Number(v));
      case 'num': return Number(v);
      case 'text': return String(v);
      case 'date': return v instanceof Date ? v : parseDate(String(v));
      default: return v;
    }
  }

  engine.parse = parse;
  engine.fmtNum = fmtNum;
  engine.decRound = decRound;
  engine.SqlError = SqlError;
  engine.splitStatements = splitStatements;
  return engine;
}

function splitStatements(sql){
  const parts = [];
  let depth = 0, cur = '', inStr = false;
  for (let i = 0; i < sql.length; i++){
    const c = sql[i];
    if (inStr){
      cur += c;
      if (c === "'"){ if (sql[i+1] === "'"){ cur += sql[++i]; } else inStr = false; }
      continue;
    }
    if (c === "'"){ inStr = true; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ';' && depth === 0){ parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts.map(s => s.trim()).filter(Boolean);
}

/* ============================================================
   Table renderer (the house style used by the question bank)
   ============================================================ */
function renderTable(cols, rows){
  const cells = rows.map(r => cols.map((c, i) => {
    const v = r[i];
    if (v === null || v === undefined) return '';
    if (isNum(v)) return fmtNum(v);
    if (v instanceof Date) return v.toISOString().slice(0,10);
    return String(v);
  }));
  const widths = cols.map((c, i) => {
    let w = c.name.length;
    for (const row of cells) if (row[i].length > w) w = row[i].length;
    return w;
  });
  const numeric = cols.map((c, i) => cells.length > 0 && cells.every(row => row[i] === '' || /^-?\d+(\.\d+)?$/.test(row[i])));
  const pad = (s, w, right) => right ? s.padStart(w) : s.padEnd(w);
  const header = cols.map((c, i) => ' ' + pad(c.name, widths[i], numeric[i]) + ' ').join('|');
  const sep = header.split('|').map(s => s.replace(/ /g, '-')).join('+');
  const body = cells.map(row => row.map((s, i) => ' ' + pad(s, widths[i], numeric[i]) + ' ').join('|').replace(/\s+$/, ''));
  return [header, sep].concat(body).concat([`(${rows.length} rows)`]).join('\n');
}

/* ============================================================
   Public API
   ============================================================ */
const SQL = (() => {
  const engine = createEngine();
  return {
    createDb(tables){
      const db = { tables:{}, views:{}, tx:null };
      for (const name in tables){
        const t = tables[name];
        const cols = t.cols.map((c, i) => ({ name:c, type: t.types ? t.types[i] : 'text' }));
        db.tables[name] = {
          cols,
          defaults: {},
          rows: t.rows.map(r => {
            const o = {};
            t.cols.forEach((c, i) => {
              let v = r[i];
              if (cols[i].type === 'date' && typeof v === 'string') v = parseDate(v);
              o[c] = v;
            });
            return o;
          })
        };
      }
      return db;
    },
    run(db, sql){
      return engine.run(db, sql);
    },
    parse: engine.parse,
    renderTable,
    fmtNum,
    decRound,
    SqlError
  };
})();

global.SQL = SQL;
if (typeof module !== 'undefined' && module.exports) module.exports = SQL;

})(typeof globalThis !== 'undefined' ? globalThis : this);
