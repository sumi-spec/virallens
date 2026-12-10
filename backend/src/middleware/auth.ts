import { Request,Response,NextFunction } from 'express';
import jwt from 'jsonwebtoken';
declare global { namespace Express { interface Request { userId?: string; isDemo?: boolean } } }
export function auth(req:Request,res:Response,next:NextFunction){
  const token=req.headers.authorization?.replace(/^Bearer\s+/i,'');
  if(!token) return res.status(401).json({error:'Authentication required'});
  try { const payload=jwt.verify(token,process.env.JWT_SECRET!) as {sub:string;demo?:boolean}; req.userId=payload.sub; req.isDemo=Boolean(payload.demo); next(); }
  catch { return res.status(401).json({error:'Invalid or expired session'}); }
}
