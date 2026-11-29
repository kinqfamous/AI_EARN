import type { CV } from './schema';

export async function extractPDF(file:File,maxBytes:number,maxPages:number) {
 if(file.type!=='application/pdf'||!/\.pdf$/i.test(file.name)||file.size>maxBytes)throw new Error('Select a PDF within the size limit.');
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-')throw new Error('The selected file is not a valid PDF.');
 const {getDocument,GlobalWorkerOptions}=await import('pdfjs-dist');
 GlobalWorkerOptions.workerSrc='/careers-assets/pdfjs/pdf.worker.min.mjs';
 const task=getDocument({data:bytes,useSystemFonts:false,enableXfa:false,useWasm:false,stopAtErrors:true,cMapUrl:'/careers-assets/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/careers-assets/pdfjs/standard_fonts/'});
 try{
  const pdf=await task.promise;
  if(pdf.numPages>maxPages)throw new Error('This PDF exceeds the page limit.');
  const chunks=[];
  for(let i=1;i<=pdf.numPages;i++){
   const page=await pdf.getPage(i);
   const {items}=await page.getTextContent();
   chunks.push(items.map(x=>'str'in x?x.str+(x.hasEOL?'\n':' '):'').join(''));
   page.cleanup();
   if(chunks.join('\n').length>=24000)break;
  }
  const content=chunks.join('\n').trim().slice(0,24000);
  if(content.length<50)throw new Error('This PDF does not have enough selectable text. Continue with manual entry.');
  return content;
 } finally {await task.destroy();}
}

export async function renderPDF(cv:CV,fontBytes:ArrayBuffer) {
 const [{PDFDocument,rgb},{default:fontkit}]=await Promise.all([import('pdf-lib'),import('@pdf-lib/fontkit')]);
 const document=await PDFDocument.create();
 document.registerFontkit(fontkit);
 document.setTitle(cv.name+' — '+cv.profession);
 const font=await document.embedFont(fontBytes,{subset:true});
 const width=595, height=842, margin=cv.template==='Minimalist'?52:45;
 const accent=cv.template==='Modern'?rgb(0.07,0.3,0.36):rgb(0.12,0.12,0.12);
 let page=document.addPage([width,height]), y=height-margin;
 function line(text:string,size:number,color=rgb(0.1,0.1,0.1)){
  if(y<margin+size){page=document.addPage([width,height]);y=height-margin;}
  page.drawText(text,{x:margin,y:y-size,size,font,color});
  y-=size+6;
 }
 function paragraph(text:string,size=10,color?:ReturnType<typeof rgb>){
  let buffer='';
  for(const word of text.split(/\s+/u)){
   if(!word)continue;
   const next=buffer?buffer+' '+word:word;
   if(font.widthOfTextAtSize(next,size)<=width-2*margin){buffer=next;continue;}
   if(buffer)line(buffer,size,color);
   buffer='';
   for(const char of word){
    if(font.widthOfTextAtSize(buffer+char,size)>width-2*margin){line(buffer,size,color);buffer='';}
    buffer+=char;
   }
  }
  if(buffer)line(buffer,size,color);
 }
 paragraph(cv.name,cv.template==='Modern'?26:22,accent);
 paragraph(cv.profession,14);
 paragraph(Object.values(cv.contact).filter(Boolean).join(' · '));
 if(cv.summary){y-=10;paragraph('Summary',14,accent);paragraph(cv.summary);}
 for(const section of cv.sections){
  if(!section.lines.length)continue;
  if(y<margin+52){page=document.addPage([width,height]);y=height-margin;}
  y-=10;paragraph(section.heading,14,accent);
  for(const text of section.lines)paragraph(text);
 }
 return document.save();
}
export async function downloadPDF(cv:CV) {
 const font=await fetch('/careers-assets/DejaVuSans.ttf');
 if(!font.ok)throw new Error('The PDF font is unavailable.');
 const bytes=await renderPDF(cv,await font.arrayBuffer());
 const url=URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer],{type:'application/pdf'}));
 const anchor=document.createElement('a');
 anchor.href=url;anchor.download=(cv.profession.replace(/[^\p{L}\p{N}]+/gu,'-').slice(0,80)||'career')+'.pdf';
 anchor.click();
 setTimeout(()=>URL.revokeObjectURL(url),30000);
}
