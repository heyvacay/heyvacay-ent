/**
 * Demo travel for the live traveler map (Northwind demo company only).
 *
 * Flight times are anchored to "now" when this module loads, so the demo
 * always has people mid-flight, freshly landed, in a hotel city and about to
 * leave — whatever day it is. These records are part of `SEED` (so the
 * tenant guard strips them from every real company), and the live map
 * re-anchors them on read for the demo company so a workspace saved days ago
 * still shows a live picture.
 */

import type { Booking, User } from './types';

const H = 3_600_000;
/** Now, rounded to 5 minutes so server and client renders agree. */
const NOW = Math.round(Date.now() / 300_000) * 300_000;
const at = (hours: number) => new Date(NOW + hours * H).toISOString();
const pad = (n: number) => String(n).padStart(2, '0');
/** Local calendar date (YYYY-MM-DD) of an instant `hours` from now. */
const day = (hours: number) => {
  const d = new Date(NOW + hours * H);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const LIVE_DEMO_USERS: User[] = [
  {
    id: 'u_yael',
    name: 'Yael Cohen',
    email: 'yael@northwind.co',
    role: 'employee',
    department: 'Sales',
    title: 'Sales Director, EMEA',
    managerId: 'u_dana',
    homeCity: 'Tel Aviv, Israel',
    homeLat: 32.0853,
    homeLng: 34.7818,
    status: 'active',
    loyalty: [{ program: 'Flying Blue', number: 'FB-2210457' }],
    personalLinked: true,
    travelProfile: { phone: '(415) 555-0143' },
  },
  {
    id: 'u_tom',
    name: 'Tom Becker',
    email: 'tom@northwind.co',
    role: 'employee',
    department: 'Engineering',
    title: 'Solutions Engineer',
    managerId: 'u_priya',
    homeCity: 'London, United Kingdom',
    homeLat: 51.5074,
    homeLng: -0.1278,
    status: 'active',
    loyalty: [],
    personalLinked: false,
    travelProfile: { phone: '(646) 555-0178' },
  },
  {
    id: 'u_carlos',
    name: 'Carlos Mendes',
    email: 'carlos@northwind.co',
    role: 'employee',
    department: 'Sales',
    title: 'Account Executive',
    managerId: 'u_dana',
    homeCity: 'Miami, FL',
    homeLat: 25.7617,
    homeLng: -80.1918,
    status: 'active',
    loyalty: [{ program: 'AAdvantage', number: 'AA-7Q40221' }],
    personalLinked: true,
  },
];

type Seg = Pick<Booking, 'id' | 'type' | 'title' | 'detail' | 'travelerId' | 'department' | 'marketPrice' | 'price'> &
  Partial<Booking> & { from: number; to?: number; nights?: number };

function make(s: Seg): Booking {
  const { from, to, nights, ...rest } = s;
  const startDate = day(from);
  const endDate = nights != null ? day(from + nights * 24) : day(to ?? from);
  return {
    bookedById: s.travelerId,
    startDate,
    endDate,
    savings: s.marketPrice - s.price,
    pointsEarned: Math.round(s.price / 4),
    status: 'confirmed',
    createdAt: day(-24 * 12),
    ...rest,
  };
}

/** Flight helper: departs `dep` hours from now and takes `hrs` hours. */
const flight = (dep: number, hrs: number) => ({ from: dep, departAt: at(dep), arriveAt: at(dep + hrs) });

export const LIVE_DEMO_BOOKINGS: Booking[] = [
  // Marcus — over the Atlantic, New York → London.
  make({
    id: 'bk_lm_1', type: 'flight', title: 'JFK → LHR', detail: 'British Airways · Premium economy · round trip',
    travelerId: 'u_marcus', department: 'Sales', destination: 'LHR', airline: 'British Airways',
    marketPrice: 2150, price: 1840, ...flight(-4, 6.9), to: 99,
  }),
  make({
    id: 'bk_lm_2', type: 'hotel', title: 'The Hoxton, Shoreditch', detail: '4 nights · King · refundable',
    travelerId: 'u_marcus', department: 'Sales', destination: 'Shoreditch, London',
    marketPrice: 1720, price: 1460, from: 2.9, nights: 4,
  }),
  // Dana — across the Pacific, San Francisco → Tokyo.
  make({
    id: 'bk_lm_3', type: 'flight', title: 'SFO → NRT', detail: 'United · Premium economy · round trip',
    travelerId: 'u_dana', department: 'Sales', destination: 'NRT', airline: 'United Airlines',
    marketPrice: 3980, price: 3450, ...flight(-6, 11.2), to: 125,
  }),
  make({
    id: 'bk_lm_4', type: 'hotel', title: 'Park Hyatt Tokyo', detail: '5 nights · King · breakfast',
    travelerId: 'u_dana', department: 'Sales', destination: 'Shinjuku, Tokyo',
    marketPrice: 2780, price: 2350, from: 5.2, nights: 5,
  }),
  // Yael — Tel Aviv → Amsterdam, a couple of hours in.
  make({
    id: 'bk_lm_5', type: 'flight', title: 'TLV → AMS', detail: 'KLM · Economy · round trip',
    travelerId: 'u_yael', department: 'Sales', destination: 'AMS', airline: 'KLM',
    marketPrice: 780, price: 690, ...flight(-1.5, 5.1), to: 76,
  }),
  make({
    id: 'bk_lm_6', type: 'hotel', title: 'Pulitzer Amsterdam', detail: '3 nights · Canal view · refundable',
    travelerId: 'u_yael', department: 'Sales', destination: 'Amsterdam',
    marketPrice: 1300, price: 1120, from: 3.6, nights: 3,
  }),
  // Priya + Tom — both at the Berlin partner summit (shows a cluster).
  make({
    id: 'bk_lm_7', type: 'flight', title: 'AUS → BER', detail: 'United · Economy · round trip',
    travelerId: 'u_priya', department: 'Engineering', destination: 'BER', airline: 'United Airlines',
    marketPrice: 1510, price: 1320, ...flight(-52, 11.5), to: 56,
  }),
  make({
    id: 'bk_lm_8', type: 'hotel', title: 'Hotel Adlon Kempinski, Berlin', detail: '4 nights · Deluxe · breakfast',
    travelerId: 'u_priya', department: 'Engineering', destination: 'Berlin',
    marketPrice: 1390, price: 1180, from: -40.5, nights: 4,
  }),
  make({
    id: 'bk_lm_9', type: 'flight', title: 'LHR → BER', detail: 'British Airways · Economy · one way',
    travelerId: 'u_tom', department: 'Engineering', destination: 'BER', airline: 'British Airways',
    marketPrice: 245, price: 210, ...flight(-20, 1.9),
  }),
  make({
    id: 'bk_lm_10', type: 'hotel', title: 'Hotel Adlon Kempinski, Berlin', detail: '3 nights · Superior · breakfast',
    travelerId: 'u_tom', department: 'Engineering', destination: 'Berlin',
    marketPrice: 1040, price: 890, from: -18.1, nights: 3,
  }),
  // Carlos — landed in LA yesterday, flies home tomorrow.
  make({
    id: 'bk_lm_11', type: 'flight', title: 'MIA → LAX', detail: 'American · Economy · one way',
    travelerId: 'u_carlos', department: 'Sales', destination: 'LAX', airline: 'American Airlines',
    marketPrice: 340, price: 289, ...flight(-22, 5.6),
  }),
  make({
    id: 'bk_lm_12', type: 'flight', title: 'LAX → MIA', detail: 'American · Economy · one way',
    travelerId: 'u_carlos', department: 'Sales', destination: 'MIA', airline: 'American Airlines',
    marketPrice: 310, price: 265, ...flight(20, 4.9),
  }),
  // Nadia — landed in Boston this morning.
  make({
    id: 'bk_lm_13', type: 'flight', title: 'ORD → BOS', detail: 'United · Economy · round trip',
    travelerId: 'u_nadia', department: 'Finance', destination: 'BOS', airline: 'United Airlines',
    marketPrice: 470, price: 410, ...flight(-5, 2.4), to: 45,
  }),
  make({
    id: 'bk_lm_14', type: 'hotel', title: 'The Liberty Hotel, Boston', detail: '2 nights · King · refundable',
    travelerId: 'u_nadia', department: 'Finance', destination: 'Boston',
    marketPrice: 1150, price: 980, from: -2.6, nights: 2,
  }),
  // Leo — leaves Seattle for San Francisco in a few hours.
  make({
    id: 'bk_lm_15', type: 'flight', title: 'SEA → SFO', detail: 'Alaska · Economy · round trip',
    travelerId: 'u_leo', department: 'Engineering', destination: 'SFO', airline: 'Alaska Airlines',
    marketPrice: 280, price: 238, ...flight(3, 2.2), to: 53,
  }),
  make({
    id: 'bk_lm_16', type: 'hotel', title: 'Hotel Zetta, San Francisco', detail: '2 nights · Queen · refundable',
    travelerId: 'u_leo', department: 'Engineering', destination: 'San Francisco',
    marketPrice: 850, price: 720, from: 5.2, nights: 2,
  }),
];
