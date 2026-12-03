import { confirmInventoryWrite, getInventoryDraft, InventoryWriteError, prepareInventoryWrite } from './inventory-write.mjs';

const headers = { 'Cache-Control':'no-store' };
const json = (data, status = 200) => Response.json(data, { status, headers });
const escape = text => String(text).replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const dateFields = { day:{ type:'integer' }, month:{ type:'integer' }, year:{ type:'integer', description:'ปีรับ พ.ศ. สองหลัก เช่น 69' } };
const properties = {
  inventory:{ type:'string' }, item:{ type:'string' }, unit:{ type:'string' }, keyed:{ type:'string' },
  ...dateFields, category:{ type:'string' }, fund:{ type:'string' }, fundYear:{ type:'string', description:'เช่น 2570 หรือ 70' },
  amount:{ type:'number' }, note:{ type:'string' }, officer:{ type:'string' },
};
const valuesSchema = { type:'object', properties, additionalProperties:false };
const sandboxNumber = /^\d{2}-ZTEST[A-Z0-9-]*$/i;
export function inventoryWriteTarget(env) {
  if (env.INVENTORY_WRITE_PRODUCTION === 'enabled') return { db:env.DB, production:true };
  if (env.INVENTORY_WRITE_SANDBOX) return { db:env.INVENTORY_WRITE_SANDBOX, production:false };
  return null;
}

async function verifyTarget({ db, production }) {
  const markerTable = production ? 'inventory_write_production_marker' : 'inventory_write_sandbox_marker';
  const marker = await db?.prepare(`SELECT id FROM ${markerTable} WHERE id=1`).first().catch(() => null);
  if (!marker?.id) throw new InventoryWriteError(503, production ? 'production_binding_unverified' : 'sandbox_binding_unverified');
}

async function prepareDraft(target, input) {
  await verifyTarget(target);
  const { db, production } = target;
  const { operation, id, values } = input;
  if (operation === 'edit') {
    const record = await db.prepare('SELECT inventory_no FROM inventory_test_register WHERE id=?').bind(id ?? null).first();
    if (!record || sandboxNumber.test(record.inventory_no) === production) {
      throw new InventoryWriteError(404, production ? 'inventory_not_found' : 'sandbox_record_not_found');
    }
  }
  if ((operation === 'add' || values?.inventory !== undefined) && sandboxNumber.test(String(values?.inventory ?? '').trim()) === production) {
    throw new InventoryWriteError(400, production ? 'test_inventory_number_rejected' : 'sandbox_number_must_start_with_year_and_ZTEST');
  }
  return { ...(await prepareInventoryWrite(db, input)), sandbox:!production };
}

export const inventoryWriteTools = [
  {
    name:'prepare_add_inventory',
    description:'เตรียมเพิ่มรายการจำลองในฐาน Sandbox แยก เลขต้องขึ้นต้นด้วยปีและ -ZTEST เช่น 70-ZTEST01 ส่ง confirmationUrl ให้ผู้ใช้ยืนยันบนเว็บ',
    inputSchema:{ type:'object', properties:{ values:{ ...valuesSchema, required:['inventory','item','unit','day','month','year'] } }, required:['values'], additionalProperties:false },
  },
  {
    name:'prepare_edit_inventory',
    description:'เตรียมแก้รายการจำลองใน Sandbox ตาม ID ที่ได้รับหลังยืนยันเพิ่ม รองรับปีแหล่งเงิน ส่ง confirmationUrl ให้ผู้ใช้ยืนยันบนเว็บ',
    inputSchema:{ type:'object', properties:{ id:{ type:'integer', minimum:1 }, values:valuesSchema }, required:['id','values'], additionalProperties:false },
  },
];

export function inventoryToolsFor(target) {
  if (!target?.production) return inventoryWriteTools;
  return inventoryWriteTools.map((tool, index) => ({
    ...tool,
    description: index === 0
      ? 'สร้างร่างเพิ่มรายการในทะเบียน Inventory จริง ส่ง confirmationUrl ให้เจ้าของตรวจและกดยืนยันในเว็บ ก่อนกดยืนยันจะไม่มีการเพิ่มรายการ'
      : 'สร้างร่างแก้ทะเบียน Inventory จริงตาม ID ที่ได้จากเครื่องมือค้นหา รองรับปีแหล่งเงิน ส่ง confirmationUrl ให้เจ้าของตรวจและกดยืนยันในเว็บ',
  }));
}

export async function callInventoryWriteTool(name, args, { target, actor, origin }) {
  if (!inventoryWriteTools.some(tool => tool.name === name)) return null;
  try {
    const result = await prepareDraft(target, { actor, origin, values:args?.values, id:args?.id, operation:name === 'prepare_add_inventory' ? 'add' : 'edit' });
    return { content:[{ type:'text', text:JSON.stringify(result) }], structuredContent:result };
  } catch (error) {
    if (!(error instanceof InventoryWriteError)) throw error;
    return { isError:true, content:[{ type:'text', text:error.message }] };
  }
}

const html = (content, production, status = 200) => new Response(
  '<!doctype html><html lang="th"><meta charset="utf-8"><title>ยืนยันการบันทึก Inventory</title>' +
  '<main><h1>ยืนยันการบันทึก Inventory</h1><p>' +
  (production ? 'ทะเบียน Inventory จริง' : 'ฐานทดสอบ Sandbox สำหรับข้อมูลจำลอง') + '</p>' + content + '</main></html>',
  { status, headers:{ ...headers, 'Content-Type':'text/html; charset=utf-8', 'Referrer-Policy':'same-origin',
    'Content-Security-Policy':"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" } },
);
const fieldNames = {
  inventory:'เลข Inventory', item:'รายการ', unit:'หน่วยงาน', keyed:'วันที่หน่วยงานคีย์',
  day:'วันรับ', month:'เดือนรับ', year:'ปีรับ', category:'หมวด', fund:'แหล่งเงิน',
  fundYear:'ปีแหล่งเงิน', amount:'วงเงิน', note:'หมายเหตุ', officer:'เจ้าหน้าที่',
};

export async function inventoryWriteRoute(request, env, getUser) {
  const url = new URL(request.url);
  const match = /^\/inventory-confirm\/([0-9a-f-]{36})$/.exec(url.pathname);
  const draftRoute = url.pathname === '/api/v1/inventory/write-drafts';
  if (!match && !draftRoute) return null;
  const target = inventoryWriteTarget(env);
  if (!target) return json({ error:'not_found' }, 404);
  const { db, production } = target;
  const user = await getUser(request, env);
  if (!user && match && request.method === 'GET') {
    return html('<p>เข้าสู่ระบบด้วยบัญชีเจ้าของ แล้วกลับมาเปิดหน้านี้อีกครั้ง</p><a href="/login/" target="_blank" rel="noopener noreferrer">เข้าสู่ระบบ</a>', production, 401);
  }
  if (!user || user.email !== env.INVENTORY_OWNER_EMAIL?.toLowerCase()) return json({ error:'owner_required' }, 403);
  if (request.method !== 'GET' && request.headers.get('Origin') !== url.origin) return json({ error:'invalid_origin' }, 403);
  try {
    if (draftRoute && request.method === 'POST') {
      const { operation, id, values } = (await request.json()) ?? {};
      return json(await prepareDraft(target, { operation, id, values, actor:user.email, origin:url.origin }), 201);
    }
    if (match && request.method === 'GET') {
      await verifyTarget(target);
      const draft = await getInventoryDraft(db, match[1], user.email);
      const rows = Object.entries(draft.after).filter(([key, value]) => !draft.before || draft.before[key] !== value)
        .map(([key, value]) => `<tr><th scope="row">${escape(fieldNames[key])}</th><td>${escape(draft.before?.[key] ?? '')}</td><td>${escape(value ?? '')}</td></tr>`).join('');
      return html(`<p>เลข Inventory ${escape(draft.after.inventory)}</p><table><thead><tr><th>ช่องข้อมูล</th><th>เดิม</th><th>ใหม่</th></tr></thead><tbody>${rows}</tbody></table>
        <form method="post"><button name="decision" value="confirm">ยืนยันบันทึกจริง</button></form>`, production);
    }
    if (match && request.method === 'POST') {
      if ((await request.formData()).get('decision') !== 'confirm') return json({ error:'confirmation_required' }, 400);
      await verifyTarget(target);
      const result = await confirmInventoryWrite(db, match[1], user.email);
      return html(`<p>บันทึกแล้ว รหัสรายการ ${escape(result.id)}</p><a href="/">กลับทะเบียน</a>`, production);
    }
    return json({ error:'method_not_allowed' }, 405);
  } catch (error) {
    if (error instanceof InventoryWriteError) return json({ error:error.message }, error.status);
    if (error instanceof SyntaxError || error instanceof TypeError && request.method === 'POST' && match) {
      return json({ error:'invalid_request' }, 400);
    }
    throw error;
  }
}
