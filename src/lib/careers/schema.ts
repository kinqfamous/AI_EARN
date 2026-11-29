import { z } from 'zod';

const text = (max=180) => z.string().trim().max(max);
const long = text(1600);
const tags = z.array(text(100).min(1)).max(30);
const link = text(500).refine(v => v === '' || /^https:\/\/[\w.-]+(?::\d+)?(?:[/?#]|$)/i.test(v));
const date = text(10).refine(v => !v || /^\d{4}(-(?:0[1-9]|1[0-2]))?$/.test(v));
const country = text(2).regex(/^[A-Z]{2}$/);
export const careerLevels = ['Student','No professional experience','Fresh graduate','Entry-level professional','Mid-level professional','Senior professional','Executive or management','Career transition','Other'] as const;
export const qualifications = ['Secondary school','Vocational training','Diploma','OND','HND','Associate degree',"Bachelor's degree","Master's degree",'Doctorate','Other qualifications','No formal qualifications'] as const;
export const arrangements = ['remote','hybrid','on-site'] as const;
export const employmentTypes = ['full-time','part-time','contract','internship','freelance','volunteer','apprenticeship','project'] as const;
export const templates = ['Professional','Modern','Minimalist'] as const;
export const languages = ['English','French','Spanish','Portuguese','German'] as const;

export const preferences = z.object({
 titles:tags, industries:tags, countries:z.array(country).max(12), cities:tags,
 arrangements:z.array(z.enum(arrangements)).max(3), types:z.array(z.enum(employmentTypes)).max(8),
 relocate:z.boolean(), international:z.boolean(), authorization:z.array(country).max(12),
 sponsorship:z.enum(['required','not-required','unspecified']),
 salary:text(18).refine(v=>!v||/^\d{1,12}(\.\d{1,2})?$/.test(v)), currency:text(3).refine(v=>!v||/^[A-Z]{3}$/.test(v)),
 period:z.enum(['','hourly','monthly','annual']), availability:text(),
}).strict();

export const careerProfile = z.object({
 name:text(), title:text(), email:text(254).refine(v=>!v||z.string().email().safeParse(v).success),
 phone:text(30).refine(v=>!v||/^\+[1-9][0-9 ()-]{6,23}$/.test(v)), country:z.union([country,z.literal('')]),
 region:text(), city:text(), linkedin:link, portfolio:link, level:z.union([z.enum(careerLevels),z.literal('')]),
 industry:text(), years:z.number().int().min(0).max(80), background:long, objectives:long,
 experience:z.array(z.object({company:text(),title:text(),location:text(),type:z.union([z.enum(employmentTypes),z.literal('')]),start:date,end:date,current:z.boolean(),responsibilities:long,achievements:long}).strict()).max(15),
 education:z.array(z.object({qualification:z.union([z.enum(qualifications),z.literal('')]),institution:text(),field:text(),start:date,end:date,graduationYear:date,current:z.boolean(),achievements:long}).strict()).max(15),
 certifications:z.array(z.object({name:text(),issuer:text(),issued:date,expires:date}).strict()).max(20),
 skills:tags, professionalSkills:tags, softSkills:tags, tools:tags,
 languages:z.array(z.object({language:text(),proficiency:text()}).strict()).max(20),
 projects:z.array(z.object({name:text(),description:long}).strict()).max(15), awards:tags, accomplishments:tags,
 preferences,
}).strict();
export type CareerProfile = z.infer<typeof careerProfile>;
export type Preferences = z.infer<typeof preferences>;

export function emptyProfile(email=''): CareerProfile {
 return {name:'',title:'',email,phone:'',country:'',region:'',city:'',linkedin:'',portfolio:'',level:'',industry:'',years:0,
  background:'',objectives:'',experience:[],education:[],certifications:[],skills:[],professionalSkills:[],softSkills:[],tools:[],
  languages:[],projects:[],awards:[],accomplishments:[],preferences:{titles:[],industries:[],countries:[],cities:[],
   arrangements:[],types:[],relocate:false,international:false,authorization:[],sponsorship:'unspecified',salary:'',currency:'',period:'',availability:''}};
}

export const requiresCareerCountry = (p: CareerProfile) =>
 p.preferences.arrangements.length > 0 && !p.preferences.arrangements.includes('remote') &&
 !p.preferences.countries.length;

export const registeredProfile = careerProfile.refine(p=>Boolean(p.name && p.title && p.level), {
 message:'Enter your name, professional title and experience level.',
}).refine(p=>!requiresCareerCountry(p)||Boolean(p.country), {
 message:'Enter a country for local or hybrid roles.',
}).refine(p=>p.experience.every(x=>!x.end||!x.start||x.end>=x.start), {
 message:'An employment end date cannot be before the start date.',
});

export const cvRecord = z.object({
 name:text().min(1), profession:text().min(1), template:z.enum(templates), language:z.enum(languages),
 contact:z.object({email:text(254),phone:text(30),location:text(),linkedin:link,portfolio:link}).strict(),
 summary:long, sections:z.array(z.object({heading:text(),lines:z.array(long).max(40)}).strict()).max(12),
}).strict();
export type CV = z.infer<typeof cvRecord>;
export const cvOptions = z.object({profession:text().min(1),template:z.enum(templates),language:z.enum(languages),
 include:z.array(z.enum(['experience','education','skills','credentials','projects'])).min(1).max(5)}).strict();
export const operationId = z.string().uuid();
export const fee = z.number().int().min(0).max(1000000);
