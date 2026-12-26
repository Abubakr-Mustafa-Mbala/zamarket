import { lazy, Suspense, useEffect, useState } from 'react'
import { ThemeSync } from './lib/theme'
import { Routes, Route, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { trackVisit } from './lib/traffic'
import { PENDING, resumeTarget } from './lib/pendingApplication'
import { useAuth } from './lib/auth'
import { configured, supabase } from './lib/supabase'
import ErrorBoundary from './components/ErrorBoundary'
import { Loading } from './components/ui'
import { PublicShell, Storefront, ProductPage, ReferralCapture, StorePage, SearchPage, SellersPage, GoLink } from './pages/public/Marketplace'
import { homeFor } from './lib/homeFor'
const named = (loader, name) => lazy(() => loader().then((m) => ({ default: m[name] })))
// Checkout, sign-in and the work areas load when they are opened, so the
// shop itself starts faster.
const checkoutPages = () => import('./pages/public/Checkout')
const authPages = () => import('./pages/public/Auth')
const Cart = named(checkoutPages, 'Cart')
const Checkout = named(checkoutPages, 'Checkout')
const OrderConfirmed = named(checkoutPages, 'OrderConfirmed')
const ReviewPage = named(checkoutPages, 'ReviewPage')
const Login = named(authPages, 'Login')
const Account = named(authPages, 'Account')
const ResetPassword = named(authPages, 'ResetPassword')
const Apply = named(authPages, 'Apply')
const Shell = lazy(() => import('./components/Shell'))
const adminOrders = () => import('./pages/admin/Orders')
const adminStock = () => import('./pages/admin/Stock')
const adminPeople = () => import('./pages/admin/Customers')
const adminPartners = () => import('./pages/admin/Partners')
const adminGrowth = () => import('./pages/admin/Growth')
const adminSetup = () => import('./pages/admin/Setup')
const resellerPages = () => import('./pages/reseller/Reseller')
const vendorPages = () => import('./pages/vendor/Vendor')

const Dashboard = lazy(() => import('./pages/admin/Dashboard'))
const OfficeToday = lazy(() => import('./pages/admin/OfficeToday'))
const ManagerToday = lazy(() => import('./pages/admin/ManagerToday'))
const Traffic = lazy(() => import('./pages/admin/Traffic'))
const VideoMaker = lazy(() => import('./pages/admin/VideoMaker'))
const PosterMaker = lazy(() => import('./pages/admin/PosterMaker'))
const CarPhotos = lazy(() => import('./pages/admin/CarPhotos'))
const OrdersList = named(adminOrders, 'OrdersList')
const OrderDetail = named(adminOrders, 'OrderDetail')
const Products = lazy(() => import('./pages/admin/Products'))
const StudioPage = lazy(() => import('./pages/admin/Products').then((m) => ({ default: m.StudioPage })))
const Inventory = named(adminStock, 'Inventory')
const Purchases = named(adminStock, 'Purchases')
const Suppliers = named(adminStock, 'Suppliers')
const Simulator = lazy(() => import('./pages/admin/Simulator'))
const Offers = lazy(() => import('./pages/admin/Offers'))
const Customers = named(adminPeople, 'Customers')
const Deliveries = named(adminPeople, 'Deliveries')
const Vendors = named(adminPartners, 'Vendors')
const SellerSetup = lazy(() => import('./pages/admin/SellerSetup'))
const Affiliates = named(adminPartners, 'Resellers')
const MarketingHub = lazy(() => import('./pages/marketing/MarketingHub'))
const FindPage = lazy(() => import('./pages/public/Find'))
const Landing = lazy(() => import('./pages/public/Landing'))
const FindStop = lazy(() => import('./pages/public/Find').then((m) => ({ default: m.FindStop })))
const CustomerFinder = lazy(() => import('./pages/marketing/CustomerFinder'))
const growthPages = () => import('./pages/public/GrowthPages')
const MagnetPage = named(growthPages, 'MagnetPage')
const InvitePage = named(growthPages, 'InvitePage')
const RatePage = named(growthPages, 'RatePage')
const About = lazy(() => import('./pages/public/About'))
const Motors = lazy(() => import('./pages/public/Motors'))
const LunchPage = lazy(() => import('./pages/public/Lunch'))
const LunchIndex = named(() => import('./pages/public/Lunch'), 'LunchIndex')
const LunchDeals = lazy(() => import('./pages/shared/LunchDeals'))
const ItemRequests = lazy(() => import('./pages/shared/ItemRequests'))
const HowItWorks = lazy(() => import('./pages/public/HowItWorks'))
const Protection = lazy(() => import('./pages/public/Protection'))
const AffiliateRecruitment = lazy(() => import('./pages/public/AffiliateRecruitment'))
const Join = lazy(() => import('./pages/public/Join'))
const GrowWithUs = lazy(() => import('./pages/public/GrowWithUs'))
const AffiliateRecruiting = lazy(() => import('./pages/admin/AffiliateRecruiting'))
const GiveawayList = named(() => import('./pages/public/Giveaway'), 'GiveawayList')
const GiveawayPage = lazy(() => import('./pages/public/Giveaway'))
const BlogIndex = named(() => import('./pages/public/Blog'), 'BlogIndex')
const QuestionsIndex = named(() => import('./pages/public/Questions'), 'QuestionsIndex')
const QuestionPage = named(() => import('./pages/public/Questions'), 'QuestionPage')
const AgreementPage = lazy(() => import('./pages/public/Agreement'))
const BlogPost = named(() => import('./pages/public/Blog'), 'BlogPost')
const VendorRefCapture = named(growthPages, 'VendorRefCapture')
const SavedPage = named(growthPages, 'SavedPage')
const CategoriesPage = named(growthPages, 'CategoriesPage')
const Reviews = named(adminGrowth, 'Reviews')
const Finance = lazy(() => import('./pages/admin/Finance'))
const Receipt = lazy(() => import('./pages/admin/Receipt'))
const OfferingBuilder = lazy(() => import('./pages/admin/OfferingBuilder'))
const VehicleEditor = lazy(() => import('./pages/shared/VehicleEditor'))
const VehicleList = named(() => import('./pages/shared/VehicleEditor'), 'VehicleList')
const ResellerVehicles = lazy(() => import('./pages/reseller/Vehicles'))
const Deals = lazy(() => import('./pages/admin/Deals'))
const earningsPages = () => import('./pages/shared/EarningsPages')
const AdminEarnings = named(earningsPages, 'AdminEarnings')
const PartnerEarnings = named(earningsPages, 'PartnerEarnings')
const ResellerEarnings = named(earningsPages, 'ResellerEarnings')
const VendorEarnings = named(earningsPages, 'VendorEarnings')
const AddStock = lazy(() => import('./pages/admin/AddStock'))
const StockCount = lazy(() => import('./pages/admin/StockCount'))
const MoneyCheck = lazy(() => import('./pages/admin/MoneyCheck'))
const Reports = named(adminSetup, 'Reports')
const Team = named(adminSetup, 'Team')
const Settings = named(adminSetup, 'Settings')
const Audit = named(adminSetup, 'Audit')
const Recover = lazy(() => import('./pages/public/Recover'))
const Recovery = lazy(() => import('./pages/admin/Recovery'))
const DeliveryFund = lazy(() => import('./pages/admin/DeliveryFund'))
const FindCustomers = lazy(() => import('./pages/reseller/FindCustomers'))
const Training = lazy(() => import('./pages/reseller/Training'))
const ResellerHome = named(resellerPages, 'ResellerHome')
const ResellerProducts = named(resellerPages, 'ResellerProducts')
const ResellerNewSale = named(resellerPages, 'ResellerNewSale')
const ResellerCommissions = named(resellerPages, 'ResellerCommissions')
const VendorHome = named(vendorPages, 'VendorHome')
const VendorProducts = named(vendorPages, 'VendorProducts')
const VendorOrders = named(vendorPages, 'VendorOrders')
const VendorPayouts = named(vendorPages, 'VendorPayouts')
const VendorStore = named(vendorPages, 'VendorStore')
const VendorStudio = named(vendorPages, 'VendorStudio')
const VendorMarketing = named(vendorPages, 'VendorMarketing')
const VendorCoupons = named(() => import('./pages/vendor/VendorCoupons'), 'VendorCoupons')

const STAFF = ['founder', 'ops', 'finance', 'delivery', 'marketing']

// If signing in takes more than 10 seconds (a weak connection, or the app was
// left open for hours), offer a reload instead of an endless loading screen.
function SlowLoad() {
  const [slow, setSlow] = useState(false)
  useEffect(() => { const t = setTimeout(() => setSlow(true), 10000); return () => clearTimeout(t) }, [])
  if (!slow) return null
  return (
    <div className="card stack-sm" style={{ maxWidth: 360, margin: '18px auto 0', textAlign: 'center' }}>
      <p className="small">This is taking longer than usual. Check your internet, then reload.</p>
      <button type="button" className="btn primary" onClick={() => window.location.reload()}>Reload</button>
    </div>
  )
}

// Waits for the session AND profile before deciding. Redirecting while either is still
// loading is what causes "signed in, then thrown back to the login page".
function Guard({ roles, children }) {
  const { user, role, loading, signOut, expired, hasStore, asStore, setAsStore } = useAuth()
  const loc = useLocation()
  // A Marketing Manager who also owns a shop has two views on one account.
  // A link into the other view (a notification, a phone alert, a pasted
  // link) switches to that view instead of bouncing to the shop's home.
  const toManager = !!hasStore && !!asStore && roles.includes('marketing') && !roles.includes('vendor')
  const toShop = !!hasStore && !asStore && roles.includes('vendor') && !roles.includes('marketing')
  useEffect(() => {
    if (toManager) setAsStore(false)
    else if (toShop) setAsStore(true)
  }, [toManager, toShop]) // eslint-disable-line react-hooks/exhaustive-deps
  if (loading || toManager || toShop) return <div className="auth-wrap"><Loading /><SlowLoad /></div>
  if (user && !role) return (
    <div className="auth-wrap"><div className="card auth-card stack">
      <h2>{expired ? 'Please sign in again' : 'Account not set up'}</h2>
      <p className="small">{expired
        ? 'Your sign-in expired while this tab was left open. Signing in again takes a second and nothing is lost.'
        : "You're signed in, but there's no profile for this account. Ask a founder to invite your email address, then sign up again."}</p>
      <button className="btn primary" onClick={signOut}>{expired ? 'Sign in again' : 'Sign out'}</button>
    </div></div>
  )
  if (!roles.includes(role)) return <Navigate to={homeFor(role)} replace />
  return children
}

function StaffHome() {
  const { role } = useAuth()
  return role === 'marketing' ? <ManagerToday /> : <OfficeToday />
}

function Founder({ children }) {
  const { isFounder } = useAuth()
  return isFounder ? children : <Navigate to="/admin" replace />
}

// Somebody who filled in an application and then chose a Google account may
// be handed back to the front page instead of the form. Take them to the
// form, which sends what they wrote.
function useResumeApplication() {
  const { user, loading } = useAuth()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    if (loading || !user) return
    let raw = null
    try { raw = localStorage.getItem(PENDING) } catch { return }
    const target = resumeTarget(pathname, raw)
    if (target) navigate(target, { replace: true })
  }, [user, loading, pathname])
}

// Count public page visits (anonymous; see lib/traffic.js).
function useCountVisits() {
  const { pathname } = useLocation()
  useEffect(() => { trackVisit(pathname) }, [pathname])
}

// /admin/products/:id (used by "Open" buttons on the growth and price screens):
// opens a car in the car editor and anything else in its page editor.
function AdminProductOpen() {
  const { id } = useParams()
  const nav = useNavigate()
  useEffect(() => {
    let alive = true
    supabase.from('products').select('offering_type').eq('id', id).maybeSingle().then(({ data }) => {
      if (alive) nav(data?.offering_type === 'vehicle' ? `/admin/vehicles/${id}` : `/admin/products/${id}/page`, { replace: true })
    }, () => { if (alive) nav(`/admin/products/${id}/page`, { replace: true }) })
    return () => { alive = false }
  }, [id])
  return null
}

export default function App() {
  useResumeApplication()
  useCountVisits()
  if (!configured) {
    return (
      <div className="auth-wrap">
        <div className="card auth-card stack">
          <h2>Almost there</h2>
          <p>Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> in Netlify → Site configuration → Environment variables, then redeploy.</p>
        </div>
      </div>
    )
  }
  return (
    <>
    <ThemeSync />
    <Suspense fallback={<Loading />}>
    <Routes>
      <Route element={<PublicShell />}>
        <Route path="/" element={<Storefront />} />
        <Route path="/p/:id" element={<ProductPage />} />
        <Route path="/giveaways" element={<GiveawayList />} />
        <Route path="/giveaways/:slug" element={<GiveawayPage />} />
        <Route path="/store/:id" element={<StorePage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/motors" element={<Motors />} />
        <Route path="/cars/:slug" element={<Landing />} />
        <Route path="/buy/:slug" element={<Landing />} />
        <Route path="/find" element={<FindPage />} />
        <Route path="/find/stop/:code" element={<FindStop />} />
        <Route path="/find/:kind" element={<FindPage />} />
        <Route path="/lunch" element={<LunchIndex />} />
        <Route path="/lunch/:slug" element={<LunchPage />} />
        <Route path="/sellers" element={<SellersPage />} />
        <Route path="/cart" element={<Cart />} />
        <Route path="/checkout" element={<Checkout />} />
        <Route path="/order/:number" element={<OrderConfirmed />} />
        <Route path="/review" element={<ReviewPage />} />
        <Route path="/account" element={<Account />} />
        <Route path="/apply/:kind" element={<Apply />} />
        <Route path="/affiliates" element={<AffiliateRecruitment />} />
        <Route path="/join/:code" element={<Join />} />
        <Route path="/grow" element={<GrowWithUs />} />
        <Route path="/free/:slug" element={<MagnetPage />} />
        <Route path="/invite/:code" element={<InvitePage />} />
        <Route path="/rate/:link" element={<RatePage />} />
        <Route path="/about" element={<About />} />
        <Route path="/how-it-works" element={<HowItWorks />} />
        <Route path="/protection" element={<Protection />} />
        <Route path="/questions" element={<QuestionsIndex />} />
        <Route path="/questions/:slug" element={<QuestionPage />} />
        <Route path="/agreement/:ref" element={<AgreementPage />} />
        <Route path="/blog" element={<BlogIndex />} />
        <Route path="/blog/:slug" element={<BlogPost />} />
        <Route path="/saved" element={<SavedPage />} />
        <Route path="/categories" element={<CategoriesPage />} />
      </Route>
      <Route path="/v/:code" element={<VendorRefCapture />} />
      <Route element={<PublicShell />}>
      </Route>
      <Route path="/r/:code" element={<ReferralCapture />} />
      <Route path="/r/:code/:product" element={<ReferralCapture />} />
      <Route path="/r/:code/lunch/:lunch" element={<ReferralCapture />} />
      <Route path="/r/:code/shop/:store" element={<ReferralCapture />} />
      <Route path="/go/:code" element={<GoLink />} />
      <Route path="/login" element={<Login />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/recover" element={<Recover />} />

      <Route path="/admin/orders/:id/receipt" element={<Guard roles={STAFF}><ErrorBoundary home="/admin/orders"><Receipt /></ErrorBoundary></Guard>} />
      <Route path="/admin" element={<Guard roles={STAFF}><Shell kind="staff" /></Guard>}>
        <Route index element={<StaffHome />} />
        <Route path="money" element={<Dashboard />} />
        <Route path="add-stock" element={<AddStock />} />
        <Route path="stock-count" element={<StockCount />} />
        <Route path="money-check" element={<MoneyCheck />} />
        <Route path="orders" element={<OrdersList />} />
        <Route path="deals" element={<Deals />} />
        <Route path="orders/:id" element={<OrderDetail />} />
        <Route path="products" element={<Products />} />
        <Route path="studio" element={<StudioPage />} />
        <Route path="products/:id" element={<AdminProductOpen />} />
        <Route path="products/:id/page" element={<OfferingBuilder />} />
        <Route path="vehicles" element={<VehicleList />} />
        <Route path="vehicles/:id" element={<VehicleEditor />} />
        <Route path="traffic" element={<Traffic />} />
        <Route path="videos" element={<VideoMaker />} />
        <Route path="posters" element={<PosterMaker />} />
        <Route path="car-photos" element={<CarPhotos />} />
        <Route path="lunch" element={<LunchDeals />} />
        <Route path="customers" element={<Customers />} />
        <Route path="deliveries" element={<Deliveries />} />
        <Route path="item-requests" element={<ItemRequests />} />
        <Route path="inventory" element={<Inventory />} />
        <Route path="purchases" element={<Purchases />} />
        <Route path="suppliers" element={<Suppliers />} />
        <Route path="simulator" element={<Simulator />} />
        <Route path="offers" element={<Offers />} />
        <Route path="resellers" element={<Affiliates />} />
        <Route path="affiliate-recruiting" element={<Guard roles={['founder','ops','marketing']}><AffiliateRecruiting /></Guard>} />
        <Route path="vendors" element={<Vendors />} />
        <Route path="vendors/:id/shop" element={<SellerSetup />} />
        <Route path="find-customers" element={<Guard roles={['founder','ops','marketing']}><CustomerFinder /></Guard>} />
        <Route path="marketing" element={<MarketingHub />} />
        <Route path="marketing/:section" element={<MarketingHub />} />
        <Route path="reviews" element={<Reviews />} />
        <Route path="finance" element={<Finance />} />
        <Route path="delivery-fund" element={<DeliveryFund />} />
        <Route path="earnings" element={<AdminEarnings />} />
        <Route path="earnings/:scope/:id" element={<PartnerEarnings />} />
        <Route path="reports" element={<Reports />} />
        <Route path="team" element={<Founder><Team /></Founder>} />
        <Route path="settings" element={<Founder><Settings /></Founder>} />
        <Route path="audit" element={<Founder><Audit /></Founder>} />
        <Route path="recovery" element={<Founder><Recovery /></Founder>} />
      </Route>

      <Route path="/sell" element={<Guard roles={['reseller']}><Shell kind="reseller" /></Guard>}>
        <Route index element={<ResellerHome />} />
        <Route path="products" element={<ResellerProducts />} />
        <Route path="vehicles" element={<ResellerVehicles />} />
        <Route path="find-customers" element={<FindCustomers />} />
        <Route path="training" element={<Training />} />
        <Route path="videos" element={<VideoMaker affiliate />} />
        <Route path="new-sale" element={<ResellerNewSale />} />
        <Route path="commissions" element={<ResellerCommissions />} />
        <Route path="earnings" element={<ResellerEarnings />} />
      </Route>

      <Route path="/vendor" element={<Guard roles={['vendor']}><Shell kind="vendor" /></Guard>}>
        <Route index element={<VendorHome />} />
        <Route path="products" element={<VendorProducts />} />
        <Route path="shopfront" element={<VendorStore />} />
        <Route path="studio" element={<VendorStudio />} />
        <Route path="orders" element={<VendorOrders />} />
        <Route path="payouts" element={<VendorPayouts />} />
        <Route path="products/:id/page" element={<OfferingBuilder />} />
        <Route path="vehicles" element={<VehicleList />} />
        <Route path="vehicles/:id" element={<VehicleEditor />} />
        <Route path="lunch" element={<LunchDeals />} />
        <Route path="earnings" element={<VendorEarnings />} />
        <Route path="item-requests" element={<ItemRequests vendor />} />
        <Route path="marketing" element={<VendorMarketing />} />
        <Route path="coupons" element={<VendorCoupons />} />
      </Route>

      <Route element={<PublicShell />}>
        <Route path="/:store" element={<StorePage />} />
        <Route path="/:store/:product" element={<ProductPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
    </>
  )
}
