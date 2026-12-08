export type Role = 'administrator' | 'manager' | 'employee'
export type PermissionDecision = 'allowed' | 'denied' | 'approval_required' | 'pending'
export type WorkflowStatus = 'pending' | 'running' | 'completed' | 'failed' | 'awaiting_approval' | 'retrying' | 'skipped' | 'blocked' | 'cancelled'
export type ExecutionStatus = WorkflowStatus

export type WorkspaceAccess = 'ready' | 'requestable' | 'requested' | 'restricted' | 'verify_email' | 'setup_pending'
export interface User { id: string; name: string; email: string; role: Role; active?: boolean; demo?: boolean; access?: WorkspaceAccess }
export interface Permission { operation: string; role: Role; decision: PermissionDecision }
export interface Intent { id: string; objective: string; createdAt: string; workflowId?: string; interpretation?: string; parameters?: Record<string, unknown> }
export interface WorkflowStep { id: string; workflowId: string; name: string; status: WorkflowStatus; dependencies: string[]; durationMs?: number; input?: unknown; output?: unknown; verification?: string; error?: string }
export interface Workflow { id: string; intentId: string; status: WorkflowStatus; createdAt: string; completedAt?: string; steps: WorkflowStep[]; clarification?: { question: string; options?: string[] }; approval?: ApprovalRequest; events?: ExecutionEvent[]; permissions?: Permission[]; results?: WorkflowResult[]; metrics?: { durationMs: number; manualInteractions: number; intentInteractions: number }; verification?: string; durationMs?: number; planCost?: number; recoveries?: number; intent?: Intent }
export interface ExecutionEvent { id: string; workflowId: string; stepId?: string; timestamp: string; status: WorkflowStatus; message: string }
export interface Order { id: string; customerId: string; productNames: string[]; amount: number; paymentStatus: string; status: string; createdAt: string }
export interface Transaction { id: string; orderId: string; customerId: string; amount: number; method: string; status: string; failureReason?: string; createdAt: string }
export interface Product { id: string; sku: string; name: string; category: string; unitPrice: number }
export interface InventoryItem { id: string; name: string; sku: string; category: string; available: number; minimum: number; unitPrice: number; updatedAt: string }
export interface Customer { id: string; name: string; email: string; orderCount: number; totalSpend: number; status: string; createdAt: string }
export interface Task { id: string; title: string; description: string; priority: 'low' | 'medium' | 'high'; status: 'todo' | 'in_progress' | 'completed'; assigneeId?: string; dueAt?: string; source: 'manual' | 'ai'; workflowId?: string }
export interface Report { id: string; title: string; createdAt: string; format: 'pdf' | 'csv'; status: 'ready' | 'pending' | 'failed' }
export interface AuditLog { id: string; timestamp: string; userId: string; workflowId?: string; action: string; category: string; permission: PermissionDecision; status: WorkflowStatus; before?: unknown; after?: unknown; error?: string; verification?: string }
export interface ApprovalRequest { id: string; workflowId: string; action: string; reason: string; affectedRecords: string[]; expectedChanges: unknown; risk: 'low' | 'medium' | 'high'; status: 'pending' | 'approved' | 'rejected' | 'expired'; expiresAt?: string }

export interface Trend { label: string; value: number; comparison?: number }
export interface Analytics {
  revenue: number
  orders: number
  pendingOrders: number
  pendingTasks: number
  lowStock: number
  executions: number
  failedExecutions: number
  successRate: number | null
  averageDurationMs: number | null
  recoveredExecutions: number
  recoveryRate: number | null
  blockedExecutions: number
  revenueTrend: Trend[]
  paymentFailures: Trend[]
  stockTrend: Trend[]
  efficiency: Trend[]
}
export type WorkflowResult =
  | { kind: 'table' | 'tasks' | 'records'; title: string; rows: Record<string, string | number | boolean | null>[] }
  | { kind: 'chart'; title: string; points: Trend[] }
  | { kind: 'report'; title: string; report: Report }

export interface Preferences {
  name: string
  email: string
  notifications: boolean
  requireReview: boolean
}
export interface Integration {
  name: string
  description: string
  state: 'connected' | 'configured' | 'disconnected' | 'error'
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public requestId?: string) {
    super(message)
    this.name = 'ApiError'
  }
}

const planTimeoutMs = 38000
const executionTimeoutMs = 55000

export async function request<T>(path: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline
  try {
    const response = await fetch(`/api${path}`, {
      ...init,
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...init?.headers },
    })
    if (!response.ok) {
      const body: { message?: string; code?: string; requestId?: string } | null = await response.json().catch(() => null)
      const message = response.status === 403 ? 'Permission denied. ' + (body?.message ?? 'Your role cannot perform this action.') :
        response.status === 401 ? 'Sign in to continue.' :
        body?.message ?? `Request failed (${response.status}).`
      throw new ApiError(response.status, message, body?.code, body?.requestId)
    }
    return await response.json() as T
  } catch (error) {
    if (deadline.aborted) {
      const recovery = path === '/intents' && init?.method === 'POST' ? 'Retry the same objective to recover its plan.' :
        path.startsWith('/workflows/') && init?.method === 'POST' ? 'Refresh the workflow to check its saved state before continuing.' :
        'Refresh and try again.'
      throw new ApiError(504, `IntentOS did not respond within ${timeoutMs / 1000} seconds. ${recovery}`)
    }
    if (error instanceof TypeError) throw new ApiError(503, 'Could not reach the IntentOS server. Check your connection and try again.')
    if (error instanceof SyntaxError) throw new ApiError(502, 'IntentOS returned an unreadable response. Refresh to check the latest state.')
    throw error
  }
}

const segment = encodeURIComponent
const write = (body: unknown, method = 'POST', key = crypto.randomUUID()): RequestInit => ({ method, body: JSON.stringify(body), headers: { 'Idempotency-Key': key } })

export const intentService = {
  listIntents: () => request<Intent[]>('/intents'),
  listWorkflows: () => request<Workflow[]>('/workflows'),
  submitIntent: (objective: string, key?: string) => request<{ intent: Intent; workflow: Workflow }>('/intents', write({ objective }, 'POST', key), planTimeoutMs),
  listApprovals: () => request<ApprovalRequest[]>('/approvals'),
  generateWorkflow: (intentId: string) => request<Workflow>(`/intents/${encodeURIComponent(intentId)}/workflow`, { method: 'POST' }),
  executeWorkflow: (workflowId: string) => request<Workflow>(`/workflows/${encodeURIComponent(workflowId)}/execute`, { method: 'POST' }, executionTimeoutMs),
  getWorkflowStatus: (workflowId: string) => request<Workflow>(`/workflows/${encodeURIComponent(workflowId)}`),
  submitClarification: (workflowId: string, answer: string) => request<Workflow>(`/workflows/${encodeURIComponent(workflowId)}/clarification`, { method: 'POST', body: JSON.stringify({ answer }) }, planTimeoutMs),
  approveAction: (approvalId: string) => request<ApprovalRequest>(`/approvals/${encodeURIComponent(approvalId)}/approve`, { method: 'POST' }),
  rejectAction: (approvalId: string, reason?: string) => request<ApprovalRequest>(`/approvals/${encodeURIComponent(approvalId)}/reject`, { method: 'POST', body: JSON.stringify({ reason }) }),
  retryWorkflowStep: (workflowId: string, stepId: string) => request<Workflow>(`/workflows/${encodeURIComponent(workflowId)}/steps/${encodeURIComponent(stepId)}/retry`, { method: 'POST' }, executionTimeoutMs),
  cancelWorkflow: (workflowId: string) => request<Workflow>(`/workflows/${encodeURIComponent(workflowId)}/cancel`, { method: 'POST' }),
}
export const businessDataService = {
  getOrders: () => request<Order[]>('/orders'), getTransactions: () => request<Transaction[]>('/transactions'),
  getInventory: () => request<InventoryItem[]>('/inventory'), getProducts: () => request<Product[]>('/products'), getCustomers: () => request<Customer[]>('/customers'),
  getTasks: () => request<Task[]>('/tasks'), getReports: () => request<Report[]>('/reports'),
  generateReport: (input: { period: string; format: 'pdf' | 'csv' }) => request<Report>('/reports', write(input)),
  getAuditHistory: () => request<AuditLog[]>('/audit'),
}

export const workspaceService = {
  trackInteraction: (mode: 'manual' | 'intent', surface: string) => request<{ recorded: boolean }>('/interactions', write({ mode, surface })),
  analytics: (days: string) => request<Analytics>(`/analytics?days=${segment(days)}`),
  events: () => request<ExecutionEvent[]>('/activity'),
  notifications: () => request<{ id: string; title: string; message: string }[]>('/notifications'),
  session: () => request<User | null>('/auth/session'),
  requestDemoAccess: () => request<{ access: 'requested' }>('/auth/request-demo-access', write({})),
  resendConfirmation: (email: string) => request<{ accepted: boolean }>('/auth/resend-confirmation', write({ email })),
  authenticate: (mode: 'login' | 'register', email: string, password: string) =>
    request<{ user?: User; confirmationRequired?: boolean }>(`/auth/${mode}`, write({ email, password })),
  signOut: () => request<{ signedOut: boolean }>('/auth/logout', write({})),
  resetPassword: (email: string) => request<{ accepted: boolean }>('/auth/reset-password', write({ email })),
  preferences: () => request<Preferences>('/settings/preferences'),
  savePreferences: (preferences: Preferences) => request<Preferences>('/settings/preferences', write(preferences, 'PATCH')),
  permissions: () => request<Permission[]>('/settings/permissions'),
  integrations: () => request<Integration[]>('/settings/integrations'),
}

export const recordService = {
  updateOrder: (id: string, status: string, previousStatus: string) => request<Order>(`/orders/${segment(id)}`, write({ status, previousStatus }, 'PATCH')),
  customerActivity: (id: string) => request<{ orders: Order[]; transactions: Transaction[] }>(`/customers/${segment(id)}/activity`),
  restock: (id: string) => request<Task>(`/inventory/${segment(id)}/restock`, write({})),
  createTask: (task: Pick<Task, 'title' | 'description' | 'priority' | 'status' | 'dueAt' | 'assigneeId'>) =>
    request<Task>('/tasks', write(task)),
  updateTask: (id: string, status: Task['status']) => request<Task>(`/tasks/${segment(id)}`, write({ status }, 'PATCH')),
  reportPreview: (id: string) => request<{ title: string; summary: string; rows: Record<string, string>[] }>(`/reports/${segment(id)}/preview`),
  exportReport: async (id: string, format: Report['format']) => {
    const response = await fetch(`/api/reports/${segment(id)}/export?format=${format}`)
    if (!response.ok) throw new ApiError(response.status, response.status === 403 ? 'Permission denied.' : 'Report download is unavailable.')
    return response.blob()
  },
}
