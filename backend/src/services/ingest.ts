import fs from 'fs';
import pdf from 'pdf-parse';
import { prisma } from '../db';
import { embed } from './ai';

export interface TextSection {
  pageNumber: number;
  text: string;
  prefix?: string;
}

export function splitText(text: string, maxChars=1100, overlap=160) {
  const chunks:string[]=[]; let start=0;
  while(start<text.length){
    let end=Math.min(start+maxChars,text.length);
    if(end<text.length){const boundary=text.lastIndexOf(' ',end);if(boundary>start+maxChars*0.65)end=boundary;}
    const part=text.slice(start,end).trim();if(part)chunks.push(part);start=Math.max(end-overlap,start+1);
  }
  return chunks;
}

export async function extractPdfPages(filePath:string): Promise<string[]> {
  const pageTexts:string[]=[];
  await pdf(fs.readFileSync(filePath), { pagerender: async (page:any)=>{
    const tc=await page.getTextContent();
    const pageText=tc.items.map((i:any)=>i.str).join(' ').trim();
    pageTexts.push(pageText);
    return pageText;
  }});
  const pages=pageTexts.filter(Boolean);
  if(!pages.length)throw new Error('No extractable text found. This PDF may be scanned; OCR is not enabled in this MVP.');
  return pages;
}

export async function ingestSections(documentId:string, versionId:string, sections:TextSection[]) {
  let index=0;
  for(const section of sections){
    for(const rawPart of splitText(section.text)){
      const content=section.prefix?`${section.prefix}\n${rawPart}`:rawPart;
      const vector=await embed(content);
      const vectorSql=`[${vector.join(',')}]`;
      await prisma.$executeRaw`INSERT INTO "DocumentChunk" ("id","documentVersionId","content","pageNumber","chunkIndex","embedding") VALUES (${crypto.randomUUID()},${versionId},${content},${section.pageNumber},${index},${vectorSql}::vector)`;
      index++;
    }
  }
  if(index===0)throw new Error('No readable text chunks were produced from this source.');
  await prisma.document.update({where:{id:documentId},data:{status:'ready'}});
}

export async function ingestPdf(documentId:string, versionId:string, filePath:string) {
  const pages=await extractPdfPages(filePath);
  await ingestSections(
    documentId,
    versionId,
    pages.map((text, idx) => ({ pageNumber: idx + 1, text }))
  );
}
