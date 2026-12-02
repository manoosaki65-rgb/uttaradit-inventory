import { procurementStore } from './procurement-store';
const json = (data: unknown) => Response.json(data);
const error = (message: string, status: number) => Response.json({error: message}, {status});

export type ProcurementProgress = {
  inventory: string;
  assignedTo?: string;
  assignedEmail?: string;
  assignedBy?: string;
  assignedAt?: string;
  acceptedAt?: string;
  acceptedBy?: string;
  requestNo?: string;
  specificationSentAt?: string;
  specificationReturnedAt?: string;
  fileNo?: string;
  projectNo?: string;
  directorSentAt?: string;
  directorReturnedAt?: string;
  fileNo2?: string;
  purchaseOrderNo?: string;
  purchaseOrderDate?: string;
  procurementMethod?: string;
  supplier?: string;
  purchaseAmount?: number | null;
  deliveryDueDate?: string;
  deliveredAt?: string;
  inspectedAt?: string;
  resultSentAt?: string;
  resultReturnedAt?: string;
  sentToFinanceAt?: string;
  note?: string;
  updatedBy?: string;
  updatedAt?: string;
};
type Staff = { id?: string; name: string; email: string; role: 'manager' | 'buyer'; active: boolean };
const INITIAL_BUYER_NAMES = ["นิตยา","นัชชา","หนึ่งฤทัย","กรกนก","มนูศักดิ์","วรายุ","พิมพ์พรรณ","พัทธรินทร์","รัตนาภรณ์","พศกร","พัชราพรรณ","จินตนา","สมฤทัย","สุรชาติ","กัลยารัตน์","พิชญ์สุกานต์","สุชาติ"];


type User = { email?: string; name?: string };
export function procurement(database: D1Database, owner: string) {
const db = procurementStore(database);
const invKey = (value: string) => 'inv-' + value;
const normalizeInventory = (value: unknown) => String(value ?? '').trim().replace(/[–—−]/g, '-').replace(/\s+/g, '').toUpperCase();
const validInventory = (value: string) => /^\d{2}-\d{4,6}$/.test(value);
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const email = (v: unknown) => text(v, 200).toLowerCase();
const date = (v: unknown) => {
  const s = text(v, 10);
  if (!s) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error('กรุณาเลือกวันที่จากปฏิทิน');
  const [y, m, d] = s.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d || y < 2020 || y > 2120) {
    throw new Error('วันที่ไม่ถูกต้อง');
  }
  return s;
};
const todayIso = () => new Date().toISOString();

async function getStaffRows() {
  const all: Staff[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 4; i++) {
    const page = await db.list<Staff>('procurement_staff_v1', { limit: 100, ...(cursor ? { nextToken: cursor } : {}) });
    all.push(...page.items);
    cursor = page.nextToken;
    if (!cursor) break;
  }
  return all;
}
async function managerAllowed(user?: User) {
  const me = email(user?.email);
  if (me === owner) return true;
  if (!me) return false;
  const staff = await getStaffRows();
  return staff.some(s => s.active && s.role === 'manager' && email(s.email) === me);
}
function staffAllowed(user: User | undefined, record: ProcurementProgress) {
  const me = email(user?.email);
  if (!me) return false;
  if (record.assignedEmail) return email(record.assignedEmail) === me;
  // A verified signed-in profile name may match an unlinked roster entry.
  return Boolean(user?.name && text(user.name, 140) === record.assignedTo);
}
async function findProgress(inventory: string): Promise<ProcurementProgress | null> {
  const [found] = await db.get<ProcurementProgress>('procurement_progress_v1', [invKey(inventory)], { consistent: true });
  return found;
}
async function patchProgress(inventory: string, change: Partial<ProcurementProgress>) {
  const id = invKey(inventory);
  if (!await findProgress(inventory)) {
    // Chosen ID is stable across requests, preventing parallel duplicate records.
    await db.tx.add('procurement_progress_v1', [{ id, inventory }]);
  }
  const [updated] = await db.tx.update('procurement_progress_v1', [
    { id, record: change }
  ], { patch: true });
  return updated;
}
async function listProgress() {
  const records: ProcurementProgress[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 12; i++) {
    const page = await db.list<ProcurementProgress>('procurement_progress_v1', {
      limit: 250,
      ...(cursor ? { nextToken: cursor } : {}),
    });
    records.push(...page.items);
    cursor = page.nextToken;
    if (!cursor) break;
  }
  return json({ items: records, hasMore: Boolean(cursor), manualTracking: true });
}
async function listStaff() {
  let staff = await getStaffRows();
  // Populate the initial roster only when no staff exists; never overwrite edits.
  if (staff.length === 0) {
    await db.add('procurement_staff_v1', INITIAL_BUYER_NAMES.map(name => ({
      name, email: '', role: 'buyer' as const, active: true,
      updatedAt: todayIso(), updatedBy: 'initial-roster'
    })));
    staff = await getStaffRows();
  }
  return json({ items: staff.filter(s => s.active !== false).sort((a,b) => a.name.localeCompare(b.name,'th')) });
}
async function saveStaff(body: unknown, user?: User) {
  if (!await managerAllowed(user)) return error('เฉพาะหัวหน้าจัดซื้อหรือผู้ดูแลเท่านั้นที่จัดการรายชื่อได้',403);
  const b = (body || {}) as Record<string,unknown>;
  const id = text(b.id, 100);
  const name = text(b.name, 140);
  const memberEmail = email(b.email);
  const role: Staff['role'] = b.role === 'manager' ? 'manager' : 'buyer';
  if (!name || name.length < 2) return error('กรุณาระบุชื่อเจ้าหน้าที่',400);
  if (memberEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(memberEmail)) return error('รูปแบบอีเมลไม่ถูกต้อง',400);
  if (role === 'manager' && email(user?.email) !== owner) return error('ผู้ดูแลระบบเท่านั้นที่แต่งตั้งหัวหน้าได้',403);
  const all = await getStaffRows();
  if (all.some(s => s.name === name && s.id !== id)) return error('มีชื่อนี้อยู่ในรายชื่อแล้ว',409);
  if (memberEmail && all.some(s => email(s.email) === memberEmail && s.id !== id)) return error('อีเมลนี้เชื่อมกับเจ้าหน้าที่อื่นแล้ว',409);
  const record = { name, email: memberEmail, role, active: b.active !== false, updatedAt: todayIso(), updatedBy: email(user?.email) };
  if (id) {
    if (!all.some(s => s.id === id)) return error('ไม่พบเจ้าหน้าที่',404);
    const [ok] = await db.tx.update('procurement_staff_v1',[{ id, record }],{ patch: true });
    return ok ? json({ok:true,id}) : error('บันทึกรายชื่อไม่สำเร็จ',409);
  }
  const [createdId] = await db.add('procurement_staff_v1',[record]);
  return createdId ? json({ok:true,id:createdId}) : error('เพิ่มรายชื่อไม่สำเร็จ',500);
}
async function assignProgress(body: unknown, user?: User) {
  if (!await managerAllowed(user)) return error('เฉพาะหัวหน้าจัดซื้อหรือผู้ดูแลเท่านั้นที่มอบหมายงานได้',403);
  const b = (body || {}) as Record<string,unknown>;
  const inventory = normalizeInventory(b.inventory);
  const staffId = text(b.staffId, 100);
  if (!validInventory(inventory)) return error('เลข Inventory ไม่ถูกต้อง',400);
  const [person] = await db.get<Staff>('procurement_staff_v1',[staffId]);
  if (!person || person.active === false || person.role !== 'buyer') return error('กรุณาเลือกชื่อเจ้าหน้าที่จัดซื้อจากรายการ',400);
  const old = await findProgress(inventory);
  if (old?.assignedTo === person.name && email(old.assignedEmail) === email(person.email)) return json({ok:true,inventory,unchanged:true});
  const ok = await patchProgress(inventory,{
    inventory,
    assignedTo: person.name,
    assignedEmail: email(person.email),
    assignedAt: todayIso(),
    assignedBy: email(user?.email),
    acceptedAt: '',
    acceptedBy: '',
    updatedAt: todayIso(),
    updatedBy: email(user?.email),
  });
  return ok ? json({ok:true,inventory}) : error('มอบหมายงานไม่สำเร็จ กรุณาโหลดข้อมูลใหม่',409);
}
async function acceptProgress(body: unknown, user?: User) {
  const b = (body || {}) as Record<string,unknown>;
  const inventory = normalizeInventory(b.inventory);
  if (!validInventory(inventory)) return error('เลข Inventory ไม่ถูกต้อง',400);
  const old = await findProgress(inventory);
  if (!old?.assignedTo) return error('ยังไม่มีการมอบหมายงานนี้',400);
  if (!staffAllowed(user,old)) return error('บัญชีนี้ไม่ตรงกับเจ้าหน้าที่ที่ได้รับมอบหมาย กรุณาให้หัวหน้าตรวจสอบรายชื่อและอีเมล',403);
  if (old.acceptedAt) return json({ok:true,alreadyAccepted:true});
  const ok = await patchProgress(inventory,{
    acceptedAt: todayIso(),
    acceptedBy: email(user?.email),
    updatedAt: todayIso(),
    updatedBy: email(user?.email),
  });
  return ok ? json({ok:true}) : error('ยืนยันรับงานไม่สำเร็จ',409);
}
const dateFields = [
  'specificationSentAt','specificationReturnedAt','directorSentAt','directorReturnedAt',
  'purchaseOrderDate','deliveryDueDate','deliveredAt','inspectedAt',
  'resultSentAt','resultReturnedAt','sentToFinanceAt',
] as const;
const textFields = [
  'requestNo','fileNo','projectNo','fileNo2','purchaseOrderNo','procurementMethod','supplier','note',
] as const;
async function saveProgressDetails(body: unknown, user?: User) {
  const b = (body || {}) as Record<string,unknown>;
  const inventory = normalizeInventory(b.inventory);
  if (!validInventory(inventory)) return error('เลข Inventory ไม่ถูกต้อง',400);
  const old = await findProgress(inventory);
  if (!old?.assignedTo) return error('ให้หัวหน้าจัดซื้อมอบหมายเจ้าหน้าที่ก่อน',400);
  const isManager = await managerAllowed(user);
  if (!isManager && !staffAllowed(user,old)) return error('แก้ไขได้เฉพาะเจ้าหน้าที่ผู้รับมอบหมายหรือหัวหน้าจัดซื้อ',403);
  if (!old.acceptedAt && !isManager) return error('กรุณาติ๊กยืนยันรับงานก่อนบันทึกข้อมูลจัดซื้อ',400);
  const patch: Partial<ProcurementProgress> = {};
  try {
    for (const k of dateFields) {
      if (Object.prototype.hasOwnProperty.call(b,k)) patch[k] = date(b[k]);
    }
  } catch(cause) { return error(cause instanceof Error ? cause.message : 'วันที่ไม่ถูกต้อง',400); }
  for (const k of textFields) {
    if (Object.prototype.hasOwnProperty.call(b,k)) patch[k] = text(b[k],k==='note'?2000:250);
  }
  if (Object.prototype.hasOwnProperty.call(b,'purchaseAmount')) {
    const amount = b.purchaseAmount === '' || b.purchaseAmount == null ? null : Number(b.purchaseAmount);
    if (amount !== null && (!Number.isFinite(amount)|| amount < 0 || amount > 100000000000)) return error('วงเงินจัดซื้อไม่ถูกต้อง',400);
    patch.purchaseAmount = amount;
  }
  if (patch.deliveredAt && patch.purchaseOrderDate && patch.deliveredAt < patch.purchaseOrderDate) return error('วันที่ส่งมอบต้องไม่ก่อนวันที่ใบสั่งซื้อ',400);
  if (patch.inspectedAt && patch.deliveredAt && patch.inspectedAt < patch.deliveredAt) return error('วันที่ตรวจรับต้องไม่ก่อนวันที่ส่งมอบ',400);
  patch.updatedAt = todayIso();
  patch.updatedBy = email(user?.email);
  const ok = await patchProgress(inventory,patch);
  return ok ? json({ok:true}) : error('บันทึกข้อมูลจัดซื้อไม่สำเร็จ',409);
}

return {listProgress, listStaff, saveStaff, assignProgress, acceptProgress, saveProgressDetails};
}
