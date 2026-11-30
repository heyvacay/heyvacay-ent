import type {
  AppState,
  Booking,
  Expense,
  Integration,
  InventoryOption,
  PointsEntry,
} from './types';
import { addDays, todayISO } from './format';
import { DEMO_AUTO_POLICY } from './autoPolicyDemo';

const T = todayISO();

const company = {
  id: 'co_northwind',
  name: 'Northwind Robotics',
  currency: 'USD',
  domain: 'northwind.co',
  // The owner always sees everything; Finance does too by default. Companies
  // can add more roles/departments on the Access & visibility settings.
  accessControl: {
    fullAccessRoles: [] as ('admin' | 'booker' | 'employee')[],
    fullAccessDepartments: ['Finance'],
  },
};

const users = [
  {
    id: 'u_admin',
    name: 'Danil Admin',
    email: 'admin@northwind.co',
    role: 'admin' as const,
    superAdmin: true,
    department: 'Operations',
    title: 'Travel Program Owner',
    homeCity: 'Austin, TX',
    status: 'active' as const,
    loyalty: [],
    personalLinked: true,
    personalCard: { brand: 'VISA', last4: '4242' },
  },
  {
    id: 'u_dana',
    name: 'Dana Ruiz',
    email: 'dana@northwind.co',
    role: 'admin' as const,
    department: 'Sales',
    title: 'Sales Team Manager',
    homeCity: 'San Francisco, CA',
    status: 'active' as const,
    loyalty: [{ program: 'United MileagePlus', number: 'UA38104922' }],
    personalLinked: true,
  },
  {
    id: 'u_marcus',
    name: 'Marcus Bell',
    email: 'marcus@northwind.co',
    role: 'employee' as const,
    department: 'Sales',
    title: 'Account Executive',
    homeCity: 'New York, NY',
    managerId: 'u_dana',
    status: 'active' as const,
    loyalty: [{ program: 'Marriott Bonvoy', number: 'MB-882190' }],
    personalLinked: true,
  },
  {
    id: 'u_priya',
    name: 'Priya Shah',
    email: 'priya@northwind.co',
    role: 'employee' as const,
    department: 'Engineering',
    title: 'Staff Engineer',
    homeCity: 'Austin, TX',
    status: 'active' as const,
    loyalty: [],
    personalLinked: false,
  },
  {
    id: 'u_leo',
    name: 'Leo Fontaine',
    email: 'leo@northwind.co',
    role: 'employee' as const,
    department: 'Engineering',
    title: 'Product Designer',
    homeCity: 'Seattle, WA',
    managerId: 'u_priya',
    status: 'active' as const,
    loyalty: [],
    personalLinked: true,
  },
  {
    id: 'u_nadia',
    name: 'Nadia Khan',
    email: 'nadia@northwind.co',
    role: 'admin' as const,
    department: 'Finance',
    title: 'VP Finance',
    homeCity: 'Chicago, IL',
    status: 'active' as const,
    loyalty: [],
    personalLinked: true,
  },
  {
    id: 'u_sam',
    name: 'Sam Carter',
    email: 'sam@northwind.co',
    role: 'employee' as const,
    department: 'Marketing',
    title: 'Events Lead',
    homeCity: 'Austin, TX',
    status: 'invited' as const,
    loyalty: [],
    personalLinked: false,
  },
];

const budgets = [
  { id: 'b_co', scope: 'company' as const, refId: null, label: 'Company — annual T&E', limit: 400000, period: 'year' as const },
  { id: 'b_sales', scope: 'department' as const, refId: 'Sales', label: 'Sales', limit: 160000, period: 'year' as const },
  { id: 'b_eng', scope: 'department' as const, refId: 'Engineering', label: 'Engineering', limit: 90000, period: 'year' as const },
  { id: 'b_mkt', scope: 'department' as const, refId: 'Marketing', label: 'Marketing', limit: 60000, period: 'year' as const },
  { id: 'b_marcus', scope: 'employee' as const, refId: 'u_marcus', label: 'Marcus Bell', limit: 24000, period: 'year' as const },
  { id: 'b_priya', scope: 'employee' as const, refId: 'u_priya', label: 'Priya Shah', limit: 12000, period: 'year' as const },
  { id: 'b_leo', scope: 'employee' as const, refId: 'u_leo', label: 'Leo Fontaine', limit: 12000, period: 'year' as const },
];

const policies = [
  { id: 'p_star', name: 'Hotels up to 4 stars', type: 'max_hotel_star' as const, value: 4, action: 'warn' as const, enabled: true },
  { id: 'p_nightly', name: 'Nightly rate cap $350', type: 'max_nightly' as const, value: 350, action: 'approve' as const, enabled: true },
  {
    id: 'p_cabin',
    name: 'Cabin by flight length',
    type: 'flight_cabin_by_duration' as const,
    value: '',
    action: 'approve' as const,
    enabled: true,
    tiers: [
      { upToHours: 6, cabin: 'Economy' },
      { upToHours: null, cabin: 'Premium economy' },
    ],
  },
  { id: 'p_advance', name: 'Book 7+ days ahead', type: 'advance_days' as const, value: 7, action: 'warn' as const, enabled: true },
  { id: 'p_meal', name: 'Meals cap', type: 'max_meal_daily' as const, value: 100, action: 'warn' as const, enabled: true },
  { id: 'p_receipt', name: 'Receipt required', type: 'receipt_required_over' as const, value: 25, action: 'warn' as const, enabled: true },
];

const bookings: Booking[] = [
  {
    id: 'bk_1', type: 'flight', title: 'SFO → JFK', detail: 'United · Economy · round trip',
    travelerId: 'u_marcus', bookedById: 'u_dana', department: 'Sales',
    startDate: addDays(T, -18), endDate: addDays(T, -15),
    marketPrice: 842, price: 716, savings: 126, pointsEarned: 179,
    status: 'confirmed', createdAt: addDays(T, -26),
  },
  {
    id: 'bk_2', type: 'hotel', title: 'The Standard, New York', detail: '3 nights · King · refundable',
    travelerId: 'u_marcus', bookedById: 'u_dana', department: 'Sales',
    startDate: addDays(T, -18), endDate: addDays(T, -15),
    marketPrice: 1290, price: 1096, savings: 194, pointsEarned: 274,
    status: 'confirmed', createdAt: addDays(T, -26),
  },
  {
    id: 'bk_3', type: 'flight', title: 'SEA → AUS', detail: 'Alaska · Economy · round trip',
    travelerId: 'u_priya', bookedById: 'u_priya', department: 'Engineering',
    startDate: addDays(T, 9), endDate: addDays(T, 12),
    marketPrice: 498, price: 423, savings: 75, pointsEarned: 106,
    status: 'confirmed', createdAt: addDays(T, -4),
  },
  {
    id: 'bk_4', type: 'hotel', title: 'Hotel Van Zandt, Austin', detail: '3 nights · Queen · breakfast',
    travelerId: 'u_priya', bookedById: 'u_priya', department: 'Engineering',
    startDate: addDays(T, 9), endDate: addDays(T, 12),
    marketPrice: 960, price: 816, savings: 144, pointsEarned: 204,
    status: 'pending_approval', createdAt: addDays(T, -4),
  },
  {
    id: 'bk_5', type: 'flight', title: 'JFK → LHR', detail: 'Delta · Economy · round trip',
    travelerId: 'u_leo', bookedById: 'u_leo', department: 'Engineering',
    startDate: addDays(T, 24), endDate: addDays(T, 30),
    marketPrice: 1180, price: 1003, savings: 177, pointsEarned: 251,
    status: 'confirmed', createdAt: addDays(T, -2),
  },
];

const expenses: Expense[] = [
  { id: 'ex_1', userId: 'u_marcus', merchant: 'Blue Bottle Coffee', category: 'Meals', amount: 34.5, date: addDays(T, -16), status: 'approved', hasReceipt: true, tripId: 'bk_1' },
  { id: 'ex_2', userId: 'u_marcus', merchant: 'Uber', category: 'Ground transport', amount: 52.1, date: addDays(T, -16), status: 'approved', hasReceipt: true, tripId: 'bk_1' },
  { id: 'ex_3', userId: 'u_marcus', merchant: 'Carbone', category: 'Meals', amount: 188.0, date: addDays(T, -15), status: 'submitted', hasReceipt: true, tripId: 'bk_1', note: 'Client dinner — Acme' },
  { id: 'ex_4', userId: 'u_priya', merchant: 'Amazon', category: 'Supplies', amount: 76.2, date: addDays(T, -3), status: 'submitted', hasReceipt: false },
  { id: 'ex_5', userId: 'u_leo', merchant: 'Lyft', category: 'Ground transport', amount: 29.4, date: addDays(T, -1), status: 'submitted', hasReceipt: true },
];

const points: PointsEntry[] = [
  { id: 'pt_1', userId: 'u_marcus', delta: 179, reason: 'Flight · SFO → JFK', bucket: 'self', bookingId: 'bk_1', createdAt: addDays(T, -26) },
  { id: 'pt_2', userId: 'u_marcus', delta: 274, reason: 'Hotel · The Standard, New York', bucket: 'self', bookingId: 'bk_2', createdAt: addDays(T, -26) },
  { id: 'pt_3', userId: 'u_dana', delta: 414, reason: 'Booker reward · Marcus NYC trip', bucket: 'booker', createdAt: addDays(T, -26) },
  { id: 'pt_4', userId: 'u_priya', delta: 106, reason: 'Flight · SEA → AUS', bucket: 'self', bookingId: 'bk_3', createdAt: addDays(T, -4) },
  { id: 'pt_5', userId: 'u_leo', delta: 251, reason: 'Flight · JFK → LHR', bucket: 'self', bookingId: 'bk_5', createdAt: addDays(T, -2) },
];

/** Catalog of integrations shown in onboarding and the Integrations page. */
export const INTEGRATIONS: Integration[] = [
  { id: 'quickbooks', name: 'QuickBooks', category: 'Accounting', blurb: 'Auto-post every expense to the right GL code — reconciled, no receipts chased.', status: 'available' },
  { id: 'netsuite', name: 'NetSuite', category: 'Accounting', blurb: 'Sync trips and expenses straight into NetSuite.', status: 'available' },
  { id: 'xero', name: 'Xero', category: 'Accounting', blurb: 'Reconcile travel spend to Xero automatically.', status: 'available' },
  { id: 'workday', name: 'Workday', category: 'HR / HRIS', blurb: 'Sync workers, cost centers, and org structure from Workday.', status: 'available' },
  { id: 'ukg', name: 'UKG Pro', category: 'HR / HRIS', blurb: 'Import your UKG Pro roster — people, titles and departments stay in sync.', status: 'available' },
  { id: 'bamboohr', name: 'BambooHR', category: 'HR / HRIS', blurb: 'Pull your org chart, departments, and new hires.', status: 'available' },
  { id: 'rippling', name: 'Rippling', category: 'HR / HRIS', blurb: 'Keep people, roles, and departments in sync.', status: 'available' },
  { id: 'gusto', name: 'Gusto', category: 'HR / HRIS', blurb: 'Import your team roster in one click.', status: 'available' },
  { id: 'expensify', name: 'Expensify', category: 'Expense & cards', blurb: 'Bring your existing expense flow — or retire it.', status: 'available' },
  { id: 'ramp', name: 'Ramp', category: 'Expense & cards', blurb: 'Match card swipes to the right trip automatically.', status: 'available' },
  { id: 'brex', name: 'Brex', category: 'Expense & cards', blurb: 'Reconcile card spend against bookings.', status: 'available' },
  { id: 'okta', name: 'Okta', category: 'Identity', blurb: 'SSO and SCIM provisioning for your whole team.', status: 'available' },
  { id: 'google', name: 'Google Workspace', category: 'Identity', blurb: 'One-click SSO with Google.', status: 'available' },
  { id: 'slack', name: 'Slack', category: 'Comms', blurb: 'Approvals and trip alerts right in Slack.', status: 'available' },
  { id: 'teams', name: 'Microsoft Teams', category: 'Comms', blurb: 'Approvals and trip alerts right in Microsoft Teams.', status: 'available' },
  { id: 'uber', name: 'Uber for Business', category: 'Ground transport', blurb: 'Book Uber rides on policy — set which ride types are allowed, flagged, or blocked.', status: 'available' },
  { id: 'lyft', name: 'Lyft Business', category: 'Ground transport', blurb: 'Book Lyft rides on policy — ride-class rules, fare caps, and savings vs. rental.', status: 'available' },
];

/** Integration ids that post expenses to a general ledger. */
export const ACCOUNTING_IDS = ['quickbooks', 'netsuite', 'xero'];

/** Default expense category → GL account mapping (editable per company). */
export const DEFAULT_GL: Record<string, string> = {
  Meals: '6420 · Meals & Entertainment',
  'Ground transport': '6310 · Travel — Ground',
  Lodging: '6320 · Travel — Lodging',
  Airfare: '6300 · Travel — Airfare',
  Supplies: '6500 · Office Supplies',
  Other: '6900 · Other Expenses',
};

/** Trailing 6-month spend & savings (~15% below market), ending this month. */
const HISTORY_SPEND = [410, 560, 520, 720, 910, 672];
const HISTORY_SAVE = [72, 99, 92, 127, 161, 119];
const history = Array.from({ length: 6 }).map((_, i) => {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() - 5 + i, 1);
  return {
    month: d.toLocaleDateString('en-US', { month: 'short' }),
    spend: HISTORY_SPEND[i],
    savings: HISTORY_SAVE[i],
  };
});

export const SEED: AppState = {
  company,
  users,
  budgets,
  policies,
  bookings,
  expenses,
  points,
  integrations: INTEGRATIONS,
  billing: { mode: 'employee' as const },
  accountingMap: DEFAULT_GL,
  history,
  activeUserId: 'u_admin',
  autoPolicy: DEMO_AUTO_POLICY,
};

/** Sample search results for the booking flow (mock inventory). */
const IATA: Record<string, string> = {
  'new york': 'JFK',
  austin: 'AUS',
  london: 'LHR',
  chicago: 'ORD',
  seattle: 'SEA',
  'los angeles': 'LAX',
  boston: 'BOS',
  miami: 'MIA',
  denver: 'DEN',
  'san francisco': 'SFO',
};
function destCode(d: string): string {
  return (
    IATA[d.toLowerCase()] ||
    d.replace(/[^a-z]/gi, '').slice(0, 3).toUpperCase() ||
    'JFK'
  );
}

export function inventoryFor(
  type: 'hotel' | 'flight',
  destination: string
): InventoryOption[] {
  const d = destination.trim() || 'New York';
  if (type === 'flight') {
    const dest = destCode(d);
    const base = {
      type: 'flight' as const,
      cabin: 'Economy',
      originIata: 'SFO',
      destIata: dest,
    };
    return [
      { ...base, id: 'inv_f1', title: `San Francisco → ${d}`, detail: 'Economy · round trip', carrier: 'United', airline: 'United Airlines', airlineIata: 'UA', departAt: '2026-06-02T08:15:00', arriveAt: '2026-06-02T16:40:00', stops: 0, durationMins: 325, marketPrice: 612, price: 468 },
      { ...base, id: 'inv_f2', title: `San Francisco → ${d}`, detail: 'Economy · refundable · round trip', carrier: 'Delta', airline: 'Delta Air Lines', airlineIata: 'DL', departAt: '2026-06-02T11:05:00', arriveAt: '2026-06-02T19:20:00', stops: 0, durationMins: 315, marketPrice: 689, price: 556 },
      { ...base, id: 'inv_f3', title: `San Francisco → ${d}`, detail: 'Economy · lowest fare · round trip', carrier: 'Alaska', airline: 'Alaska Airlines', airlineIata: 'AS', departAt: '2026-06-02T06:40:00', arriveAt: '2026-06-02T17:10:00', stops: 1, durationMins: 450, marketPrice: 451, price: 362 },
    ];
  }
  const base = { type: 'hotel' as const, nights: 3 };
  return [
    { ...base, id: 'inv_h1', title: `The Standard, ${d}`, detail: '3 nights · King · free cancellation', star: 4, rating: 9.1, reviews: 1240, location: `Downtown ${d}`, imageUrl: 'https://picsum.photos/seed/hvstandard/640/480', marketPrice: 1290, price: 1044 },
    { ...base, id: 'inv_h2', title: `Kimpton ${d}`, detail: '3 nights · Queen · breakfast included', star: 4, rating: 8.8, reviews: 980, location: `Midtown ${d}`, imageUrl: 'https://picsum.photos/seed/hvkimpton/640/480', marketPrice: 1110, price: 912 },
    { ...base, id: 'inv_h3', title: `Pod Hotel ${d}`, detail: '3 nights · Double · value rate', star: 3, rating: 8.3, reviews: 2100, location: `${d} Center`, imageUrl: 'https://picsum.photos/seed/hvpod/640/480', marketPrice: 690, price: 561 },
  ];
}
