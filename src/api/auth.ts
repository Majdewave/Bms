import { post, get } from './apiClient'

// Authentication API
export type UserRole = 'admin' | 'staff' | 'client'

export interface LoginRequest {
  email: string
  password: string
}

export interface AuthUser {
  id: string
  email: string
  name: string
  role: UserRole
  businessId?: string
  avatar?: string
  stampUrl?: string
  useStamp?: boolean
}

export interface LoginResponse {
  user: AuthUser
  token: string
}

export interface MembershipSelectionOption {
  id: string
  tenantName: string
  roleLabel?: string | null
  role: string
}

export interface MembershipSelectionRequired {
  selectionRequired: true
  selectionToken: string
  expiresAtUtc: string
  memberships: MembershipSelectionOption[]
}

export type LoginResult = LoginResponse | MembershipSelectionRequired

const finishLogin = async (response: LoginResponse): Promise<LoginResponse> => {
  localStorage.setItem('token', response.token)
  const user = await getCurrentUser()
  return { token: response.token, user: user ?? response.user }
}

export const login = async (credentials: LoginRequest): Promise<LoginResult> => {
  localStorage.removeItem('token')
  localStorage.removeItem('tenantId')
  const response = await post<LoginResult>('/api/auth/login', credentials)
  if ('selectionRequired' in response && response.selectionRequired) {
    return response
  }

  return finishLogin(response)
}

export const selectMembership = async (
  selectionToken: string,
  membershipId: string
): Promise<LoginResponse> => {
  const response = await post<LoginResponse>('/api/auth/login/select-membership', {
    selectionToken,
    membershipId,
  })
  return finishLogin(response)
}

export const logout = async (): Promise<void> => {
  localStorage.removeItem('token')
  localStorage.removeItem('refreshToken')
  localStorage.removeItem('tenantId')
  window.location.href = '/login'
}

export const getCurrentUser = async (): Promise<AuthUser | null> => {
   
  if (window.location.pathname === "/upgrade") {
    return null
  }
  
  const token = localStorage.getItem('token')
  
  if (!token) {
    return null
  }

  try {
    const user = await get<AuthUser>('/api/auth/me')
    return user
  } catch (error) {
    return null
  }
}
