// External integration surface. Never call legacy write handlers from this module.
const TABLE = 'inventory_test_register'; // Confirmed active production table; do not migrate.
const YEAR = '(CASE WHEN received_year < 100 THEN received_year + 1957 WHEN received_year > 2400 THEN received_year - 543 ELSE received_year END)';
const DATE = `printf('%04d-%02d-%02d', ${YEAR}, received_month, received_day)`;
const FY = `(${YEAR} + CASE WHEN received_month >= 10 THEN 544 ELSE 543 END)`;
const FUND_YEAR = "(CASE WHEN trim(fund_year) GLOB '[0-9][0-9]' THEN CAST(fund_year AS INTEGER)+2500 WHEN trim(fund_year) GLOB '[0-9][0-9][0-9][0-9]' THEN CASE WHEN CAST(fund_year AS INTEGER)<2400 THEN CAST(fund_year AS INTEGER)+543 ELSE CAST(fund_year AS INTEGER) END ELSE NULL END)";
const COLUMNS = `CAST(id AS TEXT) AS id, seq, inventory_no AS inventory, item, unit, keyed,
  received_day AS day, received_month AS month, received_year AS year, ${DATE} AS receivedDate,
  category, fund, fund_year AS fundYear, ${FY} AS fiscalYear, amount, note, officer, source`;
const response = (data, status = 200, extra = {}) => Response.json(data, {status, headers: {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra,
}});
const bad = message => { throw new Error(message); };
function integer(value, name, min, max) {
  if (!/^\d+$/.test(value ?? '')) bad(`Invalid ${name}`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) bad(`Invalid ${name}`);
  return n;
}
function date(value, name) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) bad(`Invalid ${name}: use YYYY-MM-DD (CE)`);
  const d = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value || Number(value.slice(0,4)) < 1900 || Number(value.slice(0,4)) > 2200) bad(`Invalid ${name}`);
  return value;
}
function year(value, name) {
  const y = integer(value, name, 0, 2700);
  if (value.length === 2) return y + 2500;
  if (value.length !== 4 || y < 1900) bad(`Invalid ${name}`);
  return y < 2400 ? y + 543 : y;
}
function filters(params, daily) {
  const allowed = new Set(['q','inventory','item','unit','fund','fundYear','fiscalYear','receivedDate','from','to','date','page','pageSize']);
  for (const [name] of params) {
    if (!allowed.has(name)) bad(`Unknown parameter: ${name}`);
    if (params.getAll(name).length !== 1) bad(`Repeated parameter: ${name}`);
  }
  if (!daily && params.has('date')) bad('date is only supported by /daily; use receivedDate');
  if (daily && (!params.get('date') || params.has('receivedDate') || params.has('from') || params.has('to'))) bad('Daily requires date; do not combine with other dates');
  const clauses = ["status = 'active'"]; const args = [];
  const add = (sql, ...values) => {clauses.push(sql); args.push(...values);};
  for (const [name, column] of [['inventory','inventory_no'],['item','item'],['unit','unit'],['fund','fund']]) {
    if (!params.has(name)) continue;
    const value = params.get(name).trim();
    if (!value || value.length > 200) bad(`Invalid ${name}`);
    // D1 limits LIKE patterns to 50 bytes; Thai item names often exceed that.
    add(`instr(lower(${column}), lower(?)) > 0`, value);
  }
  if (params.has('q')) {
    const q = params.get('q').trim(); if (!q || q.length > 200) bad('Invalid q');
    const columns = ['inventory_no','item','unit','fund','note','officer'];
    add('(' + columns.map(c => `instr(lower(${c}), lower(?)) > 0`).join(' OR ') + ')', ...columns.map(() => q));
  }
  if (params.has('fundYear')) add(`${FUND_YEAR} = ?`, year(params.get('fundYear'),'fundYear'));
  if (params.has('fiscalYear')) add(`${FY} = ?`, year(params.get('fiscalYear'),'fiscalYear'));
  const received = daily ? params.get('date') : params.get('receivedDate');
  if (received !== null) {
    if (params.has('from') || params.has('to')) bad('Use receivedDate or from/to, not both');
    add(`${DATE} = ?`, date(received, daily ? 'date' : 'receivedDate'));
  }
  for (const [name, op] of [['from','>='],['to','<=']]) if(params.has(name)) add(`${DATE} ${op} ?`, date(params.get(name), name));
  if(params.has('from') && params.has('to') && params.get('from') > params.get('to')) bad('from must not be after to');
  const page = params.has('page') ? integer(params.get('page'),'page',1,1000000) : 1;
  const pageSize = params.has('pageSize') ? integer(params.get('pageSize'),'pageSize',1,500) : 100;
  return {where:'WHERE '+clauses.join(' AND '), args, page, pageSize};
}
async function authenticated(request, env) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('Authorization') ?? '');
  if (!match || !/^[a-f0-9]{64}$/.test(env.INVENTORY_READ_TOKEN_SHA256 ?? '')) return false;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(match[1]));
  const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
  let diff = 0; for(let i=0;i<64;i++) diff |= hex.charCodeAt(i) ^ env.INVENTORY_READ_TOKEN_SHA256.charCodeAt(i);
  return diff === 0;
}
export async function readApi(request, env) {
  const url = new URL(request.url); const path = url.pathname;
  if (path !== '/api/v1' && !path.startsWith('/api/v1/')) return null;
  if (!await authenticated(request, env)) return response({error:'Unauthorized'},401,{'WWW-Authenticate':'Bearer realm="inventory-read"'});
  if(request.method !== 'GET') return response({error:'Read-only API: only GET is allowed'},405,{Allow:'GET'});
  if(!['/api/v1/inventory','/api/v1/daily','/api/v1/summary'].includes(path)) return response({error:'Not found'},404);
  let f;try {f=filters(url.searchParams,path==='/api/v1/daily');} catch(e) {return response({error:e.message},400);}
  const {where,args,page,pageSize}=f;
  try {
    if(path==='/api/v1/summary') {
      const summary=await env.DB.prepare(`SELECT COUNT(*) AS total, ROUND(COALESCE(SUM(amount),0),2) AS totalAmount,
        COUNT(DISTINCT unit) AS unitCount, MIN(${DATE}) AS firstReceivedDate, MAX(${DATE}) AS lastReceivedDate FROM ${TABLE} ${where}`).bind(...args).first();
      return response({...summary, source:'Cloudflare Inventory', readOnly:true});
    }
    // A D1 batch gives count and items the same read snapshot.
    const [count,rows]=await env.DB.batch([
      env.DB.prepare(`SELECT COUNT(*) AS total FROM ${TABLE} ${where}`).bind(...args),
      env.DB.prepare(`SELECT ${COLUMNS} FROM ${TABLE} ${where} ORDER BY ${YEAR}, received_month, received_day, seq, id LIMIT ? OFFSET ?`).bind(...args,pageSize,(page-1)*pageSize),
    ]);
    const total=count.results[0].total;
    return response({items:rows.results,total,page,pageSize,pages:Math.max(1,Math.ceil(total/pageSize)),source:'Cloudflare Inventory',readOnly:true});
  } catch {return response({error:'Inventory read failed'},500);}
}
