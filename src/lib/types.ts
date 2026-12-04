/**
 * HeyVacay Enterprise domain model.
 *
 * These types are the contract the UI is built against. Today they're served by
 * the in-browser demo store (src/lib/store.tsx); when staging is stood up the
 * same shapes come from the enterprise backend API with no UI changes.
 */

export type Role = 'admin' | 'booker' | 'employee';

/**
 * How much gating a booking goes through before it's confirmed:
 * - 'open'           — employee books freely (travel policy still applies).
 * - 'pre_approval'   — a manager must approve every booking before it's live.
 * - 'event_required' — a trip can only be booked against a manager-approved event.
 */
export type BookingApprovalMode = 'open' | 'pre_approval' | 'event_required';

/**
 * Who can see ALL company data (every team, every user's trips, expenses,
 * budgets and policies) vs. only their own team. The account owner always
 * can; beyond that the company decides which roles and which departments get
 * full visibility — e.g. Finance and the account owner.
 */
export interface AccessControl {
  /** Roles whose members see all company data. */
  fullAccessRoles: Role[];
  /** Departments whose members see all company data (e.g. "Finance"). */
  fullAccessDepartments: string[];
}

/** A department's head, as stored on the company setup. */
export interface DepartmentHeadRef {
  name: string;
  email: string;
  /** The matching HeyVacay user, when there is one. */
  userId?: string;
  title?: string;
  /** Where it came from: the HR system said so, we derived it, or an admin set it. */
  source?: 'provider' | 'derived' | 'manual';
}

/** How employees get into the account — chosen in the guided setup. */
export type SignInMethod = 'sso' | 'domain_join' | 'manual' | 'integration';

/**
 * The account's guided-setup state and the choices captured in it. Lives on the
 * company workspace so it syncs across the admin's devices.
 */
export interface CompanySetup {
  /** When true, the account admin must complete guided setup on first access.
   *  Forced true for self-signup; a sales rep can toggle it for a provisioned
   *  account while they're in it. */
  required?: boolean;
  /** ISO timestamp once an admin finishes the guided setup. */
  completedAt?: string;
  /** Who finished it (display name), for the audit line. */
  completedBy?: string;
  /** How employees sign in / are added. */
  signInMethod?: SignInMethod;
  /** Domain self-join: anyone with a matching email domain auto-joins as an
   *  employee, no manual invite. */
  domainSelfJoin?: { enabled: boolean; domains: string[] };
  /** The HR/identity integration chosen to sync the roster (bamboohr, workday…). */
  rosterIntegration?: string;
  /** Departments defined during setup (so department heads can be assigned). */
  departments?: string[];
  /** Head of each department (keyed by department name, as in `departments`).
   *  Imported from HR/identity integrations (provider-stated or derived from
   *  reporting lines) or set by hand; `userId` once the head is a HeyVacay user. */
  departmentHeads?: Record<string, DepartmentHeadRef>;
  /** HR / identity integrations departments are synced from (workday, bamboohr…). */
  departmentSyncSources?: string[];
  /** Whether pre-trip approval is required by default (captured in setup). */
  requireApproval?: boolean;
  /** Company-wide default ground-transport policy (rideshare vs. rental car).
   *  'any' lets travelers pick the cheaper option; events can override this. */
  groundTransport?: import('./rideshare').GroundMode;
  /** Company-wide rideshare policy: which ride tiers are allowed / need approval
   *  / blocked, plus a per-ride fare cap. Events can override. */
  ridePolicy?: import('./rideshare').RidePolicy;
}

export interface Company {
  id: string;
  name: string;
  currency: string; // ISO 4217, e.g. "USD"
  domain: string;
  /** IANA time zone the company's budgets, reports and invoice periods are
   *  counted in (default America/Chicago — see src/lib/dates.ts). */
  timeZone?: string;
  /** Company-wide default booking approval mode (per-employee can override). */
  approvalMode?: BookingApprovalMode;
  /** Which roles/departments get full company-wide data visibility. */
  accessControl?: AccessControl;
  /** Guided-setup state + the sign-in / onboarding choices captured in it. */
  setup?: CompanySetup;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** An admin with full, company-wide control (vs. a team-manager admin). */
  superAdmin?: boolean;
  /** A department head who may set travel rules for their own department. When
   *  set, this person gets a scoped "set your department's rules" setup. */
  canSetDepartmentRules?: boolean;
  department: string;
  title: string;
  /** Who this person reports to (another user's id). */
  managerId?: string;
  /** Explicit per-person grant of full company-wide data visibility, on top
   *  of whatever the company's accessControl roles/departments allow. */
  fullAccess?: boolean;
  status: 'active' | 'invited' | 'deactivated';
  loyalty: { program: string; number: string }[];
  personalLinked: boolean;
  /** Per-employee booking approval mode; omitted/'default' inherits the company. */
  approvalMode?: BookingApprovalMode | 'default';
  /** Home city (for events: whether this person needs a hotel). */
  homeCity?: string;
  homeLat?: number;
  homeLng?: number;
  /** A saved personal card, so personal-card checkout pre-populates. */
  personalCard?: { brand: string; last4: string };
  /** Details required to ISSUE AN AIRLINE TICKET when a flight is booked on this
   *  person's behalf. Needed by the unattended approve-to-book flow: without a
   *  complete profile, an approved flight can't be auto-ticketed (the approval
   *  flags "needs travel profile" instead of booking at the wrong data). */
  travelProfile?: {
    title?: 'mr' | 'ms' | 'mrs' | 'miss' | 'dr';
    gender?: 'm' | 'f';
    dob?: string; // YYYY-MM-DD (date of birth)
    middleName?: string; // matches government ID, optional
    phone?: string; // contact for the airline (digits, US)
  };
}

export type BudgetScope = 'company' | 'department' | 'employee';

export interface Budget {
  id: string;
  scope: BudgetScope;
  /** department name or user id; null for company-wide */
  refId: string | null;
  label: string;
  limit: number;
  period: 'trip' | 'month' | 'quarter' | 'year';
}

export type PolicyType =
  | 'max_hotel_star'
  | 'max_nightly'
  | 'max_cabin'
  | 'flight_cabin_by_duration'
  | 'advance_days'
  // --- expense policies (evaluated against submitted expenses) ---
  | 'max_meal_daily' // meals cap, $ per person per day
  | 'max_dinner' // single dinner cap, $ per person
  | 'max_client_meal' // client/business meal cap, $ per person
  | 'max_car_daily' // car-rental cap, $ per day
  | 'max_ground_transport' // taxi/rideshare cap, $ per ride
  | 'max_expense_other' // catch-all expense cap, $
  | 'receipt_required_over'; // receipt required above $X

/** Expense PolicyTypes, in the order shown in the Policies UI. */
export const EXPENSE_POLICY_TYPES: PolicyType[] = [
  'max_meal_daily',
  'max_dinner',
  'max_client_meal',
  'max_car_daily',
  'max_ground_transport',
  'max_expense_other',
  'receipt_required_over',
];

export type PolicyAction = 'allow' | 'warn' | 'approve' | 'block';

/** One row of a flight cabin policy: the top allowed cabin up to a duration. */
export interface FlightCabinTier {
  /** Upper bound in hours; null means "and anything longer". */
  upToHours: number | null;
  /** Highest allowed cabin at this tier, e.g. "Economy". */
  cabin: string;
}

export interface Policy {
  id: string;
  name: string;
  type: PolicyType;
  value: number | string;
  action: PolicyAction;
  enabled: boolean;
  /** For flight_cabin_by_duration: cabin allowance by flight length. */
  tiers?: FlightCabinTier[];
  /** Optional city scope — the rule applies only to stays in this city. */
  city?: string;
  /** Optional department scope — the rule applies only to travelers in this
   *  department (used by auto policies' department rules). */
  department?: string;
}

/**
 * A requested change to travel policy. Non-super admins' policy edits are
 * recorded as one of these and applied only once a super admin approves.
 */
export type PolicyChange =
  | { kind: 'add'; policy: Omit<Policy, 'id'> }
  | { kind: 'toggle'; id: string }
  | { kind: 'update'; id: string; patch: Partial<Omit<Policy, 'id'>> }
  | { kind: 'remove'; id: string }
  | { kind: 'companyMode'; mode: BookingApprovalMode }
  | { kind: 'userMode'; userId: string; mode: BookingApprovalMode | 'default' }
  | { kind: 'deptMode'; dept: string; mode: BookingApprovalMode | 'default' }
  | { kind: 'expenseSettings'; patch: Partial<ExpenseSettings> };

export interface PolicyChangeRequest {
  id: string;
  by: string; // user id who requested it
  byName: string;
  summary: string;
  change: PolicyChange;
  createdAt: string;
  status: 'pending' | 'approved' | 'rejected';
}

/**
 * Everything the live supplier engine needs to actually book a trip LATER,
 * captured when a booking is submitted for approval (the normal checkout is
 * skipped for approval bookings, so we snapshot the payload here). On approve,
 * the orchestrator re-prices with the supplier and places the real order using
 * the company's saved card — unattended. Absent (demo / non-live search) → the
 * approval just confirms locally, as before.
 */
export type LiveBookingContext =
  | {
      kind: 'hotel';
      /** The transformed prebook payload (buildPrebookPayload output). */
      prebook: Record<string, unknown>;
      bookHash: string;
      /** Supplier rate amount + currency captured at request time. */
      amount: number;
      currency: string;
      guest: { firstName: string; lastName: string; email: string; note?: string };
    }
  | {
      kind: 'flight';
      outOfferId: string;
      outServiceIds?: string[];
      amount: number;
      currency: string;
      seatPreference?: string;
      contact: { email: string; phone: string };
      /** Passenger records required to issue the ticket. When missing/incomplete
       *  the order can't be placed unattended (needs the traveler's travel
       *  profile) — the orchestrator returns needs_details instead of booking. */
      passengers: {
        title: string;
        gender: string;
        givenName: string;
        middleName?: string;
        familyName: string;
        bornOn: string;
      }[];
    };

/** Sub-state of an approval booking after the on-approve auto-book attempt. */
export type RebookStatus =
  | 'booked_live' // real supplier order placed on approve
  | 'price_changed' // supplier price moved — traveler must re-confirm
  | 'unavailable' // sold out / no longer bookable
  | 'needs_payment' // approved but the company card couldn't be charged
  | 'needs_details' // approved but passenger/travel profile is incomplete
  | 'local'; // live booking off — confirmed locally (legacy behavior)

/** One leg (flight or hotel) selected into a combined trip plan. */
export interface PlannedItem {
  opt: InventoryOption;
  startDate: string;
  endDate: string;
  roomType?: string;
  images?: string[];
  inPolicy: boolean;
  flags: string[];
  /** Confirmation number, set when the plan is booked. */
  confirmation?: string;
  /** Live supplier payload, so the plan can be really booked on approval. */
  liveContext?: LiveBookingContext;
}

export type TripPlanStatus =
  | 'planning'
  | 'pending_approval'
  | 'booked'
  | 'declined'
  | 'needs_reconfirm'; // approved but a leg's price/availability moved

/** A combined flight + hotel trip planned and approved/booked together. */
export interface TripPlan {
  id: string;
  travelerId: string;
  destination: string;
  startDate: string;
  endDate: string;
  flight?: PlannedItem;
  hotel?: PlannedItem;
  status: TripPlanStatus;
  createdAt: string;
  reviewNote?: string;
}

export type BookingType = 'hotel' | 'flight' | 'rideshare';
export type BookingStatus = 'confirmed' | 'pending_approval' | 'cancelled';

export interface Booking {
  id: string;
  type: BookingType;
  title: string;
  detail: string;
  travelerId: string;
  /** Free-text traveler name when booking for someone not in the system
   *  (a guest, candidate, or contractor). When set, it is who's travelling;
   *  travelerId is the booker who owns the trip. */
  guestName?: string;
  bookedById: string;
  department: string;
  startDate: string; // ISO date
  endDate: string;
  marketPrice: number;
  price: number; // HeyVacay price (what the company pays)
  savings: number;
  pointsEarned: number;
  status: BookingStatus;
  createdAt: string;
  /** Policy rules this trip tripped, captured at booking time. */
  policyNotes?: string[];
  /** A reviewer's comment when approved/declined. */
  reviewNote?: string;
  /** Whether the reviewer's comment is shown to the traveler (default true). */
  reviewNoteVisible?: boolean;
  /** True when a manager declined this request (vs the traveler cancelling).
   *  reviewNote carries the required reason. The traveler can resubmit. */
  rejected?: boolean;
  /** When the manager declined (ISO date). */
  rejectedAt?: string;
  /** A note the traveler adds when submitting for approval. */
  travelerNote?: string;
  /** Admin-defined custom checkout field values (field id → entered value),
   *  e.g. a project code or trip reason captured at booking. */
  customFields?: Record<string, string>;
  /** Hotel rate was free-cancellation (relevant to the approval window). */
  freeCancellation?: boolean;
  /** Destination label (flight dest city/IATA, or hotel location). */
  destination?: string;
  /** Flight departure / arrival times (ISO), when known. */
  departAt?: string;
  arriveAt?: string;
  /** Marketing airline name (flights). */
  airline?: string;
  /** Hotel images + the room type requested (shown to the approver). */
  images?: string[];
  roomType?: string;
  /** Hotel id, so the approver can load real room options to change it. */
  hid?: string;
  /** A manager's counter-offer when they "approve if changed". */
  offer?: {
    note: string;
    newPrice?: number;
    newRoomType?: string;
    /** Photo of the proposed room, for the traveler's full-change summary. */
    newImage?: string;
    /** Snapshot of what's being changed from, so the traveler sees before→after. */
    oldPrice?: number;
    oldRoomType?: string;
    /** Live supplier payload for the proposed room, so accepting the offer
     *  books THAT room for real (same path as a manager approval). */
    newLiveContext?: LiveBookingContext;
    newImages?: string[];
    by: string;
    status: 'offered' | 'accepted' | 'declined';
  };
  /** 1:1 chat thread between the traveler and the approving manager. */
  chat?: ChatMessage[];
  /** The event this trip is tied to (when booking is event-scoped). */
  eventId?: string;
  eventName?: string;
  /** The supplier/booking reference from a real (live) booking, when issued. */
  supplierRef?: string;
  /** The Stripe PaymentIntent id the charge was made on, so a cancellation can
   *  issue the refund against the right charge. */
  stripePaymentIntentId?: string;
  /** Live supplier payload captured at request time, so an approval booking can
   *  be really booked (re-priced + charged + ordered) when the manager approves. */
  liveContext?: LiveBookingContext;
  /** Outcome of the on-approve auto-book attempt (see RebookStatus). */
  rebookStatus?: RebookStatus;
  /** Human-readable detail for rebookStatus (e.g. the new price, the reason). */
  rebookMessage?: string;
  /** Supplier's refreshed price on approve, when it moved from what was requested. */
  priceRefreshedTo?: number;
  /** Cancellation record (set when the trip is cancelled through the refund flow). */
  cancelledAt?: string;
  cancellationReason?: string;
  cancellationComment?: string;
  /** Amount refunded to the payer, and where it's going back to. */
  refundAmount?: number;
  refundStatus?: 'pending' | 'processed';
  /** Free-cancellation deadline captured at booking time (ISO date). */
  cancelDeadline?: string;
  /** Rideshare (Uber/Lyft) specifics, set when type === 'rideshare'. */
  rideProvider?: import('./rideshare').RideProvider;
  /** Deep link to complete/track the ride in the provider app (fallback path). */
  rideDeepLink?: string;
  /** Latest provider ride status (processing / accepted / completed / …). */
  rideStatus?: string;
}

export interface ChatMessage {
  id: string;
  authorId: string;
  author: string;
  role: 'traveler' | 'manager';
  text: string;
  ts: string;
}

export type ExpenseCategory =
  | 'Meals'
  | 'Ground transport'
  | 'Lodging'
  | 'Airfare'
  | 'Supplies'
  | 'Other';

export type ExpenseStatus =
  | 'submitted'
  | 'approved'
  | 'rejected'
  | 'reimbursed';

export interface Expense {
  id: string;
  userId: string;
  merchant: string;
  category: ExpenseCategory;
  amount: number;
  date: string;
  status: ExpenseStatus;
  hasReceipt: boolean;
  /** The uploaded/scanned receipt image (data URL), so a manager can view it. */
  receiptImage?: string;
  note?: string;
  /** A reviewer's comment when approved/rejected (shown to the submitter). */
  reviewNote?: string;
  tripId?: string;
  /** GL account the expense posts to (set when synced to accounting). */
  glCode?: string;
  /** true once pushed to the connected accounting integration. */
  synced?: boolean;
  /** Owed back to the employee (paid on a personal card). */
  reimbursable?: boolean;
  /** How the underlying charge was paid. */
  paidWith?: 'company' | 'personal';
  // --- itemized expenses (see src/lib/expenseRules.ts) ---
  /** Every item on the receipt — scanned (OCR) or entered by hand. */
  lineItems?: ExpenseLineItem[];
  /** Receipt tax, tip and other charges (+) / discounts (−). */
  tax?: number;
  tip?: number;
  adjustments?: number;
  /** The receipt's own printed subtotal, when the scanner read one. */
  receiptSubtotal?: number;
  /** ISO 4217 currency printed on the receipt (when not the company currency).
   *  When set, `amount` is the CONVERTED amount in the company currency and
   *  `originalAmount` is what the receipt says; line items, tax, tip,
   *  adjustments and receiptSubtotal stay in the receipt currency. */
  currency?: string;
  /** Receipt total in `currency` (foreign-currency expenses only). */
  originalAmount?: number;
  /** Exchange rate used to convert `originalAmount` → `amount`. */
  fx?: FxRate;
  /** Explanation for the whole bill — rendered in red to approvers. */
  explanation?: string;
  /** Where the money was spent (drives the city expense policy). */
  city?: string;
  /** Lodging only: nights covered, for the per-night city cap. */
  nights?: number;
  /** How it was entered, and which OCR read it. */
  source?: 'scan' | 'manual';
  scanSource?: 'veryfi' | 'ocr' | 'none';
  /** Overall OCR confidence (0–1) when scanned. */
  scanConfidence?: number;
  /** Receipt file metadata (image or PDF). */
  receiptName?: string;
  receiptKind?: 'image' | 'pdf';
  submittedAt?: string;
  /** Set when a company rule (or a matched pre-approval) approved it. */
  autoApproved?: ExpenseAutoApproval;
  /** The pre-approval this expense was matched to. */
  preApprovalId?: string;
  reviewedById?: string;
  reviewedAt?: string;
  /** Status trail (submitted → approved/rejected → reimbursed). */
  history?: ExpenseEvent[];
}

/** A currency conversion rate, recorded on the expense it was used for. */
export interface FxRate {
  /** Receipt currency (ISO 4217). */
  from: string;
  /** Company currency (ISO 4217). */
  to: string;
  /** Units of `to` per 1 unit of `from`. */
  rate: number;
  /** Where the rate came from ("open.er-api.com", "frankfurter.app", "built-in table"). */
  source: string;
  /** When the rate was published / fetched (ISO). */
  asOf: string;
  /** True when it's a built-in approximate rate, not a live market rate.
   *  Estimated conversions never auto-approve. */
  estimated: boolean;
}

/** One item on an itemized expense. */
export interface ExpenseLineItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  /** Line total (normally quantity × unitPrice; scanned totals are kept as read). */
  total: number;
  /** OCR confidence 0–1 for this line, when scanned. */
  confidence?: number;
  /** Employee's explanation for this line — rendered in red. */
  explanation?: string;
}

export interface ExpenseAutoApproval {
  /** Plain-English rule that approved it, e.g. "In policy and under $75". */
  rule: string;
  kind: 'policy' | 'pre_approval';
  at: string;
  preApprovalId?: string;
}

export interface ExpenseEvent {
  at: string;
  kind: 'submitted' | 'auto_approved' | 'approved' | 'rejected' | 'reimbursed';
  byId?: string;
  byName?: string;
  note?: string;
}

export type PointsBucket = 'self' | 'booker';

export interface PointsEntry {
  id: string;
  userId: string;
  delta: number; // + earn, - redeem
  reason: string;
  bucket: PointsBucket;
  bookingId?: string;
  createdAt: string;
}

/** One flown leg within a flight slice, for the details view. */
export interface FlightSegmentLite {
  originIata: string;
  destIata: string;
  departAt: string;
  arriveAt: string;
  durationMins?: number;
  carrier?: string;
  carrierIata?: string;
  carrierLogo?: string;
  flightNumber?: string;
  aircraft?: string;
}

export interface FlightSliceLite {
  originIata: string;
  destIata: string;
  durationMins?: number;
  stops: number;
  segments: FlightSegmentLite[];
}

export interface FlightDetails {
  kind: 'flight';
  cabin?: string;
  slices: FlightSliceLite[];
  conditions?: {
    changeable?: boolean | null;
    refundable?: boolean | null;
    carryOn?: number | null;
    checked?: number | null;
  };
}

export interface HotelDetails {
  kind: 'hotel';
  images: string[];
  amenities: string[];
  address?: string;
  rating?: number;
  reviews?: number;
}

export type OptionDetails = FlightDetails | HotelDetails;

/** A bookable option returned by search. Flights + hotels only — rideshare uses
 *  its own RideOption shape (see lib/rideshare.ts). */
export interface InventoryOption {
  id: string;
  type: 'hotel' | 'flight';
  title: string;
  detail: string;
  marketPrice: number;
  price: number;
  star?: number;
  cabin?: string;
  carrier?: string;
  // hotel display
  hid?: string;
  imageUrl?: string;
  images?: string[];
  rating?: number;
  reviews?: number;
  location?: string;
  nights?: number;
  freeCancellation?: boolean;
  competitorSource?: string;
  // flight display
  airline?: string;
  airlineIata?: string;
  airlineLogo?: string;
  departAt?: string;
  arriveAt?: string;
  originIata?: string;
  destIata?: string;
  stops?: number;
  durationMins?: number;
  // rich payload for the "View details" view
  details?: OptionDetails;
}

export type IntegrationCategory =
  | 'Accounting'
  | 'HR / HRIS'
  | 'Expense & cards'
  | 'Identity'
  | 'Comms'
  | 'Ground transport';

export type IntegrationStatus = 'available' | 'requested' | 'connected';

export interface Integration {
  id: string;
  name: string;
  category: IntegrationCategory;
  blurb: string;
  status: IntegrationStatus;
}

/** Captured by the guided sign-up flow and used to personalize the program. */
export interface OnboardingProfile {
  firstName?: string;
  lastName?: string;
  companyName: string;
  workEmail: string;
  teamSize: string;
  hq: string;
  currency: string;
  tripsPerMonth: string;
  books: 'flights' | 'hotels' | 'both';
  geography: 'domestic' | 'international' | 'mixed';
  annualSpend: number;
  bookingTool: string;
  expenseTool: string;
  integrations: string[];
  invites: string[];
  estimatedSavings: number;
  completedAt: string;
  /** Optional prior-year travel summary captured at signup. */
  travelHistory?: import('./travelHistory').TravelHistory;
}

/** How bookings made for a custom (non-employee) traveler name are handled. */
export type GuestBookingMode = 'allowed' | 'approval';

export type BillingMode = 'card' | 'employee' | 'net30';

export interface Billing {
  /** card = company card on file (auto-charge); employee = traveler pays at
   *  booking; net30 = invoiced, traveler never prompted to pay. */
  mode: BillingMode;
  cardBrand?: string;
  cardLast4?: string;
  /** A real Stripe-saved company card (off-session chargeable), set via a
   *  SetupIntent. Present once a card is genuinely saved with Stripe; the
   *  cardBrand/cardLast4 above mirror it for display + the demo fallback. The
   *  ids are not secret (they can't charge without our server secret key). */
  companyCard?: {
    customerId: string;
    paymentMethodId: string;
    brand: string;
    last4: string;
    expMonth?: number;
    expYear?: number;
    savedAt: string;
  };
  /** true once an admin has requested Net 30 (routes to the account manager). */
  netRequested?: boolean;
  /** Net-30 underwriting. Only a sales rep can start this; it sends a KYC form
   *  to the account owner, who fills it in. Net 30 goes live once approved. */
  netKyc?: Net30Kyc;
}

/** Fields the account owner fills in on the Net-30 KYC form. */
export interface Net30KycFields {
  legalName: string;
  taxId: string;
  /** Official SSN (owner/guarantor) — personal-guarantee underwriting. */
  ssn: string;
  billingEmail: string;
  billingAddress: string;
  estMonthlySpend: string;
  signerName: string;
  signerTitle: string;
  /** Signature: typed full legal name + a drawn signature data URL. */
  signatureName: string;
  signatureImage?: string;
  signedAt?: string;
}

/**
 * KYC review status. Received is auto-set when the owner submits (= we have it);
 * our team then moves it In review → Approved / Needs attention / Denied.
 */
export type KycStatus =
  | 'sent'
  | 'received'
  | 'in_review'
  | 'needs_attention'
  | 'approved'
  | 'denied';

export interface KycStatusEntry {
  status: KycStatus;
  at: string;
  by: string;
  comment?: string;
}

export interface Net30Kyc {
  status: KycStatus;
  /** Sales rep who started the Net-30 setup. */
  rep: string;
  /** Account owner the form was sent to. */
  ownerName: string;
  ownerEmail: string;
  sentAt: string;
  submittedAt?: string;
  approvedAt?: string;
  fields?: Net30KycFields;
  /** Who on our team is reviewing. */
  reviewer?: string;
  /** Reviewer's note when status is needs_attention (what the account must fix). */
  reviewComment?: string;
  /** The account owner's reply to a needs_attention note. */
  ownerResponse?: string;
  /** Full audit trail of status changes. */
  history?: KycStatusEntry[];
}

/** An admin-defined custom field shown at checkout (e.g. a project code or a
 *  trip reason). Values are captured onto each booking's `customFields`. */
export interface CheckoutField {
  id: string;
  /** Label shown to the traveler, e.g. "Project code". */
  label: string;
  type: 'text' | 'select' | 'number';
  /** Must be filled before the trip can be booked. */
  required: boolean;
  /** Options for a 'select' field. */
  options?: string[];
  /** Optional helper/placeholder text. */
  placeholder?: string;
  /** Hide without deleting (keeps past bookings' values meaningful). */
  archived?: boolean;
}

export interface AppState {
  company: Company;
  users: User[];
  budgets: Budget[];
  policies: Policy[];
  bookings: Booking[];
  expenses: Expense[];
  /** Company expense policy: itemization, explanations, scan, auto-approval,
   *  per-diems & city rules. Optional — defaulted by getExpenseSettings(). */
  expenseSettings?: ExpenseSettings;
  /** Employee requests to pre-approve a future expense. */
  expensePreApprovals?: ExpensePreApproval[];
  /** In-progress (autosaved) expenses, resumable on any device. */
  expenseDrafts?: ExpenseDraft[];
  points: PointsEntry[];
  integrations: Integration[];
  billing?: Billing;
  onboarding?: OnboardingProfile;
  /** Expense category → GL account, used when posting to accounting. */
  accountingMap: Record<string, string>;
  /** Trailing monthly spend & savings, for the Reports charts. */
  history: { month: string; spend: number; savings: number }[];
  /** Per-department approval-mode overrides (department name → mode). Applied
   *  between the per-employee override and the company default. */
  departmentApprovalModes?: Record<string, BookingApprovalMode>;
  /** Whether booking for a custom/guest name needs manager approval.
   *  'allowed' (default) lets the booker do it directly; 'approval' routes it. */
  guestBookingMode?: GuestBookingMode;
  /** Pending/decided policy-change requests awaiting super-admin approval. */
  policyChangeRequests?: PolicyChangeRequest[];
  /** Combined flight+hotel trip plans (booked together on approval). */
  tripPlans?: TripPlan[];
  /** Admin-defined custom fields collected at checkout (project code, trip
   *  reason, cost center, …). Rendered on every booking flow. */
  checkoutFields?: CheckoutField[];
  /** who is signed in for the demo */
  activeUserId: string;
  /** Auto policies: mode, pending recommendations, change log and the
   *  department-scoped rules the engine manages. */
  autoPolicy?: AutoPolicyState;
  /** In-app notifications for admins (budget alerts, auto-policy changes). */
  notifications?: AppNotification[];
  /** Budget alerts already sent, so a threshold alerts once per budget period.
   *  Key `${budgetId}:${period}:${kind}` → ISO timestamp it was sent. */
  budgetAlertsSent?: Record<string, string>;
}

/* ------------------------------------------------------------------ */
/* Auto policies + budget alerts                                       */
/* ------------------------------------------------------------------ */

/** off = do nothing; recommend = propose, an admin approves each;
 *  auto = apply immediately (logged, emailed, one-click undo). */
export type AutoPolicyMode = 'off' | 'recommend' | 'auto';

/** One reversible edit inside an auto-policy change (exact before → after). */
export type AutoPolicyEdit =
  | { type: 'budget'; dept: string; before: number; after: number }
  | {
      type: 'deptRule';
      dept: string;
      ruleId: string;
      /** null = the rule didn't exist before / is removed after. */
      before: Policy | null;
      after: Policy | null;
    }
  | {
      type: 'deptMode';
      dept: string;
      /** null = the department inherits the company default. */
      before: BookingApprovalMode | null;
      after: BookingApprovalMode | null;
    };

export interface AutoPolicyChange {
  id: string;
  /** Stable identity of what's being proposed, e.g. "tighten:Engineering". */
  key: string;
  kind: 'rebalance' | 'tighten' | 'relax';
  dept: string;
  title: string;
  /** Human-readable why (spend, pace, what moves). */
  reason: string;
  edits: AutoPolicyEdit[];
  createdAt: string;
}

export interface AutoPolicyLogEntry extends AutoPolicyChange {
  appliedAt: string;
  /** 'auto' when the engine applied it, else the approving admin's name. */
  appliedBy: string;
  undoneAt?: string;
  undoneBy?: string;
}

export interface AutoPolicyState {
  mode: AutoPolicyMode;
  /** Pending proposals (recommend mode). Re-derived on every check. */
  recommendations: AutoPolicyChange[];
  /** Every applied change, newest first. */
  log: AutoPolicyLogEntry[];
  /** Department-scoped travel rules managed by auto policies. */
  rules: Policy[];
  /** Proposal key → ISO time it was dismissed/undone (suppressed for a while). */
  dismissed?: Record<string, string>;
}

export interface AppNotification {
  id: string;
  kind: 'budget_alert' | 'auto_policy' | 'recommendation' | 'ride_policy';
  title: string;
  body: string;
  href?: string;
  tone?: 'brand' | 'amber' | 'red';
  createdAt: string;
  read?: boolean;
}

/* ------------------------------------------------------------------ */
/* Expense policy, pre-approvals & drafts                              */
/* ------------------------------------------------------------------ */

/** Daily allowance used for city-based expense caps. */
export interface PerDiem {
  meals: number;
  lodging: number;
  incidentals: number;
}

/** A special expense rule for one city (overrides its tier). */
export interface ExpenseCityRule {
  id: string;
  city: string;
  meals?: number;
  lodging?: number;
  incidentals?: number;
  /** Auto-approve in-policy expenses in this city up to $X (overrides the company limit). */
  autoApproveUpTo?: number;
  note?: string;
}

export interface ExpenseSettings {
  /** Manual entry: must employees enter every item? */
  itemization: 'optional' | 'required';
  /** When required: only for bills over $X (null/undefined = every bill). */
  itemizeOver?: number | null;
  /** Receipts must be scanned (no plain photo/PDF attach). */
  requireScan: boolean;
  explanations: {
    /** Any single item over $X needs an explanation. */
    itemOver?: number | null;
    /** Any bill over $X needs an explanation. */
    billOver?: number | null;
    /** Always require a bill explanation for these categories. */
    categories: ExpenseCategory[];
    /** Require an explanation when an expense is flagged out of policy. */
    outOfPolicy: boolean;
  };
  autoApprove: {
    enabled: boolean;
    /** Auto-approve fully in-policy expenses up to $X. */
    maxAmount: number;
    /** Per-category limit overrides (null = never auto-approve this category). */
    categoryMax?: Partial<Record<ExpenseCategory, number | null>>;
    /** Only auto-approve when a receipt is attached. */
    requireReceipt: boolean;
    /** Auto-approve expenses that match an approved pre-approval. */
    matchPreApprovals: boolean;
    /** How far over the pre-approved estimate still matches (percent). */
    tolerancePct: number;
  };
  /** Standard and high-cost city per-diems. */
  perDiem: { standard: PerDiem; high: PerDiem };
  /** Cities that use the high-cost per-diem. */
  highCostCities: string[];
  /** Special per-city rules. */
  cityRules: ExpenseCityRule[];
}

export type PreApprovalStatus = 'pending' | 'approved' | 'declined' | 'cancelled' | 'revoked';

/** An employee asking their manager to OK an expense before they spend it. */
export interface ExpensePreApproval {
  id: string;
  userId: string;
  category: ExpenseCategory;
  /** Merchant / what it's for, e.g. "Team dinner at Nobu". */
  description: string;
  merchant?: string;
  city?: string;
  estimate: number;
  startDate: string;
  endDate: string;
  reason: string;
  status: PreApprovalStatus;
  createdAt: string;
  decidedAt?: string;
  decidedById?: string;
  decidedByName?: string;
  managerNote?: string;
  /** Set once an expense is matched (and auto-approved) against it. */
  usedByExpenseId?: string;
  usedAt?: string;
  /** A manager took back an approval before it was used. */
  revokedAt?: string;
  revokedById?: string;
  revokedByName?: string;
  revokeReason?: string;
}

/** The editable fields of an expense being written (also the draft payload). */
export interface ExpenseDraftData {
  merchant: string;
  category: ExpenseCategory;
  /** Bill total as typed (string so partial input survives autosave). */
  amount: string;
  date: string;
  city: string;
  nights: string;
  tripId: string;
  note: string;
  explanation: string;
  showBillExplanation: boolean;
  itemize: boolean;
  lineItems: ExpenseLineItem[];
  tax: string;
  tip: string;
  adjustments: string;
  receiptSubtotal?: number;
  currency?: string;
  /** Rate for `currency` → company currency (live or estimated). */
  fx?: FxRate;
  receiptImage?: string;
  receiptName?: string;
  receiptKind?: 'image' | 'pdf';
  hasReceipt: boolean;
  source: 'scan' | 'manual';
  scanSource?: 'veryfi' | 'ocr' | 'none';
  scanConfidence?: number;
  paidWith?: 'company' | 'personal';
}

export interface ExpenseDraft {
  id: string;
  userId: string;
  updatedAt: string;
  data: ExpenseDraftData;
}
