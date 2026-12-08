export const boundedFetch: typeof fetch = (url, init) => {
  const deadline = AbortSignal.timeout(8000)
  const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
  return fetch(url, { ...init, cache: 'no-store', signal })
}
