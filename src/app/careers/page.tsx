import type {Metadata} from 'next';
import Link from 'next/link';
import {ArrowRight,BriefcaseBusiness,FileText,ListChecks} from 'lucide-react';
import {unstable_cache} from 'next/cache';
import {adminRpc} from '@/lib/admin/auth';
import styles from './public.module.css';

const url='https://aiearn.chat/careers';
const title='AI EARN Careers – AI CV Builder & Personalized Job Finder';
const description='Explore AI-powered career tools for building a CV, finding local and remote jobs that fit your experience, and tracking applications privately.';
export const metadata:Metadata={title,description,alternates:{canonical:url},
 openGraph:{title,description,url,type:'website',images:[{url:'/opengraph-image',alt:'AI EARN'}]},
 twitter:{card:'summary_large_image',title,description,images:['/opengraph-image']}};
type PublicStats={state:string;availableEnabled?:boolean;availableFreeLimit?:number;availablePaidLimit?:number;fees:number[];limits:number[];rating:number|null;reviews:number;testimonials:string[]}&Record<string,unknown>;
const load=unstable_cache(()=>adminRpc<PublicStats>('careers_public',{}),['careers-public-v1'],{revalidate:180,tags:['careers-public']});
const metrics={registrations:'Lifetime registrations',activeProfiles:'Active profiles',scans:'Successful scans',
 jobs:'Unique jobs discovered',cvs:'CVs generated',applications:'Applications reported',interviews:'Interviews reported',hired:'Employment outcomes reported',availableInventory:'Available vacancies',availableViews:'Free job views',availableDiscoveries:'Distinct free job discoveries'};
const destination=encodeURIComponent('/careers/workspace?section=profile');
const faq=[
 ['Can I use an existing CV?','Yes. Import a PDF with selectable text or build a profile with the guided questionnaire. Review any information extracted from your CV before registering.'],
 ['Who can see my profile?','Career profiles, CVs, job discoveries and application notes are private. AI processing is disclosed when you choose to import or generate a CV.'],
 ['How do I apply for a job?','Use the original provider application link. You can then mark the job as applied and keep your own private notes.'],
 ['What happens if my scan finds nothing new?','The scan fee is only finalized when new, relevant jobs are delivered. Empty scans, duplicate-only results and failed scans are free.'],
 ['Are remote jobs open worldwide?','Eligibility varies by employer. Check the location restrictions, work authorization and sponsorship requirements on the original listing.'],
];
export default async function CareersLanding(){
 const stats=await load().catch(()=>null);
 const live=stats?.state==='live'&&process.env.CAREERS_OPERATIONS_ENABLED==='true';
 const structured=JSON.stringify({'@context':'https://schema.org','@type':'WebPage',name:title,url,description}).replace(/</g,'\\u003c');
 return <main className={styles.page}>
  <script type="application/ld+json" dangerouslySetInnerHTML={{__html:structured}}/>
  <header className={styles.header}><Link href="/" className={styles.brand}>AI EARN</Link><nav aria-label="Careers"><a href="#how">How it works</a><a href="#pricing">Pricing</a><Link href={'/login?next='+destination}>Sign in</Link></nav></header>
  <section className={styles.hero}>
   <div><span>AI EARN CAREERS</span><h1>Your skills. Your future. Your opportunity.</h1>
    <p>Use AI-powered career tools to build a CV, discover local and remote opportunities that fit your experience, and track your applications privately.</p>
    <div className={styles.actions}><Link href="/careers/workspace" className={styles.primary}>Open Careers <ArrowRight size={18}/></Link>
     <Link href={'/register?next='+destination} className={styles.secondary}>Create an account</Link></div>
    {!live&&<p className={styles.availability}>{stats?.state==='maintenance'?'Careers is under maintenance.':'Career registration and discovery are coming soon.'}</p>}
   </div>
   <aside className={styles.heroAside}><BriefcaseBusiness size={42} aria-hidden="true"/><h2>Explore a career that fits</h2><p>Discover local opportunities in your selected country and international remote roles, subject to available job coverage.</p></aside>
  </section>
  <section id="how" className={styles.section}><h2>How Careers works</h2>
   <div className={styles.grid}>
    <article><FileText aria-hidden="true"/><h3>Build your profile</h3><p>Answer a guided questionnaire or import a PDF CV. Create tailored CVs with AI, then edit and download them as PDFs.</p></article>
    <article><BriefcaseBusiness aria-hidden="true"/><h3>Discover matching jobs</h3><p>Scan for roles based on your experience, skills, location and work preferences. Open the provider’s original application link.</p></article>
    <article><ListChecks aria-hidden="true"/><h3>Track applications</h3><p>Save opportunities and record applications, interviews and outcomes in a private workspace.</p></article>
   </div>
  </section>
  <section id="pricing" className={styles.section}><h2>Pricing and scan limits</h2>
   {stats?<><div className={styles.grid}>{['One-time profile registration','Successful AI CV generation','Scan delivering new jobs'].map((label,i)=><article key={label}><h3>{label}</h3><strong>{stats.fees[i]} Diamonds</strong></article>)}</div>
    <p>Maximum new jobs per scan.</p><ul className={styles.limits}>{['Free','Starter','Basic','Pro','Business','Elite'].map((label,i)=><li key={label}>{label} <strong>{stats.limits[i]}</strong></li>)}</ul></>:
    <p>Current fees and membership limits are shown before you confirm a paid action in Careers.</p>}
   {stats?.availableEnabled&&live&&typeof stats.availableFreeLimit==='number'&&typeof stats.availablePaidLimit==='number'&&
    <p>AI EARN members can browse and apply for Available Jobs without spending Diamonds or registering a Careers profile. Browse up to {stats.availableFreeLimit} jobs per day on Free or {stats.availablePaidLimit} with an active paid membership.</p>}
   <p>Profile edits, CV replacements, manual CV edits, downloads and application tracking are free.</p>
  </section>
  <section className={styles.section}><h2>Careers activity</h2>
   {stats?<div className={styles.metrics}>{Object.entries(metrics).filter(([key])=>typeof stats[key]==='number').map(([key,label])=><div key={key}><b>{Number(stats[key]).toLocaleString('en')}</b><span>{label}</span></div>)}</div>:<p>Careers statistics are temporarily unavailable.</p>}
   <h3>Community feedback</h3>
   <p>{stats?.reviews?stats.rating+' out of 5 from '+stats.reviews+' community ratings.':'Community ratings will appear once eligible users leave feedback.'}</p>
   {stats?.testimonials.map((value,index)=><blockquote key={index}>{value}</blockquote>)}
  </section>
  <section className={styles.section}><h2>Frequently asked questions</h2>{faq.map(([question,answer])=><details key={question}><summary>{question}</summary><p>{answer}</p></details>)}</section>
  <section id="privacy" className={styles.section}><h2>Careers terms and privacy</h2>
   <p>Careers keeps your profile, CVs, discoveries and application notes private. Your job search sends providers search terms such as role and location. Opening a job link takes you to the provider or employer, where their terms apply.</p>
   <p>During an AI import, Gemini processes extracted CV text. During generation, it receives selected professional details. Review AI output for accuracy before sharing a CV. Employment and ATS acceptance depend on the employer.</p>
   <p>You can delete your Careers data under Profile. The one-time registration entitlement and the financial operation record are kept to prevent repeat charges and reconcile Diamond balances. You can withdraw consent for a public testimonial from the feedback form.</p>
  </section>
  <footer className={styles.header}><Link href="/">AI EARN home</Link><Link href="/careers/workspace">Careers workspace</Link></footer>
 </main>;
}
