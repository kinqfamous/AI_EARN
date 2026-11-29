import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { browser, origin, setup } from './helpers/campaign-browser.mjs';

const baseline = process.env.CAREERS_VISUAL_BASELINE === '1';
const screenshots = process.env.CAREERS_SCREENSHOTS;
const profile = {
  name:'Jordan Example', title:'Operations analyst', email:'jordan@example.test', phone:'', country:'NG',
  region:'', city:'Lagos', linkedin:'', portfolio:'', level:'Entry-level professional', industry:'Operations', years:1,
  background:'Process improvement and reporting.', objectives:'', experience:[],
  education:[{qualification:"Bachelor's degree",institution:'Example University',field:'Business Administration',start:'',end:'',graduationYear:'',current:false,achievements:''}],
  certifications:[], skills:['Data analysis','Process mapping'], professionalSkills:[], softSkills:[], tools:[],
  languages:[], projects:[], awards:[], accomplishments:[],
  preferences:{titles:[],industries:[],countries:['NG'],cities:[],arrangements:['remote','on-site'],types:['full-time'],
    relocate:false,international:false,authorization:[],sponsorship:'unspecified',salary:'',currency:'',period:'',availability:''},
};
const cvId = '11111111-1111-4111-8111-111111111111';
const cv = {
  id:cvId, cv:{name:profile.name,profession:profile.title,template:'Professional',language:'English',
    contact:{email:profile.email,phone:'',location:'Lagos, NG',linkedin:'',portfolio:''},
    summary:profile.background,sections:[{heading:'Skills',lines:profile.skills}]},
};
const vacancy = {
  fingerprint:'a'.repeat(64),status:'discovered',notes:'',source:'available',
  job:{provider:'himalayas',id:'fixture-remote',title:'Operations analyst — supply and customer operations',company:'Example Studio',
    location:'Nigeria, Ghana',countries:['NG','GH'],arrangement:'remote',type:'full-time',salary:'',
    description:'Work with operations and customer teams to improve reporting and delivery processes.',
    url:'https://himalayas.app/companies/example/jobs/analyst'},
};
const localVacancy = {
  ...vacancy,fingerprint:'b'.repeat(64),
  job:{...vacancy.job,provider:'jooble',id:'fixture-local',company:'Example Services',title:'Finance and administration associate',
    location:'Lagos, Nigeria',countries:['NG'],arrangement:'on-site',type:'contract',url:'https://ng.jooble.org/finance-associate'},
};
const actions = {
  profile: baseline?'Profile':'Career Profile', available: baseline?'Discover':'Available Jobs',
  discover: baseline?'Discover':'Personalized Discovery', cv: baseline?'My CV':'CV Management',
  jobs: baseline?'My Jobs':'Saved Jobs',
};
const now = () => performance.now();
const ms = started => Math.round(now()-started);

async function journey(width, dark, record = false) {
  const { page, context, state } = await setup(width,dark);
  let activeProfile = null;
  let saved = [];
  let registeredCharges = 0;
  let balance = 60;
  let cvRows = [];
  let latestOperation;
  let browsingError = false;
  let calls = [];
  let measured = {};
  const name = (section) => page.getByRole('navigation',{name:'Careers sections'}).getByRole('button',{name:actions[section],exact:true});
  const heading = (label) => page.getByRole('heading',{name:label,exact:true});
  const shot = async label => {
    if (!record || !screenshots) return;
    const folder=join(screenshots,baseline?'before':'after');
    await mkdir(folder,{recursive:true});
    await page.screenshot({path:join(folder,`${width}-${dark?'dark':'light'}-${label}.jpg`),type:'jpeg',quality:86,animations:'disabled'});
  };
  const checkLayout = async (section) => {
    const document = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      width: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      dark: Boolean(document.querySelector('.dark-mode')),
    }));
    assert.ok(document.width<=document.viewport+2,`${width} ${section} overflowed to ${document.width}`);
    assert.equal(document.dark,dark);
  };
  const goto = async section => {
    const paths={available:'',profile:'profile',discover:'discover',cv:'cv',jobs:'jobs'};
    await page.goto(origin+'/careers/workspace'+(paths[section]?'?section='+paths[section]:''));
    await name(section).waitFor();
  };
  const metadata = (data) => ({state:'live',available:true,availableJobsEnabled:true,registered:Boolean(activeProfile),
    entitled:Boolean(activeProfile),balance:String(balance),fees:{registration:10,cv:10,scan:10},tier:'Free',limit:5,
    providers:{jooble:true,himalayas:true},pdfBytes:5242880,pdfPages:10,data});
  await context.route(url=>url.pathname==='/api/careers/available', route => {
    calls.push('available');
    assert.equal(route.request().method(),'POST');
    assert.deepEqual(route.request().postDataJSON(),{});
    if(browsingError)return route.fulfill({status:503,json:{code:'CAREERS_AVAILABLE_LOAD_FAILED'}});
    return route.fulfill({json:{enabled:true,tier:'Free',allowance:2,paidAllowance:10,used:2,remaining:0,jobs:[vacancy,localVacancy]}});
  });
  await context.route(url=>url.pathname==='/api/careers', async route => {
    const request = route.request();
    const query = new URL(request.url()).searchParams;
    const section = query.get('section');
    if (request.method()==='GET') {
      calls.push('GET '+section);
      const data = section==='profile'?{profile:activeProfile,draft:null,upload:null}
        :section==='discover'?activeProfile
        :section==='cv'?cvRows
        :section==='operation'?latestOperation??null
        :section==='jobs'?query.has('id')?[( {...vacancy,score:83,explanations:['Matches operations experience']} )]:saved
        :null;
      return route.fulfill({json:metadata(data)});
    }
    if (request.headers()['content-type']?.startsWith('multipart/form-data')) {
      calls.push('upload');
      assert.match(request.postData()||'',/fixture\.pdf/);
      return route.fulfill({json:{ok:true}});
    }
    const body = request.postDataJSON();
    calls.push(body.action);
    if(body.action==='draft')return route.fulfill({json:{ok:true}});
    if(body.action==='register'){
      assert.equal(body.fee,activeProfile?0:10);
      if(!activeProfile){registeredCharges++;balance-=body.fee;}
      activeProfile=body.profile;
      return route.fulfill({json:{registered:true}});
    }
    if(body.action==='extract'){
      assert.match(body.text,/Operations analyst/);
      return route.fulfill({json:{profile:{title:'Operations analyst',skills:['Reporting']}}});
    }
    if(body.action==='generate'||body.action==='scan'){
      if(balance<10)return route.fulfill({status:409,json:{code:'CAREERS_INSUFFICIENT_DIAMONDS'}});
      balance-=10;
      if(body.action==='generate')cvRows=[cv];
      latestOperation={id:body.id,state:'completed',count:1};
      return route.fulfill({json:latestOperation});
    }
    if(body.action==='job'){
      saved=[{...vacancy,status:body.status,notes:body.notes}];
      return route.fulfill({json:{ok:true}});
    }
    if(body.action==='edit_cv'){
      cvRows=[{id:cvId,cv:body.cv}];
      return route.fulfill({json:{ok:true}});
    }
    throw Error('Unhandled fixture action '+body.action);
  });
  try {
    let started=now();
    await goto('available');
    await heading('Available Jobs').waitFor();
    measured.dashboardMs=ms(started);
    await heading(vacancy.job.title).waitFor();
    measured.jobsMs=ms(started);
    measured.initialJs=await page.evaluate(()=>performance.getEntriesByType('resource')
      .filter(resource=>new URL(resource.name).pathname.endsWith('.js'))
      .reduce((bytes,resource)=>bytes+resource.encodedBodySize,0));
    await checkLayout('available');
    await shot('dashboard');
    await heading('Available Jobs').scrollIntoViewIfNeeded();
    await shot('available-jobs');
    const job=page.locator('article').filter({has:heading(vacancy.job.title)});
    await job.getByRole('button',{name:'View Details'}).click();
    await job.getByLabel('Private application notes').fill('Check application requirements.');
    const application=job.getByRole('link',{name:'Apply Now'});
    assert.equal(await application.getAttribute('href'),vacancy.job.url);
    assert.match(await application.getAttribute('rel'),/noopener/);
    await job.getByRole('button',{name:'Save Job',exact:true}).click();
    await job.getByRole('button',{name:'Mark as Applied',exact:true}).click();
    await page.waitForFunction(()=>[...document.querySelectorAll('article select')].some(select=>select.value==='applied'));
    await shot('job-details');
    assert.ok(!calls.includes('extract')&&!calls.includes('scan'));
    if(!record){
      activeProfile=profile;
      cvRows=[cv];
      for(const [section,expected] of [['profile','Edit Career Profile'],['discover','Personalized Job Discovery'],
        ['cv','Generate a tailored CV'],['jobs','Saved Jobs and Applications']]){
        await goto(section);
        await heading(expected).waitFor();
        await checkLayout(section);
      }
      console.log(JSON.stringify({width,dark,baseline,...measured,layout:'passed'}));
      return;
    }
    if(!baseline){
      browsingError=true;
      await goto('available');
      await page.getByRole('alert').filter({hasText:'Available Jobs could not be loaded'}).waitFor();
      browsingError=false;
      await page.getByRole('button',{name:'Retry',exact:true}).click();
      await heading(vacancy.job.title).waitFor();
    }
    await name('profile').click();
    await page.getByLabel('Full name',{exact:true}).waitFor();
    await shot('profile-create');
    await checkLayout('profile');
    const beforeRegistration=calls.length;
    started=now();
    await page.getByLabel('Full name',{exact:true}).fill(profile.name);
    await page.getByLabel(baseline?'Professional title':'Profession or desired job title').fill(profile.title);
    if(baseline){
      await page.getByLabel('Country code (e.g. NG)').fill('NG');
      await page.getByRole('button',{name:'Continue',exact:true}).click();
      await page.getByLabel('Career level').selectOption(profile.level);
      for(let step=1;step<6;step++){
        await page.getByRole('button',{name:'Continue',exact:true}).click();
        await page.getByText('Step '+(step+2)+' of 7',{exact:true}).waitFor();
      }
      await page.getByText('I reviewed my information and confirm the registration charge.').click();
    }else{
      await page.getByLabel('Experience level').selectOption(profile.level);
      await page.getByLabel('Skills (optional, comma separated)').fill('Data analysis, Reporting');
      await page.getByLabel('Skills (optional, comma separated)').press('Enter');
      await page.getByRole('button',{name:'Continue',exact:true}).click();
      await page.getByLabel('Highest qualification (optional)').selectOption("Bachelor's degree");
      await page.getByRole('button',{name:'Continue',exact:true}).click();
      await page.getByLabel('Work arrangement').selectOption('remote');
      await page.getByRole('button',{name:'Continue',exact:true}).click();
      await page.getByText('10 Diamonds on successful registration',{exact:false}).waitFor();
    }
    const register=page.getByRole('button',{name:'Register profile',exact:true});
    if(baseline)await register.click();
    else await register.evaluate(button=>{button.click();button.click();});
    await page.getByText('Profile saved.',{exact:true}).waitFor();
    measured.registrationMs=ms(started);
    measured.registrationRequests=calls.slice(beforeRegistration).length;
    assert.equal(registeredCharges,1);
    assert.equal(calls.filter(action=>action==='register').length,1);
    assert.equal(calls.filter(action=>action==='extract').length,0);
    if (!baseline) assert.equal(calls.filter(action=>action==='draft').length,0);
    activeProfile={...profile,...activeProfile,preferences:profile.preferences};
    await goto('profile');
    await page.getByLabel('Full name',{exact:true}).waitFor();
    await shot('profile-edit');
    if(!baseline){
      await page.getByLabel('Full name',{exact:true}).fill('Jordan Revised');
      for(let step=0;step<3;step++)await page.getByRole('button',{name:'Continue',exact:true}).click();
      await page.getByRole('button',{name:'Save profile',exact:true}).click();
      await page.getByText('Profile saved.',{exact:true}).waitFor();
      assert.equal(balance,50);
      assert.equal(activeProfile.name,'Jordan Revised');
      await page.getByLabel('Full name',{exact:true}).waitFor();
      const pdf=await PDFDocument.create();
      pdf.addPage().drawText('Operations analyst with professional reporting and process improvement experience.');
      await page.getByText('Import an existing PDF CV',{exact:true}).click();
      const upload=page.getByLabel('PDF CV',{exact:true});
      await upload.setInputFiles({name:'malformed.pdf',mimeType:'application/pdf',buffer:Buffer.from('invalid synthetic file')});
      await page.getByText('I agree to AI processing when I import CV text.').click();
      await page.getByRole('button',{name:'Extract CV information'}).click();
      await page.getByRole('alert').filter({hasText:'valid PDF'}).waitFor();
      await upload.setInputFiles({name:'fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
      await page.getByRole('button',{name:'Extract CV information'}).click();
      await page.getByText('Review the imported information',{exact:false}).waitFor();
      assert.equal(await page.getByLabel('Profession or desired job title').inputValue(),'Operations analyst');
      assert.equal(calls.filter(action=>action==='extract').length,1);
      for(let step=0;step<3;step++)await page.getByRole('button',{name:'Continue',exact:true}).click();
      await page.getByRole('button',{name:'Save profile',exact:true}).click();
      await page.getByText('Profile saved.',{exact:true}).waitFor();
      assert.ok(calls.includes('upload'));
      assert.equal(registeredCharges,1);
    }
    await goto('discover');
    await heading('Personalized Job Discovery').waitFor();
    if(baseline)await heading('Personalized Job Discovery').scrollIntoViewIfNeeded();
    await shot('personalized-discovery');
    if(!baseline){
      await page.getByText('I confirm the scan fee.').click();
      await page.getByRole('button',{name:'Scan for jobs'}).click();
      await page.getByText('Operation completed.',{exact:true}).waitFor();
      assert.equal(calls.filter(action=>action==='scan').length,1);
    }
    if(baseline)cvRows=[cv];
    await goto('cv');
    await heading('Generate a tailored CV').waitFor();
    if(!baseline){
      await page.getByLabel('Target profession',{exact:true}).fill(profile.title);
      await page.getByText('I agree to AI processing and confirm the generation fee.').click();
      await page.getByRole('button',{name:'Generate CV',exact:true}).click();
      await page.getByText('Operation completed.',{exact:true}).waitFor();
      assert.equal(calls.filter(action=>action==='generate').length,1);
    }
    await page.getByRole('button',{name:'Preview CV',exact:true}).click();
    await heading(profile.name).waitFor();
    await heading(profile.name).evaluate(element=>element.scrollIntoView({block:'center'}));
    await shot('cv-management');
    if(!baseline){
      const download=page.waitForEvent('download');
      await page.getByRole('button',{name:'Download PDF',exact:true}).click();
      assert.match((await download).suggestedFilename(),/\.pdf$/i);
      await page.getByRole('button',{name:'Edit CV',exact:true}).click();
      await page.getByLabel('Name',{exact:true}).fill('Jordan Revised');
      await page.getByRole('button',{name:'Save edits',exact:true}).click();
      await page.getByText('CV saved.',{exact:true}).waitFor();
      balance=0;
      await goto('discover');
      await page.getByText('I confirm the scan fee.').click();
      assert.ok(await page.getByRole('button',{name:'Scan for jobs'}).isDisabled());
    }
    await goto('jobs');
    await heading(vacancy.job.title).waitFor();
    assert.equal(saved[0].status,'applied');
    assert.equal(saved[0].notes,'Check application requirements.');
    await shot('saved-applications');
    if(!baseline)await checkLayout('jobs');
    assert.deepEqual(state.errors,[]);
    console.log(JSON.stringify({width,dark,baseline,...measured,calls}));
  } finally { await context.close(); }
}
try {
  for(const width of [360,1440])for(const dark of [false,true])await journey(width,dark,true);
  if(!baseline)for(const width of [320,375,390,414,430,768,1024,1280,1920])await journey(width,false);
} finally { await browser.close(); }
