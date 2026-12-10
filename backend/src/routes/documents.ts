import {Router} from 'express'; import multer from 'multer'; import path from 'path'; import fs from 'fs'; import {z} from 'zod'; import {prisma} from '../db'; import {ingestPdf,ingestSections} from '../services/ingest'; import {fetchGitHubSource} from '../services/github'; import {createDemoGitHubDoc,createDemoPdfDoc,deleteDemoDoc,listDemoDocs,replaceDemoPdfDoc} from '../services/demo';
const router=Router(); const dir=process.env.UPLOAD_DIR||'./uploads'; fs.mkdirSync(dir,{recursive:true});
const githubSchema=z.object({repoUrl:z.string().trim().min(3).max(500),branch:z.string().trim().max(120).optional(),path:z.string().trim().max(500).optional(),maxFiles:z.number().int().min(1).max(50).optional(),token:z.string().trim().max(300).optional()});
const upload=multer({storage:multer.diskStorage({destination:dir,filename:(_r,f,cb)=>cb(null,`${crypto.randomUUID()}${path.extname(f.originalname).toLowerCase()}`)}),limits:{fileSize:Number(process.env.MAX_FILE_MB||20)*1024*1024},fileFilter:(_r,f,cb)=>cb(null,f.mimetype==='application/pdf'&&path.extname(f.originalname).toLowerCase()==='.pdf')});
router.get('/',async(req,res)=>{if(req.isDemo)return res.json(listDemoDocs(req.userId!));const docs=await prisma.document.findMany({where:{userId:req.userId},orderBy:{updatedAt:'desc'},select:{id:true,name:true,size:true,status:true,activeVersion:true,createdAt:true,updatedAt:true}});res.json(docs);});
router.post('/',upload.single('file'),async(req,res)=>{if(!req.file)return res.status(400).json({error:'Upload a PDF file (20 MB maximum)'});if(req.isDemo){try{const result=await createDemoPdfDoc(req.userId!,path.basename(req.file.originalname),req.file.size,req.file.path);return res.status(201).json(result);}catch(e){try{fs.unlinkSync(req.file.path)}catch{}return res.status(422).json({error:e instanceof Error?e.message:'Could not process PDF'});}}const doc=await prisma.document.create({data:{userId:req.userId!,name:path.basename(req.file.originalname),mimeType:'application/pdf',size:req.file.size,storagePath:req.file.path,status:'processing'}});const version=await prisma.documentVersion.create({data:{documentId:doc.id,version:1,storagePath:req.file.path}});try{await ingestPdf(doc.id,version.id,req.file.path);res.status(201).json({id:doc.id,name:doc.name,status:'ready',activeVersion:1});}catch(e){await prisma.document.update({where:{id:doc.id},data:{status:'failed'}});res.status(422).json({error:e instanceof Error?e.message:'Could not process PDF',documentId:doc.id});}});
router.post('/github',async(req,res)=>{
  const parsed=githubSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:'Provide a valid GitHub repository URL or owner/repo.'});
  let source;
  try{
    source=await fetchGitHubSource(parsed.data);
  }catch(e){
    return res.status(422).json({error:e instanceof Error?e.message:'Could not fetch repository from GitHub'});
  }
  const snapshotText=source.files.map(f=>`=== ${f.path} ===\n${f.content}`).join('\n\n');
  const storagePath=path.join(dir,`${crypto.randomUUID()}.github.txt`);
  fs.writeFileSync(storagePath,snapshotText,'utf8');
  const size=Buffer.byteLength(snapshotText,'utf8');
  if(req.isDemo){
    try{
      const result=createDemoGitHubDoc(req.userId!,source,size,storagePath);
      return res.status(201).json(result);
    }catch(e){
      try{fs.unlinkSync(storagePath)}catch{}
      return res.status(422).json({error:e instanceof Error?e.message:'Could not index GitHub files'});
    }
  }
  const doc=await prisma.document.create({data:{userId:req.userId!,name:source.displayName,mimeType:'text/plain',size,storagePath,status:'processing'}});
  const version=await prisma.documentVersion.create({data:{documentId:doc.id,version:1,storagePath}});
  try{
    await ingestSections(doc.id,version.id,source.files.map((f,idx)=>({pageNumber:idx+1,text:f.content,prefix:`[File: ${f.path}]`})));
    res.status(201).json({id:doc.id,name:doc.name,status:'ready',activeVersion:1,fileCount:source.files.length,skippedCount:source.skippedCount});
  }catch(e){
    await prisma.document.update({where:{id:doc.id},data:{status:'failed'}});
    res.status(422).json({error:e instanceof Error?e.message:'Could not index GitHub files',documentId:doc.id});
  }
});
router.post('/:id/replace',upload.single('file'),async(req,res)=>{if(!req.file)return res.status(400).json({error:'Upload a PDF file'});if(req.isDemo){try{const result=await replaceDemoPdfDoc(req.userId!,req.params.id,path.basename(req.file.originalname),req.file.size,req.file.path);if(!result)return res.status(404).json({error:'Document not found'});return res.json(result);}catch(e){return res.status(422).json({error:e instanceof Error?e.message:'Could not process replacement'});}}const doc=await prisma.document.findFirst({where:{id:req.params.id,userId:req.userId}});if(!doc){fs.unlinkSync(req.file.path);return res.status(404).json({error:'Document not found'});}const next=doc.activeVersion+1;const version=await prisma.documentVersion.create({data:{documentId:doc.id,version:next,storagePath:req.file.path}});await prisma.document.update({where:{id:doc.id},data:{name:path.basename(req.file.originalname),size:req.file.size,storagePath:req.file.path,activeVersion:next,status:'processing'}});try{await ingestPdf(doc.id,version.id,req.file.path);res.json({id:doc.id,status:'ready',activeVersion:next});}catch(e){res.status(422).json({error:e instanceof Error?e.message:'Could not process replacement'});}});
router.delete('/:id',async(req,res)=>{if(req.isDemo){const deleted=deleteDemoDoc(req.userId!,req.params.id);if(!deleted)return res.status(404).json({error:'Document not found'});return res.json({success:true});}const doc=await prisma.document.findFirst({where:{id:req.params.id,userId:req.userId},include:{versions:true}});if(!doc)return res.status(404).json({error:'Document not found'});await prisma.document.delete({where:{id:doc.id}});for(const v of doc.versions){try{fs.unlinkSync(v.storagePath)}catch{}}try{fs.unlinkSync(doc.storagePath)}catch{}res.json({success:true});});
export default router;
