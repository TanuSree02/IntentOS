import { z } from 'zod'
import type { Integration, Permission, Role } from '@/lib/services'
import { rows } from './business'
import { HttpError, logAudit, type Actor } from './supabase'

const labels:Record<string,string>={
  read_business:'View business records',write_tasks:'Create and manage tasks',create_reports:'Generate reports',
  use_intents:'Submit and execute intents',update_orders:'Update order status',approve_changes:'Approve sensitive actions',
  view_audit:'Read audit history',manage_roles:'Manage roles',
}

export async function settingsRequest(actor:Actor,path:string[],method:string,body:unknown) {
  const area=path[1]
  if (path.length!==2) throw new HttpError(404,'Settings endpoint not found.')
  const {profile,db}=actor
  if (area==='preferences' && ['GET','PATCH'].includes(method)) {
    if (method==='GET') return {name:profile.name,email:actor.email,notifications:profile.notifications,requireReview:profile.require_review}
    const input=z.object({name:z.string().trim().max(100),notifications:z.boolean(),requireReview:z.boolean()}).parse(body)
    const updated=await rows<typeof profile>(db.from('profiles').update({name:input.name,notifications:input.notifications,require_review:input.requireReview})
      .eq('id',profile.id).select('id,name,role,active,notifications,require_review').single())
    await logAudit(actor,'Update preferences','allowed','completed')
    return {name:updated.name,email:actor.email,notifications:updated.notifications,requireReview:updated.require_review}
  }
  if (area==='permissions' && method==='GET') {
    const grants=await rows<{role:Role;operation:string}[]>(db.from('role_permissions').select('role,operation'))
    const roles:Role[]=['administrator','manager','employee']
    return Object.entries(labels).flatMap(([operation,label])=>roles.map((role):Permission=>({operation:label,role,
      decision:grants.some((grant)=>grant.operation===operation && grant.role===role) ? 'allowed' : 'denied'})))
  }
  if (area==='integrations' && method==='GET') {
    const entries:Integration[]=[
      {name:'Supabase PostgreSQL',description:'Authenticated database query verified',state:'connected'},
      {name:'Supabase Auth',description:'Authenticated session verified',state:'connected'},
      {name:'Gemini AI',description:process.env.GEMINI_API_KEY ? 'Key configured. Availability is checked when you submit an intent.' : 'Server key required',state:process.env.GEMINI_API_KEY ? 'configured' : 'disconnected'},
      {name:'Next.js API',description:'Workspace API responded',state:'connected'},
    ]
    await rows(db.from('roles').select('id').limit(1))
    return entries
  }
  throw new HttpError(404,'Settings endpoint not found.')
}
