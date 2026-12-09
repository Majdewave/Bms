import { useEffect, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ToastContainer } from 'react-toastify'
import { ClipboardList, LogOut, Menu, UserRound, X } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { useTranslation } from 'react-i18next'
import LanguageSwitcher from '@/components/LanguageSwitcher'
import InterpretationTemplateManager from '@/components/interpreter/InterpretationTemplateManager'
import { getInterpreterMediaPreloadManager } from '@/pages/interpreter/interpreterMediaPreloadManager'

export default function InterpreterLayout() {
  const { user, logout } = useAuth()
  const { t, i18n } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const isRTL = i18n.dir() === 'rtl'
  const isProfileRoute = location.pathname === '/interpreter/profile'
  const isViewerRoute = location.pathname.startsWith('/interpreter/requests/')
  const tenantId = user?.businessId ?? localStorage.getItem('tenantId') ?? ''

  useEffect(() => {
    const mediaPreloadManager = getInterpreterMediaPreloadManager()
    mediaPreloadManager.setScope(user?.id, tenantId)
    return () => mediaPreloadManager.clear()
  }, [tenantId, user?.id])

  const handleLogout = () => {
    setMobileMenuOpen(false)
    logout()
    navigate('/login', { replace: true })
  }

  return (
    <div className={`min-h-screen bg-slate-50 ${isViewerRoute ? 'flex h-screen flex-col overflow-hidden' : ''}`} dir={isRTL ? 'rtl' : 'ltr'}>
      <header className="shrink-0 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <img
              src="/clienta-logo.png"
              alt="Clienta"
              className="h-9 w-auto"
            />

            <div className="hidden border-s border-slate-200 ps-3 sm:block">
              <div className="text-sm font-semibold text-slate-900">
                {t('interpreter.portalTitle')}
              </div>
              <div className="text-xs text-slate-500">
                {t('interpreter.portalSubtitle')}
              </div>
            </div>
          </div>

          <div className="hidden items-center gap-3 sm:flex">
            <nav aria-label={t('interpreter.portalTitle')} className="flex items-center rounded-xl border border-slate-200 bg-slate-50 p-1">
              <button
                type="button"
                aria-current={!isProfileRoute ? 'page' : undefined}
                onClick={() => navigate('/interpreter/requests')}
                className={`inline-flex min-h-9 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition ${
                  !isProfileRoute
                    ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-200/70'
                    : 'text-slate-600 hover:bg-white hover:text-blue-700'
                }`}
              >
                <ClipboardList className="h-4 w-4" />
                {t('interpreter.myInterpretations')}
              </button>
              <InterpretationTemplateManager />
              <button
                type="button"
                aria-current={isProfileRoute ? 'page' : undefined}
                onClick={() => navigate('/interpreter/profile')}
                className={`inline-flex min-h-9 items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-semibold transition ${
                  isProfileRoute
                    ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-200/70'
                    : 'text-slate-600 hover:bg-white hover:text-blue-700'
                }`}
              >
                <UserRound className="h-4 w-4 text-teal-600" />
                <span>{t('interpreter.myProfile')}</span>
              </button>
            </nav>
            <LanguageSwitcher />
            <div className="ms-4 border-s border-slate-200 ps-4 text-end">
              <div className="text-sm font-medium text-slate-900">
                {user?.name}
              </div>
              <div className="text-xs text-slate-500">
                {t('interpreter.portalTitle')}
              </div>
            </div>

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <LogOut className="h-4 w-4" />
              {t('interpreter.logout')}
            </button>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen((open) => !open)}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-200 text-slate-700 sm:hidden"
            aria-label={mobileMenuOpen ? t('common.close') : t('interpreter.portalTitle')}
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
        {mobileMenuOpen && (
          <div className="border-t border-slate-100 px-4 py-3 sm:hidden">
            <div className="mx-auto flex max-w-7xl flex-col gap-2">
              <button type="button" aria-current={!isProfileRoute ? 'page' : undefined} onClick={() => { navigate('/interpreter/requests'); setMobileMenuOpen(false) }} className={`inline-flex min-h-10 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold ${!isProfileRoute ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-200/70' : 'text-slate-700 hover:bg-slate-100'}`}>
                <ClipboardList className="h-4 w-4" />{t('interpreter.myInterpretations')}
              </button>
              <InterpretationTemplateManager onOpen={() => setMobileMenuOpen(false)} />
              <button type="button" aria-current={isProfileRoute ? 'page' : undefined} onClick={() => { navigate('/interpreter/profile'); setMobileMenuOpen(false) }} className={`inline-flex min-h-10 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold ${isProfileRoute ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-200/70' : 'text-slate-700 hover:bg-slate-100'}`}>
                <UserRound className="h-4 w-4 text-teal-600" />{t('interpreter.myProfile')}
              </button>
              <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-2">
                <LanguageSwitcher />
                <button type="button" onClick={handleLogout} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">
                  <LogOut className="h-4 w-4" />{t('interpreter.logout')}
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      <main
        data-interpreter-viewer-surface=""
        className={isViewerRoute
          ? 'min-h-0 flex-1 overflow-hidden [&:fullscreen]:h-screen [&:fullscreen]:w-screen'
          : 'mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8'}
      >
        <Outlet />
        <ToastContainer
          containerId="interpreter-viewer"
          position="top-center"
          newestOnTop
          limit={4}
        />
      </main>
    </div>
  )
}

