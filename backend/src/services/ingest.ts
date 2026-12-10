import fs from 'fs';
import pdf from 'pdf-parse';
import { prisma } from '../db';
import { embed } from './ai';

function splitText(text: string, maxChars=1100, overlap=160) {
  const chunks:string[]=[]; let start=0;
  while(start<text.length){
    let end=Math.min(start+maxChars,text.length);
    if(end<text.length){const boundary=text.lastIndexOf(' ',end);if(boundary>start+maxChars*0.65)end=boundary;}
    const part=text.slice(start,end).trim();if(part)chunks.push(part);start=Math.max(end-overlap,start+1);
  }
  return chunks;
}
export async function ingestPdf(documentId:string, versionId:string, filePath:string) {
  const pageTexts:string[]=[];
  await pdf(fs.readFileSync(filePath), { pagerender: async (page:any)=>{
    const tc=await page.getTextContent();
    const pageText=tc.items.map((i:any)=>i.str).join(' ').trim();
    pageTexts.push(pageText);
    return pageText;
  }});
  const pages=pageTexts.filter(Boolean);
  if(!pages.length)throw new Error('No extractable text found. This PDF may be scanned; OCR is not enabled in this MVP.');
  let index=0;
  for(let p=0;p<pages.length;p++){
    for(const content of splitText(pages[p])){
      const vector=await embed(content);
      const vectorSql=`[${vector.join(',')}]`;
      await prisma.$executeRaw`INSERT INTO "DocumentChunk" ("id","documentVersionId","content","pageNumber","chunkIndex","embedding") VALUES (${crypto.randomUUID()},${versionId},${content},${p+1},${index},${vectorSql}::vector)`;
      index++;
    }
  }
  if(index===0)throw new Error('No readable text chunks were produced from this PDF.');
  await prisma.document.update({where:{id:documentId},data:{status:'ready'}});
}
