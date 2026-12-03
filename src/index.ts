import { authorize, getUser, matchesKey, signOut, type AuthEnv } from './auth';
import { procurement } from './procurement';
import { readApi } from './read-api.mjs';

interface Env extends AuthEnv { DB: D1Database; ASSETS: Fetcher; INVENTORY_FILING_LOOKUP_KEY?: string }
type Row = { id: string; seq: number; item: string; unit: string; inventory: string; keyed: string; day: number; month: number; year: number; category: string; fund: string; fundYear: string; amount: number; note: string; officer: string; source: string };
const json = (data: unknown, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
const error = (message: string, status: number) => json({error:message},status);
const J = json;
const body = async (request: Request) => request.json<any>().catch(() => ({}));

async function loadRows(database: D1Database) {
  const {results} = await database.prepare(`SELECT CAST(id AS TEXT) AS id,seq,item,unit,inventory_no AS inventory,keyed,
    received_day AS day,received_month AS month,received_year AS year,category,fund,
    fund_year AS fundYear,amount,note,officer,source FROM inventory_test_register WHERE status='active'`).all<Row>();
  return results;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const external = await readApi(request, env);
      if (external) return external;
      return await handle(request,env);
    } catch {
      return error('บันทึกหรือโหลดข้อมูลไม่สำเร็จ',500);
    }
  },
};

async function handle(request: Request, env: Env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const query = Object.fromEntries(url.searchParams);
    if (request.method !== 'GET' && request.headers.get('Origin') !== url.origin) return error('Invalid origin',403);
    if (path === '/api/_healthcheck' && request.method === 'GET') return json({message:'Success'});
    if (path === '/api/filing-lookup' && request.method === 'GET') {
      const credential = request.headers.get('Authorization') ?? '';
      if (!credential.startsWith('Bearer ') || !matchesKey(credential.slice(7), env.INVENTORY_FILING_LOOKUP_KEY)) {
        return error('Unauthorized', 401);
      }
      const number = query.inventory?.trim() ?? '';
      if (!/^[0-9]{2}-[0-9]{3,6}$/.test(number)) return error('Invalid inventory number', 400);
      const item = await env.DB.prepare(`SELECT inventory_no AS inventory, item, unit, officer
        FROM inventory_test_register WHERE inventory_no = ? AND status = 'active'`).bind(number).first();
      return json({ items: item ? [item] : [], source: 'Cloudflare Inventory' });
    }
    const user = await getUser(request,env);
    if (path === '/inventory-test-login' || path === '/inventory-test-login/') {
      return Response.redirect(new URL('/',url),302);
    }
    if (!path.startsWith('/api/') && request.method === 'GET') {
      return user ? env.ASSETS.fetch(request) : Response.redirect(new URL('/login/',url),302);
    }
    if (path === '/api/session' && request.method === 'GET') return json({user});
    if (path === '/api/session' && request.method === 'POST') return authorize(await body(request) ?? {},env);
    if (path === '/api/session' && request.method === 'DELETE') return signOut();
    if (!user) return error('กรุณาเข้าสู่ระบบ',401);
    const owner = env.INVENTORY_OWNER_EMAIL?.toLowerCase() ?? '';
    if (path.startsWith('/api/current') && request.method !== 'GET' && user.email !== owner) {
      return error('เฉพาะผู้ดูแลทะเบียนเท่านั้น',403);
    }
    if (path.startsWith('/api/procurement')) {
      const service = procurement(env.DB,owner);
      if (request.method === 'GET' && path === '/api/procurement') return service.listProgress();
      if (request.method === 'GET' && path === '/api/procurement/staff') return service.listStaff();
      if (request.method === 'POST') {
        const handlers = {'/api/procurement/staff':service.saveStaff,'/api/procurement/assign':service.assignProgress,
          '/api/procurement/accept':service.acceptProgress,'/api/procurement/details':service.saveProgressDetails};
        const handler = handlers[path as keyof typeof handlers];
        if (handler) return handler(await body(request),user);
      }
      return error('Not found',404);
    }
    if (request.method === 'GET' && path === '/api/current') {
      const allRows = await loadRows(env.DB);
    const q=(query.q||'').trim().toLowerCase();
    const seqFilter=String(query.seq||'').trim();
    const itemFilter=String(query.item||'').trim().toLowerCase();
    const unitFilter=String(query.unit||'').trim();
    const inventoryFilter=String(query.inventory||'').trim().toLowerCase();
    const keyedFilter=String(query.keyed||'').trim().toLowerCase();
    const dayFilter=String(query.day||'').trim();
    const monthFilter=String(query.month||'').trim();
    const yearFilter=String(query.year||'').trim();
    const categoryFilter=String(query.category||'').trim();
    const fundFilter=String(query.fund||'').trim();
    const fundYearFilter=String(query.fundYear||'').trim();
    const amountFilter=String(query.amount||'').trim().replace(/,/g,'');
    const noteFilter=String(query.note||'').trim().toLowerCase();
    const officerFilter=String(query.officer||'').trim();
    const normalizedYear=(value:number)=>String(value<100?value:value%100);
    const found=allRows.filter(r=>{
      if(q&&!Object.values(r).join(' ').toLowerCase().includes(q))return false;
      if(seqFilter&&!String(r.seq??'').includes(seqFilter))return false;
      if(itemFilter&&!String(r.item||'').toLowerCase().includes(itemFilter))return false;
      if(unitFilter&&String(r.unit||'').trim()!==unitFilter)return false;
      if(inventoryFilter&&!String(r.inventory||'').toLowerCase().includes(inventoryFilter))return false;
      if(keyedFilter&&!String(r.keyed||'').toLowerCase().includes(keyedFilter))return false;
      if(dayFilter&&String(Number(r.day))!==dayFilter)return false;
      if(monthFilter&&String(Number(r.month))!==monthFilter)return false;
      if(yearFilter&&normalizedYear(Number(r.year))!==yearFilter)return false;
      if(categoryFilter&&String(r.category||'').trim()!==categoryFilter)return false;
      if(fundFilter&&String(r.fund||'').trim()!==fundFilter)return false;
      if(fundYearFilter&&String(r.fundYear||'').trim()!==fundYearFilter)return false;
      if(amountFilter&&!String(Number(r.amount)||0).includes(amountFilter))return false;
      if(noteFilter&&!String(r.note||'').toLowerCase().includes(noteFilter))return false;
      if(officerFilter&&String(r.officer||'').trim()!==officerFilter)return false;
      return true;
    });
    const dateKey=(r:{day:number;month:number;year:number})=>{const y=r.year<100?2500+r.year:r.year;return y*10000+r.month*100+r.day;};
    found.sort((x,y)=>dateKey(x)-dateKey(y)||x.seq-y.seq);
    const pageSize=Math.min(5000,Math.max(1,Number(query.pageSize||5000)));
    const pages=Math.max(1,Math.ceil(found.length/pageSize));
    const requested=query.page?Number(query.page):pages;
    const page=Math.min(Math.max(1,requested),pages);
    const filterOptions={
      years:[...new Set(allRows.map(r=>normalizedYear(Number(r.year))).filter(Boolean))].sort(),
      months:[...new Set(allRows.map(r=>Number(r.month)).filter(v=>v>=1&&v<=12))].sort((a,b)=>a-b),
      units:[...new Set(allRows.map(r=>String(r.unit||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'th')),
      categories:[...new Set(allRows.map(r=>String(r.category||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'th')),
      funds:[...new Set(allRows.map(r=>String(r.fund||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'th')),
      fundYears:[...new Set(allRows.map(r=>String(r.fundYear||'').trim()).filter(Boolean))].sort(),
      officers:[...new Set(allRows.map(r=>String(r.officer||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'th')),
    };
    return json({items:found.slice((page-1)*pageSize,page*pageSize),total:found.length,page,pages,masterTotal:allRows.length,filterOptions,source:'Master Inventory เดียว'});
    }
    if (request.method === 'GET' && path === '/api/print-range') {
    const isoKey=(value:string|undefined)=>{if(!value)return null;const [y,m,d]=value.split('-').map(Number);if(!y||!m||!d)return null;return (y+543)*10000+m*100+d;};
    const receivedDateKey=(r:{day:number;month:number;year:number})=>{const rawYear=Number(r.year);const y=rawYear<100?2500+rawYear:rawYear<2400?rawYear+543:rawYear;return y*10000+Number(r.month)*100+Number(r.day);};
    const keyedDateKey=(r:{keyed:string})=>{const text=String(r.keyed||'').trim();let match=text.match(/^(\\d{4})-(\\d{2})-(\\d{2})/);if(match){const rawYear=Number(match[1]);const y=rawYear<2400?rawYear+543:rawYear;return y*10000+Number(match[2])*100+Number(match[3]);}match=text.match(/^(\\d{1,2})\/(\\d{1,2})\/(\\d{2,4})/);if(match){const rawYear=Number(match[3]);const y=rawYear<100?2500+rawYear:rawYear<2400?rawYear+543:rawYear;return y*10000+Number(match[2])*100+Number(match[1]);}return null;};
    const from=isoKey(query.from); const to=isoKey(query.to); const basis=query.basis==='keyed'?'keyed':'received';
    if(from===null||to===null||from>to)return error('ช่วงวันที่ไม่ถูกต้อง',400);
    const rowKey=(r:Row)=>basis==='keyed'?keyedDateKey(r):receivedDateKey(r);
    // Reprint from the current unified register; daily snapshots are archival and may contain obsolete amounts.
    const rows=await loadRows(env.DB);
    const items=rows.filter(row=>{const key=rowKey(row);return key!==null&&key>=from&&key<=to;}).sort((x,y)=>(rowKey(x)??0)-(rowKey(y)??0)||x.seq-y.seq);
    return json({items,total:items.length,basis,from:query.from,to:query.to,source:'unified-master'});

    }
    if (request.method === 'POST' && path === '/api/current/import') {
      const input = await body(request);
      const rows = input.rows as Row[];
      if (!Array.isArray(rows) || !rows.length || rows.length > 200 ||
          rows.some(row => !row.inventory || !Number.isFinite(Number(row.amount)))) return error('ข้อมูลนำเข้าไม่ถูกต้อง',400);
      const previous = await loadRows(env.DB);
      const currentKeys = new Set(previous.map(row => row.inventory));
      const keys = new Set(rows.map(row => row.inventory));
      if (keys.size !== rows.length) return error('เลข Inventory ซ้ำ',400);
      const affected = previous.filter(row => keys.has(row.inventory));
      const instructions = rows.map(row => env.DB.prepare(`INSERT INTO inventory_test_register
        (seq,item,unit,inventory_no,keyed,received_day,received_month,received_year,category,fund,fund_year,amount,note,officer,source)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(inventory_no) DO UPDATE SET seq=excluded.seq,item=excluded.item,
        unit=excluded.unit,keyed=excluded.keyed,received_day=excluded.received_day,received_month=excluded.received_month,
        received_year=excluded.received_year,category=excluded.category,fund=excluded.fund,fund_year=CASE WHEN TRIM(COALESCE(inventory_test_register.fund_year,'')) <> '' THEN inventory_test_register.fund_year ELSE excluded.fund_year END,
        amount=excluded.amount,note=excluded.note,officer=excluded.officer,source=excluded.source,updated_at=CURRENT_TIMESTAMP`).bind(
          row.seq,row.item,row.unit,row.inventory,row.keyed,row.day,row.month,row.year,row.category,row.fund,"70",
          Number(row.amount),row.note??'',row.officer??'',String(input.source??'')));
      await env.DB.batch([env.DB.prepare('INSERT INTO inventory_test_imports(source_name,row_count,backup_json) VALUES(?,?,?)')
        .bind(String(input.source??''),rows.length,JSON.stringify(affected)),...instructions]);
      const all = await loadRows(env.DB);
      const {day,month,year} = rows[0];
      const items = all.filter(row => row.day===day && row.month===month && row.year===year).sort((a,b)=>a.seq-b.seq);
      const added = rows.filter(row => !currentKeys.has(row.inventory)).length;
      return json({items,total:items.length,currentTotal:all.length,added,updated:rows.length-added});
    }
    const m = path.match(/^\/api\/current\/(\d+)$/);
    if (m && request.method === 'PUT') {
      const id=Number(m[1]); const old=await env.DB.prepare(`SELECT * FROM inventory_test_register WHERE id=?`).bind(id).first<any>();
      if(!old) return J({error:'not found'},404);
      const p=await body(request);
      const allowed:any={seq:'seq',item:'item',unit:'unit',inventory:'inventory_no',keyed:'keyed',day:'received_day',month:'received_month',year:'received_year',category:'category',fund:'fund',fundYear:'fund_year',amount:'amount',note:'note',officer:'officer',source:'source'};
      const sets:string[]=[]; const vals:any[]=[];
      for(const [k,c] of Object.entries(allowed)) if(k in p){sets.push(`${c}=?`); vals.push(p[k]);}
      if(!sets.length) return J({ok:true});
      vals.push(id); await env.DB.prepare(`UPDATE inventory_test_register SET ${sets.join(',')},updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(...vals).run(); return J({ok:true});
    }
    if (m && request.method === 'DELETE') {
      const id=Number(m[1]); const old=await env.DB.prepare(`SELECT * FROM inventory_test_register WHERE id=?`).bind(id).first<any>();
      if(!old) return J({error:'not found'},404);
      await env.DB.batch([env.DB.prepare(`INSERT INTO inventory_test_deleted_archive(original_id,seq,item,unit,inventory_no,keyed,received_day,received_month,received_year,category,fund,fund_year,amount,note,officer,source,delete_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(old.id,old.seq,old.item,old.unit,old.inventory_no,old.keyed,old.received_day,old.received_month,old.received_year,old.category,old.fund,old.fund_year,old.amount,old.note,old.officer,old.source,'deleted from current'),
      env.DB.prepare(`DELETE FROM inventory_test_register WHERE id=?`).bind(id)]); return J({ok:true,archived:true});
    }

    return new Response('Not Found',{status:404});
}
