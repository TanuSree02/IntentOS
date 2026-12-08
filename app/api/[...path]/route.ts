import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { authRequest } from '@/lib/server/auth'
import { businessRequest, rows } from '@/lib/server/business'
import { settingsRequest } from '@/lib/server/settings'
import { currentActor, HttpError } from '@/lib/server/supabase'
import { workflowRequest } from '@/lib/server/workflow'

export const runtime='nodejs'
export const maxDuration=60

type Context={params:Promise<{path:string[]}>}
const headers={'Cache-Control':'private, no-store'}

async function handle(request:Request,{params}:Context) {
  const {path}=await params
  const method=request.method
  const url=new URL(request.url)
  try {
    let body:unknown={}
    if (method!=='GET') {
      const origin=request.headers.get('origin')
      const trusted=new Set([url.origin,process.env.APP_URL?.replace(/\/$/,'')])
      if (request.headers.get('sec-fetch-site')==='cross-site' || (origin && !trusted.has(origin))) throw new HttpError(403,'Cross-origin mutations are restricted.')
      if (Number(request.headers.get('content-length'))>16384) throw new HttpError(413,'Request body is too large.')
      const text=await request.text()
      if (text.length>16384) throw new HttpError(413,'Request body is too large.')
      if (text) {
        if (!request.headers.get('content-type')?.startsWith('application/json')) throw new HttpError(415,'Use application/json.')
        try { body=JSON.parse(text) }
        catch { throw new HttpError(400,'Invalid JSON request.') }
      }
    }
    const key=z.uuid().parse(request.headers.get('idempotency-key') ?? randomUUID())
    let response:unknown
    if (path[0]==='auth' && path.length===2) response=await authRequest(path[1],method,body)
    else {
      const actor=await currentActor()
      if (path[0]==='settings') response=await settingsRequest(actor,path,method,body)
      else if (['intents','workflows','approvals'].includes(path[0])) response=await workflowRequest(actor,path,method,body,key)
      else if (path[0]==='interactions' && path.length===1 && method==='POST') {
        const {mode,surface}=z.object({mode:z.enum(['manual','intent']),surface:z.enum(['orders','transactions','inventory','customers','tasks','reports','intent'])}).parse(body)
        if ((mode==='intent')!==(surface==='intent')) throw new HttpError(400,'Interaction mode does not match the surface.')
        await rows(actor.db.from('interaction_events').upsert({id:key,user_id:actor.profile.id,mode,surface},{ignoreDuplicates:true}))
        response={recorded:true}
      } else response=await businessRequest(actor,path,method,body,url,key)
    }
    return response instanceof Response ? response : Response.json(response,{headers})
  } catch (error) {
    if (error instanceof HttpError) return Response.json({message:error.message,code:error.code,requestId:error.requestId},{status:error.status,headers})
    if (error instanceof z.ZodError) return Response.json({message:`Invalid request. ${error.issues[0]?.path.join('.') || 'Input'}: ${error.issues[0]?.message ?? 'Check the fields.'}`},{status:400,headers})
    console.error('IntentOS API request failed',path[0],error instanceof Error ? error.name : 'UnknownError')
    return Response.json({message:'Unexpected server error. Please try again.'},{status:500,headers})
  }
}

export {handle as GET,handle as POST,handle as PATCH}
