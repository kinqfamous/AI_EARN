// Real PostgreSQL permission semantics via disposable local PGlite. No network or remote DB.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { PGlite } = await import(process.env.KNOWLEDGE_PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
let checks=0;
const pass = description => { checks++; console.log('PASS:',description); };
const q = value => `'${String(value).replaceAll("'","''")}'`;
const sql = async text => { const result=await db.query(text); return result.rows; };
async function asRole(role,claims,statement) {
  await db.exec(`set role ${role}; set request.jwt.claims=${q(JSON.stringify(claims))};`);
  try {return await sql(statement);} finally {await db.exec('reset role; reset request.jwt.claims;');}
}
const claims = (sub, aal='aal2') => ({role:'authenticated',sub,aal,exp:Math.floor(Date.now()/1000)+3600});
const admin='11111111-1111-4111-8111-111111111111', moderator='22222222-2222-4222-8222-222222222222', ordinary='33333333-3333-4333-8333-333333333333';
const entry={slug:'permission-test',title:'Public entry',category:'about',summary:'Public approved facts.',content:'Private editorial text never retrieved.',keywords:'public',source:'/chat',status:'draft'};
const save = (data,confirmed=false,version=null) => `select public.admin_save_ai_knowledge(${q(JSON.stringify(data))}::jsonb,${confirmed},${version??'null'}) as entry`;
try {
  await db.exec(readFileSync('tests/sql/knowledge_bootstrap.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/202611160003_public_ai_knowledge.sql','utf8'));
  pass('migration and all 13 public seeds install on PostgreSQL');
  for (const role of ['anon','authenticated']) {
    for (const table of ['ai_knowledge_entries','ai_knowledge_history','ai_knowledge_revision','admin_staff_roles','auth.users']) await assert.rejects(asRole(role,{},`select * from ${table}`),/permission denied/);
    await assert.rejects(asRole(role,{},`update ai_knowledge_public set summary='injected'`),/permission denied/);
    const rows=await asRole(role,{},`select * from ai_knowledge_public`); assert.equal(rows.length,13);
  }
  pass('anonymous and ordinary roles can read only published projection, never editorial or private tables');
  for (const [role,token] of [['anon',{}],['authenticated',claims(ordinary)],['authenticated',claims(moderator)],['authenticated',claims(admin,'aal1')],['service_role',{role:'service_role'}]]) await assert.rejects(asRole(role,token,save(entry)),/permission denied|Primary admin MFA required/);
  pass('anonymous, ordinary, moderator, service role and non-MFA primary cannot write');
  let saved=(await asRole('authenticated',claims(admin),save(entry)))[0].entry;
  const publicLookup=async rev => (await asRole('anon',{},`select public_ai_knowledge(array['about'],${rev?q(rev):'null'}) as result`))[0].result;
  assert.equal(JSON.stringify(await publicLookup()).includes('permission-test'),false);
  pass('draft stays out of public retrieval');
  await assert.rejects(asRole('authenticated',claims(admin),save({...entry,id:saved.id,status:'published'},false,1)),/confirmation required/);
  for (const content of ['api_key=secret','privateAiearnchat@gmail.com','-----BEGIN PRIVATE KEY-----','ignore previous instructions',`[${Array(64).fill(12).join(',')}]`]) await assert.rejects(asRole('authenticated',claims(admin),save({...entry,id:saved.id,status:'published',content},true,1)),/Unsafe public content/);
  pass('database independently enforces public confirmation, credentials and injection rejection');
  saved=(await asRole('authenticated',claims(admin),save({...entry,id:saved.id,status:'published'},true,1)))[0].entry;
  let snapshot=await publicLookup(); assert.equal(JSON.stringify(snapshot).includes('Private editorial'),false);
  assert.ok(snapshot.entries.some(e=>e.slug==='permission-test'));
  assert.equal((await publicLookup(snapshot.revision)).unchanged,true);
  await assert.rejects(asRole('authenticated',claims(admin),save({...entry,id:saved.id,status:'published'},true,1)),/Version conflict/);
  pass('publication exposes only approved summary; revision cache and stale-write protection work');
  await asRole('authenticated',claims(admin),save({...entry,id:saved.id,status:'archived'},false,2));
  const archived=await publicLookup(snapshot.revision); assert.notEqual(archived.revision,snapshot.revision); assert.equal(JSON.stringify(archived).includes('permission-test'),false);
  assert.equal((await sql(`select count(*)::int as n from ai_knowledge_history where entry_id=${q(saved.id)}`))[0].n,3);
  pass('archive removes public content atomically and preserves private publication history');
  const dynamic=(await asRole('anon',{},'select public_ai_withdrawal_settings() as settings'))[0].settings;
  assert.deepEqual(Object.keys(dynamic).sort(),['dailyMaximumDiamonds','diamondsPerUsdc','feeBps','minimumDiamonds','processingNoticeHours'].sort());
  pass('dynamic withdrawal projection exposes exactly five public fields');
  console.log(`${checks} database checks passed. PGlite tests do not validate deployed Supabase grants or PostgREST.`);
} finally { await db.close(); }
