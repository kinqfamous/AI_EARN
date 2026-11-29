import {normalize,safeJobUrl,type Job,type Provider} from './matching.ts';
const text=(v:unknown,max=180)=>typeof v==='string'?v.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,max):'';
const strList=(v:unknown,limit=80)=>Array.isArray(v)?v.filter((x):x is string=>typeof x==='string').map(x=>text(x,100)).filter(Boolean).slice(0,limit):[];
const date=(value:unknown)=>{
 const timestamp=typeof value==='number'?value*1000:typeof value==='string'?Date.parse(value):NaN;
 return Number.isFinite(timestamp)&&Math.abs(timestamp)<8.64e15?new Date(timestamp).toISOString():null;
};
const regionNames = new Intl.DisplayNames(['en'],{type:'region'});
const countryCodes=new Map<string,string>();
function countryNames(values:string[]) {
 if(!values.length)return [];
 if(!countryCodes.size)for(let a=65;a<=90;a++)for(let b=65;b<=90;b++){
  const code=String.fromCharCode(a,b), name=regionNames.of(code);
  if(name&&name!==code){countryCodes.set(normalize(name),code);countryCodes.set(code.toLowerCase(),code);}
 }
 return [...new Set(values.flatMap(value=>{
  const known=countryCodes.get(normalize(value));
  return known?[known]:[];
 }))];
}

export type ProviderJobRejection='missing_required_fields'|'unsafe_application_link'|'unsupported_application_host'|'unsupported_location_restriction';
function joobleId(value:unknown,url:string|null) {
 if(typeof value!=='number')return text(value);
 if(Number.isSafeInteger(value))return String(value);
 // Jooble can send 64-bit numeric IDs that JSON.parse rounds. Its listing URL
 // keeps the exact ID as text, so adjacent listings do not collapse into one.
 const link=url&&new URL(url);
 if(link&&link.hostname==='ng.jooble.org')return /^\/jdp\/(-?\d+)\/?$/.exec(link.pathname)?.[1]??link.href;
 return url??'';
}
export function normalizeProviderJobWithReason(provider:Provider,row:Record<string,unknown>):{job:Job;reason:null}|{job:null;reason:ProviderJobRejection} {
 const unavailable=row.active===false||row.expired===true||row.withdrawn===true||
  /^(closed|expired|withdrawn|inactive|removed|unavailable)$/i.test(text(row.status));
 const url=safeJobUrl(provider==='jooble'?row.link:row.applicationLink);
 const id=provider==='jooble'?joobleId(row.id,url):text(row.guid,500);
 const title=text(row.title),company=provider==='jooble'?(text(row.company)||'Company not listed'):text(row.companyName);
 if(!id||!title||!company)return {job:null,reason:'missing_required_fields'};
 if(!url)return {job:null,reason:'unsafe_application_link'};
 if(provider==='himalayas'){
  const restriction=strList(row.locationRestrictions,676);
  const domains=new URL(url).hostname;
  if(domains!=='himalayas.app'&&domains!=='www.himalayas.app')return {job:null,reason:'unsupported_application_host'};
  const countries=Array.isArray(row.locationRestrictions)?countryNames(restriction):null;
  if(Array.isArray(row.locationRestrictions)&&row.locationRestrictions.length&&countries?.length===0)return {job:null,reason:'unsupported_location_restriction'};
  const salary=typeof row.minSalary==='number'&&Number.isFinite(row.minSalary)&&typeof row.currency==='string'?
   [row.currency,row.minSalary,typeof row.maxSalary==='number'?'– '+row.maxSalary:'',text(row.salaryPeriod,30)].filter(Boolean).join(' '):'';
  return {job:{provider,id,title,company,url:row.applicationLink as string,...(unavailable?{unavailable:true}:{}),location:(restriction.length>5?'Multiple locations':restriction.join(', '))|| (countries?'Worldwide':'Location unspecified'),
   countries,worldwide:!!countries&&restriction.length===0,arrangement:'remote',type:text(row.employmentType),
   description:text(row.description||row.excerpt,6000),skills:strList(row.categories),salary,publishedAt:date(row.pubDate),
   expiresAt:date(row.expiryDate),seniority:strList(row.seniority),timezoneRestricted:Array.isArray(row.timezoneRestrictions)&&row.timezoneRestrictions.length>0},reason:null};
 }
 const location=text(row.location);
 const details=[title,location,text(row.snippet,3000)].join(' ');
 const arrangement=/\bhybrid\b/i.test(details)?'hybrid':/\bremote\b/i.test(title+' '+location)?'remote':
  /\b(?:on.site|in.office|on location)\b/i.test(details)?'on-site':null;
 return {job:{provider,id,title,company,url,...(unavailable?{unavailable:true}:{}),location,countries:['NG'],worldwide:false,arrangement,type:text(row.type),
  description:text(row.snippet,3000),skills:[],salary:text(row.salary),publishedAt:null,expiresAt:null},reason:null};
}
export function normalizeProviderJob(provider:Provider,row:Record<string,unknown>):Job|null {
 return normalizeProviderJobWithReason(provider,row).job;
}
