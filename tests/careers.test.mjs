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
 assert.ok(registeredProfile.safeParse({...profile,email:'',country:''}).success);
 assert.ok(registeredProfile.safeParse({...profile,education:[{...profile.education[0],
  qualification:'Diploma',institution:'',field:'',start:'',end:'',graduationYear:'',current:false,achievements:''}]}).success);
 assert.equal(registeredProfile.safeParse({...profile,country:'',preferences:{...profile.preferences,arrangements:['on-site']}}).success,false);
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
 assert.equal(normalizeProviderJob('jooble',{...jooble,company:''}).company,'Company not listed');
 const longList=normalizeProviderJob('himalayas',{...himalayas,locationRestrictions:[...Array(80).fill('Canada'),'Nigeria']});
 assert.deepEqual(longList.countries,['CA','NG']);
 assert.equal(normalizeProviderJob('himalayas',{...himalayas,locationRestrictions:[''] }),null);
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
 assert.match(app,/const CareersDashboard = dynamic\([\s\S]*?loading: \(\) => <DiamondLoader mode="content"/);
 const dashboard=readFileSync(new URL('../src/components/careers/CareersDashboard.tsx',import.meta.url),'utf8');
 assert.match(dashboard,/import \{DiamondLoader\} from '@\/components\/DiamondLoader'/);
 assert.match(dashboard,/if\(!data&&\(!initialLoaded\|\|!availabilityKnown\)\)\{\s*if\(error\)return[\s\S]*?return <main className="careers-loading-region"><DiamondLoader mode="content" size="medium" message="Loading Careers"/);
 assert.doesNotMatch(dashboard,/Checking Careers availability/);
 assert.match(dashboard,/Careers could not be loaded/);
 assert.match(dashboard,/role="alert">\{error\}/);
 assert.match(dashboard,/disabled=\{busy\} onClick=\{\(\)=>void run\(\(\)=>refresh\(true\)\.then\(\(\)=>\{\}\)\)\}>Retry/);
 const unavailable=dashboard.indexOf('if(!data.available)');
 const tabs=dashboard.lastIndexOf('{sectionNav}');
 assert.ok(unavailable>=0&&tabs>unavailable,'the workspace navigation must render only after availability is confirmed');
 assert.match(dashboard,/AI EARN Careers is coming soon/);
 assert.match(dashboard,/Careers is under maintenance/);
 assert.match(dashboard,/href="\/dashboard"/);
 const request=dashboard.slice(dashboard.indexOf('async function careerRequest'),dashboard.indexOf('function JobCard'));
 assert.match(request,/deadlineSignal\(payload\?REQUEST_DEADLINES\.browserMutation:REQUEST_DEADLINES\.browserRead\)/);
 assert.match(dashboard,/cvRecord\.safeParse\(row\.cv\)/,'saved CV JSON must be validated before it reaches render code');
 assert.match(dashboard,/new Map<string,\{value:CareerRead;expiresAt:number\}>\(\)/,'the section cache must be local to the mounted, authenticated dashboard');
 assert.match(dashboard,/expiresAt:Date\.now\(\)\+20_000/,'section data reuse must have a short freshness bound');
 assert.match(dashboard,/setCVDrafts\(current=>\(\{\.\.\.current,\[item\.id\]:cv\}\)\)/,'unsaved CV edits must survive section navigation');
 assert.match(dashboard,/careers-inline-loading/,'section changes must use a localized loading state after initial load');
 assert.match(dashboard,/AI EARN intelligently refines your professional information to create a tailored CV\. Review and personalize your CV before downloading\. Each successful generation costs \{data\.fees\.cv\} Diamonds\./);
 assert.match(dashboard,/Find jobs for \{discovered\.title\}/);
 assert.match(dashboard,/<strong>Local Jobs<\/strong>/);
 assert.match(dashboard,/<strong>International Remote Jobs<\/strong>/);
 assert.match(dashboard,/selectedProviders\.some\(provider=>Boolean\(data\?\.providers\[provider\]\)\)/,'scan availability follows the configured backend provider flags');
 assert.match(dashboard,/disabled=\{!agree\|\|!scanHasCoverage/,'unsupported coverage cannot start a paid scan');
 const landing=readFileSync(new URL('../src/app/careers/page.tsx',import.meta.url),'utf8');
 assert.match(landing,/local opportunities in your selected country and international remote roles/);
 assert.match(landing,/Gemini processes extracted CV text/,'the third-party AI privacy disclosure remains in the public Careers terms');
 assert.doesNotMatch(landing,/local roles in Nigeria/,'general job coverage copy must not claim all local coverage is Nigeria-specific');
 const route=readFileSync(new URL('../src/app/api/careers/route.ts',import.meta.url),'utf8');
 assert.match(route,/careers_change',\{p_user:user,p_action:body\.action/);
 assert.match(route,/careers_allow_extraction/);
 assert.match(route,/careers_begin/);
 assert.match(route,/careersRead\(user/);
 assert.match(readFileSync(new URL('../src/components/careers/CareersErrorBoundary.tsx',import.meta.url),'utf8'),/Careers could not display this page/);
});

test('Available Jobs is an automatic profile-independent daily feed',()=>{
 const localFile=p=>readFileSync(new URL(p,import.meta.url),'utf8');
 const component=localFile('../src/components/careers/AvailableJobs.tsx');
 const route=localFile('../src/app/api/careers/available/route.ts');
 const migration=localFile('../supabase/migrations/202611260006_careers_daily_job_feed.sql');
 assert.match(component,/useEffect\(\(\)=>\{if\(active\)void load\(\);\}/);
 assert.match(component,/dailyResults\.set\(key/);
 assert.match(component,/method:'POST'/);
 assert.doesNotMatch(component,/CareerProfile|profile\?|country|arrangement|employment type|Browse free jobs|categories/);
 assert.match(component,/No new vacancies are available right now\./);
 assert.match(component,/visibleJobs\.map\(renderJob\)/);
 assert.match(route,/p_user:user,p_testing:testing,p_allocate:true/);
 assert.doesNotMatch(route,/p_country|p_category|p_term|p_arrangement|p_type|careerProfile|careers_read/);
 assert.match(migration,/available_selections/);
 assert.match(migration,/hashtextextended\(p_user::text\|\|':'\|\|today::text\|\|':'\|\|fingerprint,0\)/);
 assert.match(migration,/limit 500/);
 assert.match(migration,/not exists\(select 1 from careers_private\.discoveries d where d\.user_id=p_user and d\.fingerprint=j\.fingerprint\)/);
 assert.doesNotMatch(migration,/p_country|p_category|p_term|p_arrangement|p_type/);
});
