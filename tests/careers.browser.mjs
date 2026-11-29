import assert from 'node:assert/strict';
import {PDFDocument} from 'pdf-lib';
import {browser,setup,origin,fits} from './helpers/campaign-browser.mjs';
try {
 const started=performance.now();
 const landing=await fetch(origin+'/careers');
 assert.equal(landing.status,200);
 const html=await landing.text();
 assert.match(html,/Your skills. Your future. Your opportunity./i);
 assert.match(html,/rel="canonical" href="https:\/\/aiearn.chat\/careers"/);
 assert.match(await fetch(origin+'/sitemap.xml').then(r=>r.text()),/<loc>https:\/\/aiearn.chat\/careers<\/loc>/);
 const robots=await fetch(origin+'/robots.txt').then(r=>r.text());
 assert.match(robots,/Allow: \/careers/);
 assert.match(robots,/Disallow: \/careers\/workspace/);
 assert.equal((await fetch(origin+'/api/careers')).status,401);
 assert.equal((await fetch(origin+'/api/admin/careers')).status,403);
 console.log('Local public HTTP checks completed in '+Math.round(performance.now()-started)+' ms.');
 for(const [width,dark] of [[360,true],[1280,false]]){
  const {context,page,state}=await setup(width,dark);
  try {
   let profile=null,draft=null, requests=0,getRequests=0,currentState='live',cvRows=[],injectMalformedCV=false;
   const info={state:'live',available:true,availableJobsEnabled:true,entitled:false,balance:'30',fees:{registration:10,cv:10,scan:10},tier:'free',limit:5,
    providers:{jooble:false,himalayas:false},pdfBytes:5242880,pdfPages:10};
   const freeJob={
    fingerprint:'a'.repeat(64),status:'discovered',notes:'',source:'available',
    job:{title:'Fixture developer vacancy',company:'Fixture employer',provider:'himalayas',arrangement:'remote',location:'Nigeria, Canada, United Kingdom, Ghana',
     countries:['NG','CA','GB','GH'],type:'full-time',salary:'CAD 70,000',description:'Fixture job description.',
     url:'https://himalayas.app/companies/fixture/jobs/developer'},
   };
   let freeJobs=[],browsePosts=0,browseFailure=false,browsingEnabled=true;
   await context.route(url=>url.pathname==='/api/careers',route=>{
    requests++;
    const req=route.request(),query=new URL(req.url()).searchParams;
    if(req.method()==='GET'){
     getRequests++;
     const section=query.get('section');
     const data=section==='profile'?{profile,draft,upload:null}:section==='discover'?profile:section==='cv'?(injectMalformedCV?[{id:'66666666-6666-4666-8666-666666666666',cv:{sections:null}}]:cvRows):section==='jobs'?freeJobs:null;
     return route.fulfill({json:{...info,state:currentState,available:currentState==='live',availableJobsEnabled:browsingEnabled,registered:!!profile,entitled:!!profile,balance:profile?'20':'30',data}});
    }
    const body=req.postDataJSON();
    if(body.action==='extract'){assert.match(body.text,/Software developer/);return route.fulfill({json:{profile:{title:'Software developer'}}});}
    if(body.action==='draft')draft={profile:body.profile,step:body.step};
    if(body.action==='register'){
     assert.equal(body.fee,10);profile=body.profile;draft=null;
     cvRows=[{id:'55555555-5555-4555-8555-555555555555',cv:{name:profile.name,profession:'Software Developer',template:'Professional',language:'English',contact:{email:profile.email,phone:'',location:'Lagos',linkedin:'',portfolio:''},summary:'',sections:[]}}];
    }
    if(body.action==='job')freeJobs=freeJobs.map(row=>row.fingerprint===body.fingerprint?{...row,status:body.status,notes:body.notes}:row);
    if(body.action==='edit_cv')cvRows=cvRows.map(row=>row.id===body.id?{...row,cv:body.cv}:row);
    if(body.action==='delete_cv')cvRows=cvRows.filter(row=>row.id!==body.id);
    return route.fulfill({json:{ok:true}});
   });
   await context.route(url=>url.pathname==='/api/careers/available',route=>{
    browsePosts++;
    if(browseFailure)return route.fulfill({status:503,json:{code:'CAREERS_AVAILABLE_LOAD_FAILED'}});
    assert.equal(route.request().method(),'POST');
    assert.deepEqual(route.request().postDataJSON(),{});
    if(!freeJobs.length)freeJobs=[freeJob];
    return route.fulfill({json:{enabled:true,tier:'Free',allowance:1,paidAllowance:12,used:freeJobs.length,
     remaining:1-freeJobs.length,jobs:freeJobs}});
   });
   await page.goto(origin+'/dashboard');
   const actions=page.locator('.dashboard-actions');
   await actions.getByRole('link',{name:'Careers',exact:true}).waitFor();
   assert.deepEqual((await actions.getByRole('link').allTextContents()).map(x=>x.trim()),['Full Chat','Careers','Earn More']);
   assert.equal(requests,0);
   await actions.getByRole('link',{name:'Careers',exact:true}).click();
   await page.getByRole('heading',{name:'Available Jobs'}).waitFor();
   await page.getByRole('heading',{name:freeJob.job.title}).waitFor();
   const jobCard=page.locator('article').filter({has:page.getByRole('heading',{name:freeJob.job.title})});
   assert.equal(await jobCard.getByText('Fixture employer · Nigeria, Canada, United Kingdom, Ghana',{exact:true}).count(),1);
   assert.doesNotMatch(await jobCard.innerText(),/Worldwide/);
   assert.equal(browsePosts,1,'opening Available Jobs automatically loads the daily selection');
   for(const label of ['Employment country code (e.g. CA)','Profession (optional)','Work arrangement (optional)','Employment type (optional)'])
    assert.equal(await page.getByLabel(label,{exact:true}).count(),0);
   for(const label of ['All Jobs','Local Jobs','International Remote Jobs','Browse free jobs'])
    assert.equal(await page.getByRole('button',{name:label,exact:true}).count(),0);
   assert.equal(await page.getByRole('heading',{name:'Total Diamond balance'}).count(),0,'dashboard balance must not render in Careers');
   assert.equal(await page.locator('.dashboard-welcome').count(),0,'dashboard welcome must not render in Careers');
   await page.goBack();
   await page.locator('.dashboard-welcome').waitFor();
   await page.goForward();
   await page.getByRole('heading',{name:'Available Jobs'}).waitFor();
   assert.equal(await page.getByRole('link',{name:'Apply Now'}).getAttribute('href'),freeJob.job.url);
   await page.getByRole('button',{name:'Saved Jobs',exact:true}).click();
   await page.getByRole('heading',{name:freeJob.job.title}).waitFor();
   await page.getByRole('button',{name:'Available Jobs',exact:true}).click();
   await page.getByRole('heading',{name:freeJob.job.title}).waitFor();
   assert.equal(browsePosts,1,'internal navigation reuses the loaded daily selection');
   await page.getByRole('button',{name:'View Details',exact:true}).click();
   await page.getByLabel('Private application notes').fill('My private note');
   await page.getByRole('button',{name:'Save Job',exact:true}).click();
   await page.getByRole('button',{name:'Mark as Applied',exact:true}).click();
   assert.equal(await page.getByRole('link',{name:'Explore Membership'}).getAttribute('href'),'/premium');
   await page.getByRole('button',{name:'Saved Jobs',exact:true}).click();
   await page.getByRole('heading',{name:freeJob.job.title}).waitFor();
   assert.equal(freeJobs[0].status,'applied');
   await page.getByRole('button',{name:'Available Jobs',exact:true}).click();
   await page.getByRole('heading',{name:freeJob.job.title}).waitFor();
   await fits(page);
   await page.reload();
   await page.getByRole('heading',{name:freeJob.job.title}).waitFor();
   assert.equal(browsePosts,2,'refresh reads the existing server-side daily selection');
   browseFailure=true;
   await page.reload();
   await page.getByRole('alert').filter({hasText:'Available Jobs could not be loaded'}).waitFor();
   browseFailure=false;
   await page.getByRole('button',{name:'Retry',exact:true}).click();
   await page.getByRole('heading',{name:freeJob.job.title}).waitFor();
   assert.equal(browsePosts,4,'retry reads the same server-side selection');
   browsingEnabled=false;
   await page.reload();
   await page.getByRole('heading',{name:'Daily vacancies'}).waitFor();
   assert.equal(await page.getByRole('heading',{name:'Available Jobs',exact:true}).count(),0);
   assert.equal(browsePosts,4,'disabled Available Jobs does not make an API request');
   browsingEnabled=true;
   await page.getByRole('button',{name:'Create Career Profile'}).click();
   await page.getByLabel('Full name').fill('Jordan Example');
   const sample=await PDFDocument.create();
   sample.addPage().drawText('Software developer with experience supporting business and engineering teams.');
   await page.getByText('Import an existing PDF CV',{exact:true}).click();
   await page.getByLabel('PDF CV',{exact:true}).setInputFiles({name:'sample.pdf',mimeType:'application/pdf',buffer:Buffer.from(await sample.save())});
   await page.getByText('I agree to AI processing when I import CV text.').click();
   await page.getByRole('button',{name:'Extract CV information'}).click();
   await page.getByText('Review the imported information',{exact:false}).waitFor();
   assert.equal(await page.getByLabel('Profession or desired job title').inputValue(),'Software developer');
   await page.getByLabel('Experience level').selectOption('Entry-level professional');
   await page.getByRole('button',{name:'Save draft',exact:true}).click();
   await page.getByText('Draft saved.',{exact:true}).waitFor();
   await page.reload();
   await page.getByLabel('Experience level').waitFor();
   assert.equal(await page.getByLabel('Experience level').inputValue(),'Entry-level professional');
   for(let step=1;step<=3;step++){
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByText('Step '+(step+1)+' of 4',{exact:true}).waitFor();
   }
   await page.getByText('10 Diamonds on successful registration',{exact:false}).waitFor();
   await page.getByRole('button',{name:'Register profile'}).click();
   await page.getByText('Profile saved.',{exact:true}).waitFor();
   assert.ok(profile&&profile.name==='Jordan Example');
   assert.equal(await page.getByRole('button',{name:'Check operation'}).count(),0);
   await page.evaluate(()=>sessionStorage.setItem('careers-operation:33333333-3333-4333-8333-333333333333','66666666-6666-4666-8666-666666666666'));
   await page.reload();
   await page.getByRole('button',{name:'Check operation'}).click();
   await page.getByText('No active operation was found.').waitFor();
   assert.equal(await page.getByRole('button',{name:'Check operation'}).count(),0);
   await page.getByRole('button',{name:'CV Management',exact:true}).click();
   await page.getByRole('heading',{name:'Software Developer',exact:true}).waitFor();
   await page.getByLabel('Name',{exact:true}).fill('Unsaved Jordan');
   await page.getByRole('button',{name:'Saved Jobs',exact:true}).click();
   await page.getByRole('button',{name:'CV Management',exact:true}).click();
   assert.equal(await page.getByLabel('Name',{exact:true}).inputValue(),'Unsaved Jordan','unsaved CV edits survive section changes');
   await page.getByRole('button',{name:'Preview CV',exact:true}).click();
   await page.getByRole('heading',{name:'Unsaved Jordan',exact:true}).waitFor();
   await page.getByRole('button',{name:'Edit CV',exact:true}).click();
   const download=page.waitForEvent('download');
   await page.getByRole('button',{name:'Download PDF',exact:true}).click();
   assert.match((await download).suggestedFilename(),/\.pdf$/i);
   await page.getByRole('button',{name:'Save edits',exact:true}).click();
   await page.getByText('CV saved.',{exact:true}).waitFor();

   const beforeRepeat=getRequests;
   await page.goto(origin+'/careers/workspace');
   await page.getByRole('button',{name:'CV Management',exact:true}).waitFor();
   for(const name of ['CV Management','Saved Jobs','Career Profile','Available Jobs','CV Management','Saved Jobs','Career Profile'])await page.getByRole('button',{name,exact:true}).click();
   assert.equal(getRequests-beforeRepeat,4,'revisiting cached Careers sections does not make duplicate GET requests');
   injectMalformedCV=true;
   await page.reload();
   await page.getByRole('button',{name:'CV Management',exact:true}).click();
   await page.getByRole('alert').filter({hasText:'saved CV record is incomplete'}).waitFor();
   assert.equal(await page.getByRole('navigation',{name:'Careers sections'}).count(),1,'malformed saved CVs do not blank the workspace');
   await fits(page).catch(async error=>{
    console.error(await page.evaluate(()=>[...document.querySelectorAll('.content, .careers-stack, .careers-panel, .careers-panel *')]
     .filter(node=>node.getBoundingClientRect().right>window.innerWidth+1).slice(0,30)
     .map(node=>[node.tagName,node.className,Math.round(node.getBoundingClientRect().right)])));
    throw error;
   });
   assert.deepEqual(state.errors,[]);
   console.log('Fixture-based registration and draft resume passed at '+width+'px.');

   await page.goto(origin+'/dashboard');
   currentState='coming_soon';
   await page.locator('.dashboard-actions').getByRole('link',{name:'Careers',exact:true}).click();
   await page.getByRole('heading',{name:'AI EARN Careers is coming soon'}).waitFor();
   assert.equal(await page.getByRole('navigation',{name:'Careers sections'}).count(),0);
   assert.equal(await page.getByRole('heading',{name:'Total Diamond balance'}).count(),0);
   assert.equal(await page.getByRole('link',{name:'Explore AI EARN Careers'}).count(),0);
   await page.reload();
   await page.getByRole('heading',{name:'AI EARN Careers is coming soon'}).waitFor();
   currentState='maintenance';
   await page.goto(origin+'/careers/workspace');
   await page.getByRole('heading',{name:'Careers is under maintenance'}).waitFor();
   assert.equal(await page.getByRole('navigation',{name:'Careers sections'}).count(),0);
  }finally{await context.close();}
 }
}finally{await browser.close();}
