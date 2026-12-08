import { HttpError } from './supabase'

export async function withActionRetry<T>(action:()=>Promise<T>,options:{
  eligible:boolean
  deadline:number
  onRetry:()=>void
  delayMs?:number
}) {
  try { return await action() }
  catch (error) {
    if (!options.eligible || Date.now()>=options.deadline ||
        !(error instanceof HttpError) || ![503,504].includes(error.status)) throw error
    options.onRetry()
    await new Promise((resolve)=>setTimeout(resolve,options.delayMs ?? 250))
    return action()
  }
}
