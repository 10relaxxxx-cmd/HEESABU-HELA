import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AppLayout } from '@/components/Layout'
import { ToastProvider } from '@/components/Toast'
import { LandingPage } from '@/pages/LandingPage'
import { SignupPage, SigninPage, BusinessOnboardingPage, GoogleEmailVerificationPage } from '@/pages/AuthPages'
import { DashboardPage } from '@/pages/DashboardPage'
import { POSPage } from '@/pages/POSPage'
import { ProductsPage } from '@/pages/ProductsPage'
import { CategoriesPage } from '@/pages/CategoriesPage'
import { InventoryPage } from '@/pages/InventoryPage'
import { AdjustmentsPage } from '@/pages/AdjustmentsPage'
import { TransfersPage } from '@/pages/TransfersPage'
import { SalesPage } from '@/pages/SalesPage'
import { CustomersPage } from '@/pages/CustomersPage'
import { CreditPage } from '@/pages/CreditPage'
import { SuppliersPage } from '@/pages/SuppliersPage'
import { PurchasesPage } from '@/pages/PurchasesPage'
import { ExpensesPage } from '@/pages/ExpensesPage'
import { ReportsPage } from '@/pages/ReportsPage'
import { EmployeesPage } from '@/pages/EmployeesPage'
import { BranchesPage } from '@/pages/BranchesPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { SubscriptionPage } from '@/pages/SubscriptionPage'
import { SupportPage } from '@/pages/SupportPage'

export function App() {
  return (
    <ToastProvider>
      <BrowserRouter>
        <Routes>
          {/* SaaS landing page (marketing site) */}
          <Route path="/" element={<LandingPage />} />

          {/* Business registration & sign in */}
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/signin" element={<SigninPage />} />
          <Route path="/business-onboarding" element={<BusinessOnboardingPage />} />
          <Route path="/google-email-verification" element={<GoogleEmailVerificationPage />} />
          {/* Application */}
          <Route path="/app" element={<AppLayout />}>
            <Route index element={<DashboardPage />} />
            <Route path="pos" element={<POSPage />} />
            <Route path="products" element={<ProductsPage />} />
            <Route path="categories" element={<CategoriesPage />} />
            <Route path="inventory" element={<InventoryPage />} />
            <Route path="adjustments" element={<AdjustmentsPage />} />
            <Route path="transfers" element={<TransfersPage />} />
            <Route path="sales" element={<SalesPage />} />
            <Route path="customers" element={<CustomersPage />} />
            <Route path="credit" element={<CreditPage />} />
            <Route path="suppliers" element={<SuppliersPage />} />
            <Route path="purchases" element={<PurchasesPage />} />
            <Route path="expenses" element={<ExpensesPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route path="employees" element={<EmployeesPage />} />
            <Route path="branches" element={<BranchesPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="subscription" element={<SubscriptionPage />} />
            <Route path="support" element={<SupportPage />} />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ToastProvider>
  )
}
