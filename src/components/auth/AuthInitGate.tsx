'use client'

import { usePathname } from 'next/navigation'
import AuthInit from '@/components/auth/AuthInit'
import { showAgenPazTrial, trialPath } from '@/lib/agenpazTrial/display'

const AUTH_REQUIRED_PREFIXES = ['/ops', '/order', '/account']

export default function AuthInitGate() {
  const pathname = usePathname() || ''

  if (showAgenPazTrial() && pathname.replace(/\/$/, '') === trialPath) return null

  const shouldInitAuth = AUTH_REQUIRED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
  if (!shouldInitAuth) return null

  return <AuthInit />
}
