export interface AuthEnv {
  INVENTORY_ACCOUNT_HASHES?: string;
  INVENTORY_SESSION_SIGNING_KEY?: string;
  INVENTORY_OWNER_EMAIL?: string;
}

const sessionCookie = '__Host-inventory_session';
const lifetime = 14 * 24 * 60 * 60;
const encoder = new TextEncoder();

export function matchesKey(input: string, key?: string) {
  if (!key || input.length !== key.length) return false;
  const actual = encoder.encode(input);
  const expected = encoder.encode(key);
  let difference = actual.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) difference |= (actual[i] ?? 0) ^ expected[i];
  return difference === 0;
}

function accounts(env: AuthEnv): Record<string, string> {
  return JSON.parse(env.INVENTORY_ACCOUNT_HASHES || '{}');
}

function encode(value: string | Uint8Array) {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function signature(payload: string, accountHash: string, secret: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload + '.' + accountHash))));
}

export async function getUser(request: Request, env: AuthEnv) {
  const value = request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(sessionCookie + '='))?.slice(sessionCookie.length + 1);
  if (!value || value.length > 1024 || !env.INVENTORY_SESSION_SIGNING_KEY) return null;
  const [payload, proof, extra] = value.split('.');
  if (!payload || !proof || extra !== undefined) return null;
  try {
    const decoded = atob(payload.replaceAll('-', '+').replaceAll('_', '/'));
    const { email, expires } = JSON.parse(decoded);
    if (typeof email !== 'string' || !Number.isSafeInteger(expires) || expires <= Date.now()) return null;
    const hash = accounts(env)[email];
    if (typeof hash !== 'string' || !matchesKey(proof, await signature(payload, hash, env.INVENTORY_SESSION_SIGNING_KEY))) return null;
    return { email };
  } catch {
    return null;
  }
}

export async function authorize(input: {email?: unknown; password?: unknown}, env: AuthEnv) {
  const headers = new Headers({'Cache-Control':'no-store'});
  const reject = () => Response.json({error:'อีเมลหรือรหัสผ่านไม่ถูกต้อง'}, {status:401, headers});
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (!email || email.length > 254 || !password || password.length > 256 || !env.INVENTORY_SESSION_SIGNING_KEY) return reject();
  const accountHash = accounts(env)[email];
  // Accounts are provisioned with independently generated 256-bit passwords.
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(password));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  if (typeof accountHash !== 'string' || !matchesKey(hash, accountHash)) return reject();
  const payload = encode(JSON.stringify({email, expires:Date.now() + lifetime * 1000}));
  const proof = await signature(payload, accountHash, env.INVENTORY_SESSION_SIGNING_KEY);
  headers.set('Set-Cookie', `${sessionCookie}=${payload}.${proof}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${lifetime}`);
  return Response.json({ok:true}, {headers});
}

export function signOut() {
  return Response.json({ok:true}, {headers:{
    'Cache-Control':'no-store',
    'Set-Cookie': `${sessionCookie}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
  }});
}
