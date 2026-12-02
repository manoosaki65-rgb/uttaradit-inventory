import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {readApi} from '../src/read-api.mjs';
const sqlite=new DatabaseSync(':memory:');
sqlite.exec(readFileSync(process.env.INVENTORY_SNAPSHOT || new URL('../../backups/inventory-d1-before.sql',import.meta.url),'utf8'));
const snapshot=()=>createHash('sha256').update(JSON.stringify(sqlite.prepare('SELECT * FROM inventory_test_register ORDER BY id').all())).digest('hex');
const before=snapshot();let statements=0;
const DB={
  prepare(sql) {
    assert.match(sql,/^SELECT\b/i,'API must execute SELECT only');statements++;
    let args=[];
    const s={bind(...v){args=v;return s;},async first(){return sqlite.prepare(sql).get(...args)??null;},async all(){return {results:sqlite.prepare(sql).all(...args)};}};
    return s;
  },async batch(list){return Promise.all(list.map(s=>s.all()));},
};
const token='a'.repeat(43);
const env={DB,INVENTORY_READ_TOKEN_SHA256:createHash('sha256').update(token).digest('hex')};
async function call(path, options={}) {
  const r=await readApi(new Request('https://inventory.example'+path,{headers:{Authorization:'Bearer '+token},...options}),env);
  return {status:r.status,headers:r.headers,data:await r.json()};
}
test('missing, wrong token and cookie alone cannot read, no database queries',async()=>{
 const initial=statements;
 for(const headers of [{},{Authorization:'Bearer '+'b'.repeat(43)},{Cookie:'__Host-inventory_session=fake'}]) assert.equal((await call('/api/v1/inventory',{headers})).status,401);
 assert.equal(initial,statements);
 assert.equal((await readApi(new Request('https://inventory.example/api/current'),env)),null);
});
test('all write methods rejected before database access, even with correct token',async()=>{
 const initial=statements;
 for(const method of ['POST','PUT','PATCH','DELETE','OPTIONS','HEAD'])assert.equal((await call('/api/v1/inventory',{method})).status,405);
 assert.equal(initial,statements);
});
test('paginated full register exactly matches existing snapshot, without duplicates',async()=>{
 const items=[];let page=1,pages=1;
 do {const r=await call('/api/v1/inventory?pageSize=500&page='+page);assert.equal(r.status,200);assert.equal(r.data.total,4891);pages=r.data.pages;items.push(...r.data.items);page++;}while(page<=pages);
 assert.equal(items.length,4891);assert.equal(new Set(items.map(r=>r.id)).size,4891);
 assert.equal((await call('/api/v1/inventory?page=10000')).data.items.length,0);
});
const sample=sqlite.prepare("SELECT * FROM inventory_test_register WHERE status='active' AND received_year=69 AND received_month=12 AND received_day=2 ORDER BY id LIMIT 1").get();
for(const [param,column] of [['inventory','inventory_no'],['item','item'],['unit','unit'],['fund','fund']]) {
 test('search '+param+' matches direct SELECT',async()=>{
  const value=sample[column];const params=new URLSearchParams({[param]:value,pageSize:'500'});
  const result=await call('/api/v1/inventory?'+params);assert.equal(result.status,200);
  const expected=sqlite.prepare(`SELECT count(*) n FROM inventory_test_register WHERE status='active' AND instr(${column},?)>0`).get(value).n;
  assert.equal(result.data.total,expected);assert.ok(result.data.total>0);
 });
}
test('funding year 70, 2570 and 2027 normalize consistently',async()=>{
 const results=await Promise.all(['70','2570','2027'].map(fundYear=>call('/api/v1/inventory?'+new URLSearchParams({fundYear}))));
 const n=sqlite.prepare("SELECT count(*) n FROM inventory_test_register WHERE status='active' AND fund_year IN ('70','2570','2027')").get().n;
 for(const r of results){assert.equal(r.status,200);assert.equal(r.data.total,n);}assert.ok(n>0);
});
test('fiscal year 2570 uses receiving date, including October boundary',async()=>{
 const r=await call('/api/v1/inventory?fiscalYear=2570');
 const n=sqlite.prepare("SELECT count(*) n FROM inventory_test_register WHERE status='active' AND received_year=69 AND received_month>=10 OR status='active' AND received_year=70 AND received_month<10").get().n;
 assert.equal(r.data.total,n);assert.ok(n>0);
});
test('daily list, date filter, date range and summary agree with direct SQL',async()=>{
 const expected=sqlite.prepare("SELECT count(*) n,round(sum(amount),2) amount FROM inventory_test_register WHERE status='active' AND received_year=69 AND received_month=12 AND received_day=2").get();
 for(const url of ['/api/v1/daily?date=2026-12-02','/api/v1/inventory?receivedDate=2026-12-02','/api/v1/inventory?from=2026-12-02&to=2026-12-02']){
  const r=await call(url);assert.equal(r.status,200);assert.equal(r.data.total,expected.n);assert.ok(r.data.items.every(x=>x.receivedDate==='2026-12-02'));
 }
 const summary=await call('/api/v1/summary?receivedDate=2026-12-02');assert.equal(summary.data.total,expected.n);assert.equal(summary.data.totalAmount,expected.amount);
 const all=await call('/api/v1/summary');assert.equal(all.data.total,4891);assert.equal(all.data.totalAmount,1496740959.34);
});
test('AND filters and free text search agree',async()=>{
 const params=new URLSearchParams({inventory:sample.inventory_no,item:sample.item,unit:sample.unit,fund:sample.fund,fiscalYear:'2570',receivedDate:'2026-12-02'});
 assert.equal((await call('/api/v1/inventory?'+params)).data.total,1);
 assert.ok((await call('/api/v1/inventory?'+new URLSearchParams({q:sample.inventory_no}))).data.total>=1);
});
test('SQL injection and LIKE wildcards are literal searches',async()=>{
 for(const inventory of ["' OR 1=1 --",'%','_','\\']){
  const r=await call('/api/v1/inventory?'+new URLSearchParams({inventory}));assert.equal(r.status,200);
  assert.equal(r.data.total,sqlite.prepare("SELECT count(*) n FROM inventory_test_register WHERE status='active' AND instr(inventory_no,?)>0").get(inventory).n);
 }
});
test('invalid dates, parameters, pagination and years rejected',async()=>{
 for(const query of ['receivedDate=2026-02-30','receivedDate=2569-12-02','from=2026-12-02&to=2026-12-01','page=NaN','page=1.5','page=0','pageSize=501','pageSize=-1','fiscalYear=abc','fundYear=1','inventory=','item='+ 'a'.repeat(201),'unknown=x','page=1&page=2','receivedDate=2026-12-02&from=2026-12-01','date=2026-12-02']) assert.equal((await call('/api/v1/inventory?'+query)).status,400,query);
 assert.equal((await call('/api/v1/daily')).status,400);
 assert.equal((await call('/api/v1/daily?date=2026-12-02&to=2026-12-02')).status,400);
 assert.equal((await call('/api/v1/does-not-exist')).status,404);
});
test('no-match response and cache headers; underlying records unchanged',async()=>{
 const r=await call('/api/v1/inventory?inventory=NO-SUCH-INVENTORY-123456789');assert.equal(r.data.total,0);assert.deepEqual(r.data.items,[]);
 assert.equal(r.headers.get('Cache-Control'),'no-store');assert.equal(snapshot(),before);
});
