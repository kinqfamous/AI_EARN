import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readFile} from 'node:fs';
import {promisify} from 'node:util';
import {PDFDocument} from 'pdf-lib';
import {cvRecord,emptyProfile,registeredProfile} from '../src/lib/careers/schema.ts';
import {providerSelection,rankJob,safeJobUrl} from '../src/lib/careers/matching.ts';
import {normalizeProviderJob} from '../src/lib/careers/provider-normalization.ts';
import {renderPDF} from '../src/lib/careers/pdf.ts';

const profile={...emptyProfile('private@example.test'),name:'Sofia Pérez',country:'NG',level:'Entry-level professional',
 title:'Software developer',skills:['Python','SQL'],years:2};
const local={...profile.preferences,arrangements:['on-site'],countries:['NG'],titles:['Software engineer']};
const remote={...local,arrangements:['remote'],international:true};
const himalayas={guid:'example-guid',title:'Software Engineer',companyName:'Example',applicationLink:'https://himalayas.app/companies/example/jobs/software-engineer',
 locationRestrictions:['Nigeria'],employmentType:'Full Time',categories:['Python','SQL'],description:'<b>Work with Python</b>'};
const jooble={id:5,title:'Software engineer',company:'Example',location:'Lagos',snippet:'On-site role with SQL',link:'https://ng.jooble.org/jdp/5',type:'Full-time'};

test('registration accepts a career without formal work and rejects private extraneous fields',()=>{
 assert.ok(registeredProfile.safeParse(profile).success);
 assert.equal(registeredProfile.safeParse({...profile,years:-1}).success,false);
 assert.equal(registeredProfile.safeParse({...profile,governmentId:'not collected'}).success,false);
 assert.equal(registeredProfile.safeParse({...profile,email:'broken'}).success,false);
});

test('country and arrangement select only relevant providers',()=>{
 assert.deepEqual(providerSelection(profile,local),['jooble']);
 assert.deepEqual(providerSelection(profile,remote),['himalayas']);
 assert.deepEqual(providerSelection(profile,{...local,countries:['CA']}),[]);
 assert.deepEqual(providerSelection({...profile,country:'CA'},{...remote,countries:['CA']}),['himalayas']);
 assert.deepEqual(providerSelection(profile,{...local,arrangements:[]}),[]);
});

test('normalizes official provider response shapes and rejects unsafe URLs',()=>{
 const a=normalizeProviderJob('himalayas',himalayas), b=normalizeProviderJob('jooble',jooble);
 assert.deepEqual(a.countries,['NG']);assert.equal(a.arrangement,'remote');assert.equal(a.description,'Work with Python');
 assert.equal(b.arrangement,'on-site');assert.equal(b.publishedAt,null);
 assert.equal(normalizeProviderJob('himalayas',{...himalayas,applicationLink:'https://example.com/job'}),null);
 assert.equal(normalizeProviderJob('jooble',{...jooble,link:'javascript:alert(1)'}),null);
 assert.equal(normalizeProviderJob('jooble',{...jooble,snippet:'Role information unknown'}).arrangement,null);
 assert.equal(safeJobUrl('https://person:password@example.com'),null);
});

test('matching filters known restrictions and accurately labels unconfirmed eligibility',()=>{
 const job=normalizeProviderJob('himalayas',himalayas);
 assert.ok(rankJob(job,profile,remote).score>=70);
 assert.ok(rankJob(job,profile,remote).explanations.some(x=>/Confirm work authorization/.test(x)));
 assert.equal(rankJob(job,{...profile,country:'CA'},remote),null);
 assert.equal(rankJob(job,profile,local),null);
 assert.equal(rankJob({...job,expiryDate:1,expiresAt:'2020-01-01T00:00:00Z'},profile,remote),null);
 assert.equal(rankJob({...job,requiredSkills:['React']},profile,remote),null);
 assert.equal(rankJob({...job,minimumYears:4},profile,remote),null);
 assert.equal(rankJob({...job,sponsorship:false},profile,{...remote,sponsorship:'required'}),null);
 assert.equal(rankJob({...job,title:'Night nurse',skills:[]},profile,remote),null);
 assert.equal(normalizeProviderJob('himalayas',{...himalayas,locationRestrictions:[]}).worldwide,true);
 assert.equal(normalizeProviderJob('himalayas',{...himalayas,locationRestrictions:undefined}).worldwide,false);
});

test('CV exports with embedded selectable text over multiple pages',async()=>{
 const nodeRead=promisify(readFile);
 const font=await nodeRead(new URL('../public/careers-assets/DejaVuSans.ttf',import.meta.url));
 const cv=cvRecord.parse({name:profile.name,profession:'Software Engineer',template:'Modern',language:'Spanish',
  contact:{email:profile.email,phone:'',location:'Lagos, Nigeria',linkedin:'',portfolio:''},
  summary:'Diseño de software, análisis y documentación.',sections:[{heading:'Experiencia',lines:Array.from({length:40},(_,i)=>
   'Experiencia '+i+': desarrollé documentación técnica y mantuve software, con información clara para los equipos de trabajo. '.repeat(4))}]});
 const bytes=await renderPDF(cv,new Uint8Array(font).buffer);
 const pdf=await PDFDocument.load(bytes);
 assert.ok(pdf.getPageCount()>1);
 const engine=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const task=engine.getDocument({data:bytes.slice(),verbosity:0});
 try{
  const rendered=await task.promise;const first=await (await rendered.getPage(1)).getTextContent();
  assert.match(first.items.map(x=>x.str).join(' '),/Sofia Pérez/);
  assert.match(first.items.map(x=>x.str).join(' '),/Diseño de software/);
 }finally{await task.destroy();}
});

test('public and private entry points expose no provider keys or private CVs',()=>{
 const localFile=p=>readFileSync(new URL(p,import.meta.url),'utf8');
 const landing=localFile('../src/app/careers/page.tsx');
 assert.match(landing,/canonical:url/);
 assert.match(landing,/'@type':'WebPage'/);
 assert.doesNotMatch(landing,/JobPosting|HIMALAYAS_API_KEY|JOOBLE_NG_API_KEY/);
 const api=localFile('../src/app/api/careers/route.ts');
 assert.match(api,/requireUser\(request\)/);
 assert.match(api,/createSignedUrl\(upload.path,60/);
 assert.match(api,/isAllowedMutationOrigin\(request\)/);
 assert.doesNotMatch(localFile('../src/components/careers/CareersDashboard.tsx'),/HIMALAYAS_API_KEY|JOOBLE_NG_API_KEY/);
});

test('Careers workspace is isolated from dashboard fallback and availability screens hide workspace tabs',()=>{
 const app=readFileSync(new URL('../src/components/App.tsx',import.meta.url),'utf8');
 assert.match(app,/pathname !== '\/careers\/workspace'.*<Dashboard/s);
 const dashboard=readFileSync(new URL('../src/components/careers/CareersDashboard.tsx',import.meta.url),'utf8');
 const unavailable=dashboard.indexOf('if(!data.available)');
 const tabs=dashboard.indexOf('aria-label="Careers sections"');
 assert.ok(unavailable>=0&&tabs>unavailable,'the workspace navigation must render only after availability is confirmed');
 assert.match(dashboard,/AI EARN Careers is coming soon/);
 assert.match(dashboard,/Careers is under maintenance/);
 assert.match(dashboard,/href="\/dashboard"/);
});
