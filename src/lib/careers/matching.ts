import type { CareerProfile, Preferences } from './schema';
export type Provider = 'jooble' | 'himalayas';
export type Job = {
 provider:Provider; id:string; title:string; company:string; location:string; countries:string[]|null;
 worldwide:boolean; unavailable?:boolean; availableUntil?:string; arrangement:'remote'|'hybrid'|'on-site'|null; type:string; description:string;
 salary:string; publishedAt:string|null; expiresAt:string|null; url:string; skills:string[];
 requiredSkills?:string[]; certifications?:string[]; minimumYears?:number; education?:string;
 industry?:string; seniority?:string[]; sponsorship?:boolean; authorization?:string[]; timezoneRestricted?:boolean;
};
const synonyms:Record<string,string>={'software engineer':'software developer','frontend':'front end','backend':'back end',
 'fulltime':'full time','parttime':'part time','contractor':'contract','intern':'internship'};
export function normalize(value:string) {
 const key=value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9+#]+/g,' ').trim();
 return synonyms[key]||key;
}
export const safeJobUrl=(value:unknown)=>{
 if(typeof value!=='string'||value.length>2000)return null;
 try {const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password?url.href:null;} catch{return null;}
};
export function providerSelection(profile:CareerProfile,p:Preferences):Provider[] {
 const countries=p.countries.length?p.countries:[profile.country];
 const providers:Provider[]=[];
 if(countries.includes('NG')&&p.arrangements.some(a=>a==='hybrid'||a==='on-site'))providers.push('jooble');
 if(p.arrangements.includes('remote')) {
  providers.push('himalayas');
  if(countries.includes('NG')&&!p.international&&!providers.includes('jooble'))providers.push('jooble');
 }
 return providers;
}
export const baselineWeights={skills:40,title:25,experience:15,location:15,education:5};
export function rankJob(job:Job,profile:CareerProfile,p:Preferences,weights=baselineWeights,now=Date.now()) {
 if(job.unavailable||(job.expiresAt&&Date.parse(job.expiresAt)<=now))return null;
 if(job.arrangement&&!p.arrangements.includes(job.arrangement))return null;
 if(!job.arrangement)return null;
 const countries=p.countries.length?p.countries:[profile.country];
 const requiredCountry=job.arrangement==='remote'?(p.relocate?countries:[profile.country]):countries;
 if(job.countries?.length&&!job.countries.some(c=>requiredCountry.includes(c)))return null;
 if(job.arrangement==='remote'&&p.international&&!job.worldwide&&!job.countries?.length)return null;
 if(job.authorization?.length&&!job.authorization.some(c=>p.authorization.includes(c))&&job.sponsorship===false)return null;
 if(p.sponsorship==='required'&&job.sponsorship===false)return null;
 if(job.type&&p.types.length&&!p.types.some(type=>normalize(type)===normalize(job.type)))return null;
 const skills=new Set([...profile.skills,...profile.professionalSkills,...profile.softSkills,...profile.tools].map(normalize));
 if(job.requiredSkills?.some(skill=>!skills.has(normalize(skill))))return null;
 const certifications=new Set(profile.certifications.map(x=>normalize(x.name)));
 if(job.certifications?.some(item=>!certifications.has(normalize(item))))return null;
 if(job.minimumYears!=null&&job.minimumYears>profile.years)return null;
 const jobTitle=new Set(normalize(job.title).split(' '));
 const titles=[...p.titles,profile.title].filter(Boolean);
 const title=Math.max(0,...titles.map(t=>{
  const words=normalize(t).split(' ').filter(v=>v.length>1&&!['the','and','of','for'].includes(v));
  return words.length?words.filter(w=>jobTitle.has(w)).length/words.length:0;
 }));
 const matched=[...new Set(job.skills.map(normalize))].filter(skill=>skills.has(skill));
 if(title<0.5&&matched.length<2)return null;
 const location=job.worldwide||Boolean(job.countries?.some(c=>requiredCountry.includes(c)))?1:0;
 const experience=job.minimumYears!=null?1:job.seniority?.some(s=>normalize(profile.level).includes(normalize(s)))?1:0;
 const education=job.education&&profile.education.some(x=>normalize(x.qualification)===normalize(job.education||''))?1:0;
 const explanations=[];
 if(title>=0.5)explanations.push('Matches your target job titles');
 if(matched.length)explanations.push('Matches your skills: '+matched.slice(0,5).join(', '));
 if(experience)explanations.push('Matches your experience level');
 if(education)explanations.push('Matches a listed qualification');
 if(job.industry&&[profile.industry,...p.industries].map(normalize).includes(normalize(job.industry)))explanations.push('Matches your industry');
 if(location)explanations.push('Location matches the provider listing');
 if(job.sponsorship==null||job.timezoneRestricted||!location)explanations.push('Confirm work authorization, time zone and sponsorship with the employer');
 const weighted=[
  [weights.skills,job.skills.length?matched.length/new Set(job.skills.map(normalize)).size:null],
  [weights.title,title],[weights.experience,job.minimumYears!=null||job.seniority?.length?experience:null],
  [weights.location,location||null],[weights.education,job.education?education:null],
 ] as const;
 const available=weighted.filter(([weight,value])=>weight>0&&value!==null);
 const total=available.reduce((sum,[weight])=>sum+weight,0);
 const score=total?Math.round(100*available.reduce((sum,[weight,value])=>sum+weight*(value??0),0)/total):0;
 return {job,score,explanations};
}
