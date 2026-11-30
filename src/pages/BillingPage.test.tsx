// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

const mocks = vi.hoisted(() => ({
  language: 'en',
  useTenant: vi.fn(),
  usePlatformConfig: vi.fn(),
  changePlan: vi.fn(),
  createCheckoutSession: vi.fn(),
  createBillingPortal: vi.fn(),
  redirectToBillingPortal: vi.fn(),
}))

vi.mock('@/hooks/useTenant', () => ({ useTenant: mocks.useTenant }))
vi.mock('@/hooks/usePlatformConfig', () => ({ usePlatformConfig: mocks.usePlatformConfig }))
vi.mock('@/services/billingService', () => ({
  PlanType: { Trial: 0, Basic: 1, Pro: 2, Enterprise: 3, USImaging: 4 },
  changePlan: mocks.changePlan,
  createCheckoutSession: mocks.createCheckoutSession,
  createBillingPortal: mocks.createBillingPortal,
}))
vi.mock('@/utils/billingPortalNavigation', () => ({
  redirectToBillingPortal: mocks.redirectToBillingPortal,
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { date?: string }) => {
      const clinicFeatureTranslations: Record<string, Record<string, string>> = {
        en: {
          clientAppointments: 'Client & Appointment Management', invoicesDocuments: 'Invoices & Documents', prescriptions: 'Prescriptions', staffManagement: 'Staff Management', reports: 'Reports',
          everythingBasic: 'Everything in BASIC', advancedClinicTools: 'Advanced Clinic Tools', advancedReports: 'Advanced Reports', moreComingSoon: 'More features coming soon',
          everythingPro: 'Everything in PRO', medicalImaging: 'Medical Imaging / DICOM', dentalModule: 'Dental Module', advancedClinicCapabilities: 'Advanced Clinic Capabilities', prioritySupport: 'Priority Support', completeInterpretationWorkflow: 'Complete interpretation workflow', ultrasoundInstallation: 'Ultrasound device integration installed by the CLIENTA team', ultrasoundAndXrayInstallation: 'Ultrasound and X-ray device integration installed by the CLIENTA team',
        },
        he: {
          clientAppointments: 'ניהול לקוחות ותורים', invoicesDocuments: 'חשבוניות ומסמכים', prescriptions: 'מרשמים', staffManagement: 'ניהול צוות', reports: 'דוחות',
          everythingBasic: 'כל מה שכלול ב-BASIC', advancedClinicTools: 'כלים מתקדמים לניהול המרפאה', advancedReports: 'דוחות מתקדמים', moreComingSoon: 'יכולות נוספות בקרוב',
          everythingPro: 'כל מה שכלול ב-PRO', medicalImaging: 'דימות רפואי / DICOM', dentalModule: 'מודול רפואת שיניים', advancedClinicCapabilities: 'יכולות מתקדמות למרפאה', prioritySupport: 'תמיכה בעדיפות', completeInterpretationWorkflow: 'תהליך פענוח מלא', ultrasoundInstallation: 'חיבור מכשירי אולטרסאונד על ידי צוות ההתקנות של CLIENTA', ultrasoundAndXrayInstallation: 'חיבור מכשירי אולטרסאונד ורנטגן על ידי צוות ההתקנות של CLIENTA',
        },
        ar: {
          clientAppointments: 'إدارة العملاء والمواعيد', invoicesDocuments: 'الفواتير والمستندات', prescriptions: 'الوصفات الطبية', staffManagement: 'إدارة الطاقم', reports: 'التقارير',
          everythingBasic: 'كل ما يتضمنه BASIC', advancedClinicTools: 'أدوات متقدمة لإدارة العيادة', advancedReports: 'تقارير متقدمة', moreComingSoon: 'ميزات إضافية قريبًا',
          everythingPro: 'كل ما يتضمنه PRO', medicalImaging: 'التصوير الطبي / DICOM', dentalModule: 'وحدة طب الأسنان', advancedClinicCapabilities: 'قدرات متقدمة للعيادة', prioritySupport: 'دعم ذو أولوية', completeInterpretationWorkflow: 'سير عمل كامل للتفسير', ultrasoundInstallation: 'تركيب أجهزة الموجات فوق الصوتية بواسطة فريق CLIENTA', ultrasoundAndXrayInstallation: 'تركيب أجهزة الموجات فوق الصوتية والأشعة السينية بواسطة فريق CLIENTA',
        },
      }
      const featurePrefix = 'billing.clinicPlans.features.'
      if (key.startsWith(featurePrefix)) {
        return clinicFeatureTranslations[mocks.language][key.slice(featurePrefix.length)] ?? key
      }
      const messages: Record<string, string> = {
        'billing.clinicPlans.title': 'Clinic subscription plans',
        'billing.clinicPlans.basic': 'BASIC',
        'billing.clinicPlans.pro': 'PRO',
        'billing.clinicPlans.enterprise': 'ENTERPRISE',
        'billing.clinicPlans.usImaging': mocks.language === 'he' ? 'דימות אולטרסאונד' : mocks.language === 'ar' ? 'تصوير بالموجات فوق الصوتية' : 'US Imaging',
        'billing.clinicPlans.perMonth': '/ month',
        'billing.clinicPlans.available': mocks.language === 'he' ? 'מוכן לרכישה' : mocks.language === 'ar' ? 'جاهز للشراء' : 'Ready to purchase',
        'billing.clinicPlans.comingSoon': 'Coming Soon',
        'billing.clinicPlans.choosePlan': 'Choose plan',
        'billing.clinicPlans.currentPlan': mocks.language === 'he' ? 'המסלול הנוכחי' : mocks.language === 'ar' ? 'الخطة الحالية' : 'Current Plan',
        'billing.clinicPlans.planActive': mocks.language === 'he' ? 'המנוי פעיל' : mocks.language === 'ar' ? 'الخطة نشطة' : 'PLAN ACTIVE',
        'billing.clinicPlans.legacyPro': 'Legacy Pro subscription',
        'billing.clinicPlans.scheduled': 'Scheduled',
        'billing.clinicPlans.effectiveDate': `Effective: ${options?.date ?? ''}`,
        'billing.clinicPlans.switchToBasic': 'Switch to Basic',
        'billing.clinicPlans.changeToEnterprise': 'Change to Enterprise',
        'billing.clinicPlans.changeToUSImaging': 'Change to US Imaging',
        'billing.clinicPlans.prorationWarning': 'Stripe may charge a prorated amount.',
        'billing.clinicPlans.changeComplete': 'Plan updated.',
        'billing.clinicPlans.changeScheduled': 'Plan change scheduled.',
        'billing.clinicPlans.changeFailed': 'Plan change failed.',
        'billing.activeTitle': 'Pro Plan Active',
        'billing.loading': 'Loading',
        'billing.loadError': 'Could not load billing',
        'billing.manageBilling': 'Manage billing',
        'billing.portalUnavailable': 'Billing management is unavailable.',
        'billing.redirect': 'Redirecting...',
      }
      return messages[key] ?? key
    },
    i18n: { language: mocks.language },
  }),
}))

import BillingPage from './admin/BillingPage'
import ClinicSubscriptionPlans from '@/components/ClinicSubscriptionPlans'

describe('active Clinic Billing plan management', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.language = 'en'
    mocks.useTenant.mockReturnValue({
      tenant: {
        id: 'tenant-clinic',
        productType: 'clinic',
        plan: 'Pro',
        subscriptionStatus: 'Active',
        scheduledPlan: null,
        scheduledPlanChangeAt: null,
        isSuspended: false,
      },
      daysLeft: 0,
      loading: false,
      error: null,
    })
    mocks.usePlatformConfig.mockReturnValue({ config: { defaultTrialDays: 14, proMonthlyPrice: 46, proAnnualPrice: 460 } })
  })

  afterEach(cleanup)

  it('renders Basic, legacy Pro, US Imaging, and Enterprise management cards for an active Clinic', () => {
    render(<BillingPage />)

    expect(screen.getByRole('region', { name: 'Clinic subscription plans' })).toBeInTheDocument()
    expect(screen.queryByText('Pro Plan Active')).not.toBeInTheDocument()
    expect(screen.getByText('PRO PLAN ACTIVE')).toBeInTheDocument()
    expect(screen.getByText('Current Plan')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'BASIC' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'PRO' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'US Imaging' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'ENTERPRISE' })).toBeInTheDocument()
    for (const feature of [
      'Client & Appointment Management', 'Invoices & Documents', 'Prescriptions', 'Staff Management', 'Reports',
      'Everything in BASIC', 'Advanced Clinic Tools', 'Advanced Reports', 'More features coming soon',
      'Everything in PRO', 'Medical Imaging / DICOM', 'Dental Module', 'Advanced Clinic Capabilities', 'Priority Support',
      'Complete interpretation workflow',
      'Ultrasound device integration installed by the CLIENTA team',
      'Ultrasound and X-ray device integration installed by the CLIENTA team',
    ]) {
      expect(screen.getAllByText(feature).length).toBeGreaterThan(0)
    }
    expect(screen.getByText('€86')).toBeInTheDocument()
    expect(screen.getByText('€262')).toBeInTheDocument()
    expect(screen.getByText('€330')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Coming Soon' })).toBeDisabled()
    expect(screen.getAllByText('Coming Soon').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Switch to Basic' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Change to US Imaging' })).toBeEnabled()
    expect(screen.queryByText('Stripe may charge a prorated amount.')).not.toBeInTheDocument()
  })

  it('shows Manage billing only when the active tenant has a Stripe customer', async () => {
    mocks.useTenant.mockReturnValue({
      tenant: {
        id: 'tenant-clinic',
        productType: 'clinic',
        plan: 'Basic',
        subscriptionStatus: 'Active',
        hasStripeCustomer: true,
        scheduledPlan: null,
        scheduledPlanChangeAt: null,
        isSuspended: false,
      },
      daysLeft: 0,
      loading: false,
      error: null,
    })
    mocks.createBillingPortal.mockResolvedValue({ url: 'https://billing.stripe.test/session' })
    render(<BillingPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Manage billing' }))

    await waitFor(() => {
      expect(mocks.createBillingPortal).toHaveBeenCalledOnce()
      expect(mocks.redirectToBillingPortal).toHaveBeenCalledWith(
        'https://billing.stripe.test/session',
      )
    })
  })

  it('shows a safe unavailable state without a Stripe customer', () => {
    mocks.useTenant.mockReturnValue({
      tenant: {
        id: 'tenant-clinic',
        productType: 'clinic',
        plan: 'Basic',
        subscriptionStatus: 'Active',
        hasStripeCustomer: false,
        scheduledPlan: null,
        scheduledPlanChangeAt: null,
        isSuspended: false,
      },
      daysLeft: 0,
      loading: false,
      error: null,
    })
    render(<BillingPage />)

    expect(screen.queryByRole('button', { name: 'Manage billing' })).not.toBeInTheDocument()
    expect(screen.getByText('Billing management is unavailable.')).toBeInTheDocument()
  })

  it('localizes US Imaging while preserving existing plan headings in Hebrew', () => {
    mocks.language = 'he'
    render(<BillingPage />)

    expect(screen.getByText('PRO המנוי פעיל')).toBeInTheDocument()
    expect(screen.getByText('המסלול הנוכחי')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'BASIC' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'PRO' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'דימות אולטרסאונד' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'ENTERPRISE' })).toBeInTheDocument()
    expect(screen.getByText('ניהול לקוחות ותורים')).toBeInTheDocument()
    expect(screen.getByText('כל מה שכלול ב-BASIC')).toBeInTheDocument()
  })

  it('localizes Arabic Clinic features and uses RTL direction while keeping plan names uppercase', () => {
    mocks.language = 'ar'
    render(<BillingPage />)

    expect(screen.getByRole('region', { name: 'Clinic subscription plans' })).toHaveAttribute('dir', 'rtl')
    expect(screen.getByText('PRO الخطة نشطة')).toBeInTheDocument()
    expect(screen.getByText('الخطة الحالية')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'BASIC' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'PRO' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'تصوير بالموجات فوق الصوتية' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'ENTERPRISE' })).toBeInTheDocument()
    for (const feature of [
      'إدارة العملاء والمواعيد', 'الفواتير والمستندات', 'الوصفات الطبية', 'إدارة الطاقم', 'التقارير',
      'كل ما يتضمنه BASIC', 'أدوات متقدمة لإدارة العيادة', 'تقارير متقدمة', 'ميزات إضافية قريبًا',
      'كل ما يتضمنه PRO', 'التصوير الطبي / DICOM', 'وحدة طب الأسنان', 'قدرات متقدمة للعيادة', 'دعم ذو أولوية',
    ]) {
      expect(screen.getAllByText(feature).length).toBeGreaterThan(0)
    }
  })

  it('renders Clinic checkout cards in commercial order and submits US Imaging selection', () => {
    const onChoosePlan = vi.fn()
    render(<ClinicSubscriptionPlans isLoading={false} onChoosePlan={onChoosePlan} />)

    expect(screen.getByRole('heading', { name: 'BASIC' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'PRO' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'US Imaging' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'ENTERPRISE' })).toBeInTheDocument()
    expect(screen.getAllByText('Ready to purchase').length).toBe(3)
    expect(screen.getByText('Client & Appointment Management')).toBeInTheDocument()
    expect(screen.getByText('Everything in BASIC')).toBeInTheDocument()
    expect(screen.getAllByText('Everything in PRO').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Coming Soon' })).toBeDisabled()
    expect(screen.getByRole('region', { name: 'Clinic subscription plans' })).toHaveAttribute('dir', 'ltr')
    fireEvent.click(screen.getAllByRole('button', { name: 'Choose plan' })[1])
    expect(onChoosePlan).toHaveBeenCalledWith(4)
    expect(onChoosePlan).toHaveBeenCalledTimes(1)
  })

  it('warns Basic tenants about proration before an immediate Enterprise upgrade', async () => {
    mocks.useTenant.mockReturnValue({
      tenant: {
        id: 'tenant-clinic',
        productType: 'clinic',
        plan: 'Basic',
        subscriptionStatus: 'Active',
        scheduledPlan: null,
        scheduledPlanChangeAt: null,
        isSuspended: false,
      },
      daysLeft: 0,
      loading: false,
      error: null,
    })
    mocks.changePlan.mockResolvedValue({ type: 'upgrade', newPlan: 'Enterprise', effectiveImmediately: true })
    render(<BillingPage />)

    expect(screen.getAllByText('Stripe may charge a prorated amount.').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Change to Enterprise' }))

    await waitFor(() => expect(mocks.changePlan).toHaveBeenCalledWith(3, 'Monthly'))
    expect(await screen.findByText('Plan updated.')).toBeInTheDocument()
    expect(screen.getByText('Current Plan', { selector: 'p' }).parentElement?.textContent).toContain('ENTERPRISE')
  })

  it('supports an immediate US Imaging to Enterprise upgrade', async () => {
    mocks.useTenant.mockReturnValue({
      tenant: {
        id: 'tenant-clinic',
        productType: 'clinic',
        plan: 'USImaging',
        subscriptionStatus: 'Active',
        scheduledPlan: null,
        scheduledPlanChangeAt: null,
        isSuspended: false,
      },
      daysLeft: 0,
      loading: false,
      error: null,
    })
    mocks.changePlan.mockResolvedValue({ type: 'upgrade', newPlan: 'Enterprise', effectiveImmediately: true })
    render(<BillingPage />)

    expect(screen.getByText('Stripe may charge a prorated amount.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Change to Enterprise' }))

    await waitFor(() => expect(mocks.changePlan).toHaveBeenCalledWith(3, 'Monthly'))
    expect(await screen.findByText('Plan updated.')).toBeInTheDocument()
    expect(screen.getByText('Current Plan', { selector: 'p' }).parentElement?.textContent).toContain('ENTERPRISE')
  })

  it('keeps Enterprise active while an Enterprise to US Imaging downgrade is scheduled', async () => {
    mocks.useTenant.mockReturnValue({
      tenant: {
        id: 'tenant-clinic',
        productType: 'clinic',
        plan: 'Enterprise',
        subscriptionStatus: 'Active',
        scheduledPlan: null,
        scheduledPlanChangeAt: null,
        isSuspended: false,
      },
      daysLeft: 0,
      loading: false,
      error: null,
    })
    mocks.changePlan.mockResolvedValue({
      type: 'downgrade',
      scheduledPlan: 'USImaging',
      scheduledDate: '2026-12-17T08:30:00Z',
      effectiveImmediately: false,
    })
    render(<BillingPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Change to US Imaging' }))

    await waitFor(() => expect(mocks.changePlan).toHaveBeenCalledWith(4, 'Monthly'))
    expect(await screen.findByText('Plan change scheduled.')).toBeInTheDocument()
    const scheduledStatus = screen.getAllByRole('status').find((element) =>
      element.textContent?.includes('Effective:'),
    )
    expect(scheduledStatus?.textContent).toContain('Scheduled: US Imaging')
    expect(screen.getByText('Current Plan', { selector: 'p' }).parentElement?.textContent).toContain('ENTERPRISE')
  })

  it('shows the API-scheduled Basic change date and keeps legacy Pro as the active plan', async () => {
    const scheduledDate = '2026-12-17T08:30:00Z'
    mocks.changePlan.mockResolvedValue({
      type: 'downgrade',
      currentPlan: 'Pro',
      scheduledPlan: 'Basic',
      scheduledDate,
      effectiveImmediately: false,
      message: 'Downgrade scheduled by API.',
    })
    render(<BillingPage />)

    fireEvent.click(screen.getByRole('button', { name: 'Switch to Basic' }))

    await waitFor(() => expect(mocks.changePlan).toHaveBeenCalledWith(1, 'Monthly'))
    expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
    expect(mocks.createBillingPortal).not.toHaveBeenCalled()
    expect(await screen.findByText('Plan change scheduled.')).toBeInTheDocument()

    const effectiveDateText = new Date(scheduledDate).toLocaleDateString('en')
    const scheduledStatus = screen.getAllByRole('status').find((element) =>
      element.textContent?.includes(`Effective: ${effectiveDateText}`),
    )
    expect(scheduledStatus).toBeDefined()
    expect(scheduledStatus?.textContent).toContain('Scheduled: BASIC')

    const currentPlanLabel = screen.getByText('Current Plan', { selector: 'p' })
    expect(currentPlanLabel.parentElement?.textContent).toContain('PRO')
  })
})
