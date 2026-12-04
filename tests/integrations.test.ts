/**
 * Integration logic that can't be exercised against the live providers from
 * CI: department-head derivation, manager linking, pagination, per-provider
 * field mapping (fixture payloads shaped like each API), the sync ledger's
 * lock decisions, token encryption, chat message sanitizing and approver
 * routing.  Run:  npm run test:integrations
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDirectory,
  deriveDepartments,
  linkManagers,
  nextIfFull,
  nextLink,
  paginate,
  person,
  titleSeniority,
  type NormPerson,
} from '../src/lib/integrations/directory';
import {
  mapBamboo,
  mapGoogle,
  mapGusto,
  mapOkta,
  mapRippling,
  mapUkg,
  mapWorkday,
  isPerson,
} from '../src/lib/integrations/directoryMappers';
import { compactKey, decide, idempotencyKey, type LedgerRecord } from '../src/lib/integrations/ledgerCore';
import { deriveKey, keyRingFromEnv, open, parseKey, seal } from '../src/lib/integrations/tokenCrypto';
import { clean, formatChatEvent, parseChatEvent } from '../src/lib/integrations/chatMessages';
import { resolveApprovers } from '../src/lib/approvers';
import type { User } from '../src/lib/types';

const P = (p: Partial<NormPerson>) => person(p)!;
const headOf = (people: NormPerson[], dept: string) => deriveDepartments(people).find((d) => d.name === dept);

/* ------------------------------------------------------------------ */
/* Department heads                                                    */
/* ------------------------------------------------------------------ */

test('head = member whose manager is outside the department', () => {
  const people = [
    P({ name: 'Cara CEO', email: 'cara@x.co', department: 'Exec', title: 'CEO' }),
    P({ name: 'Ed Eng', email: 'ed@x.co', department: 'Engineering', title: 'Engineering Lead', managerEmail: 'cara@x.co' }),
    P({ name: 'Ann Dev', email: 'ann@x.co', department: 'Engineering', title: 'Engineer', managerEmail: 'ed@x.co' }),
    P({ name: 'Bo Dev', email: 'bo@x.co', department: 'Engineering', title: 'Senior Engineer', managerEmail: 'ed@x.co' }),
  ];
  const eng = headOf(people, 'Engineering');
  assert.equal(eng?.head?.email, 'ed@x.co');
  assert.equal(eng?.headSource, 'derived');
  assert.equal(eng?.size, 3);
  assert.equal(headOf(people, 'Exec')?.head?.email, 'cara@x.co'); // single member, no manager
});

test('several roots: title seniority wins, then number of reports', () => {
  const people = [
    P({ name: 'Mia Manager', email: 'mia@x.co', department: 'Sales', title: 'Sales Manager' }),
    P({ name: 'Vic VP', email: 'vic@x.co', department: 'Sales', title: 'VP of Sales' }),
    P({ name: 'Rep One', email: 'r1@x.co', department: 'Sales', title: 'AE', managerEmail: 'mia@x.co' }),
    P({ name: 'Rep Two', email: 'r2@x.co', department: 'Sales', title: 'AE', managerEmail: 'mia@x.co' }),
  ];
  assert.equal(headOf(people, 'Sales')?.head?.email, 'vic@x.co');

  // Same title rank → more reports in the department wins.
  const tie = [
    P({ name: 'Dir A', email: 'a@x.co', department: 'Ops', title: 'Director' }),
    P({ name: 'Dir B', email: 'b@x.co', department: 'Ops', title: 'Director' }),
    P({ name: 'Op 1', email: 'o1@x.co', department: 'Ops', title: 'Analyst', managerEmail: 'b@x.co' }),
    P({ name: 'Op 2', email: 'o2@x.co', department: 'Ops', title: 'Analyst', managerEmail: 'o1@x.co' }),
  ];
  assert.equal(headOf(tie, 'Ops')?.head?.email, 'b@x.co');
});

test('no signal (no titles, no reports, several roots) → head left empty for the admin', () => {
  const people = [
    P({ name: 'A', email: 'a@x.co', department: 'Support' }),
    P({ name: 'B', email: 'b@x.co', department: 'Support' }),
  ];
  const d = headOf(people, 'Support');
  assert.equal(d?.head, undefined);
  assert.equal(d?.headSource, 'derived');
});

test('reporting cycle inside a department does not hang and still picks someone', () => {
  const people = [
    P({ name: 'X Lead', email: 'x@x.co', department: 'R&D', title: 'Team Lead', managerEmail: 'y@x.co' }),
    P({ name: 'Y Eng', email: 'y@x.co', department: 'R&D', title: 'Engineer', managerEmail: 'x@x.co' }),
  ];
  assert.equal(headOf(people, 'R&D')?.head?.email, 'x@x.co');
});

test('provider-stated head (Workday supervisory org manager) wins over derivation', () => {
  const people = [
    P({ name: 'Ed Eng', email: 'ed@x.co', department: 'Engineering', title: 'Engineering Lead', deptHeadEmail: 'cto@x.co', deptHeadName: 'Tia CTO' }),
    P({ name: 'Ann Dev', email: 'ann@x.co', department: 'Engineering', managerEmail: 'ed@x.co', deptHeadEmail: 'cto@x.co' }),
  ];
  const d = headOf(people, 'Engineering');
  assert.equal(d?.headSource, 'provider');
  assert.equal(d?.head?.email, 'cto@x.co');
  assert.equal(d?.head?.name, 'Tia CTO'); // head isn't in the department list — name from the report
});

test('departments group case-insensitively; managers resolve by id and by unique name', () => {
  const people = linkManagers([
    P({ name: 'Boss', email: 'boss@x.co', department: 'finance', sourceId: 'E1', title: 'Head of Finance' }),
    P({ name: 'Clerk', email: 'clerk@x.co', department: 'Finance', managerId: 'E1' }),
    P({ name: 'Temp', email: 'temp@x.co', department: 'Finance', managerName: 'Boss' }),
  ]);
  assert.equal(people[1].managerEmail, 'boss@x.co');
  assert.equal(people[2].managerEmail, 'boss@x.co');
  const ds = deriveDepartments(people);
  assert.equal(ds.length, 1);
  assert.equal(ds[0].head?.email, 'boss@x.co');
});

test('ambiguous manager name resolves to nobody (never the wrong person)', () => {
  const people = linkManagers([
    P({ name: 'Sam Lee', email: 's1@x.co', department: 'A' }),
    P({ name: 'Sam Lee', email: 's2@x.co', department: 'B' }),
    P({ name: 'Kid', email: 'kid@x.co', department: 'A', managerName: 'Sam Lee' }),
  ]);
  assert.equal(people[2].managerEmail, undefined);
});

test('buildDirectory dedupes by email and returns departments', () => {
  const r = buildDirectory([
    P({ name: 'A', email: 'a@x.co', department: 'D', title: 'Director' }),
    P({ name: 'A again', email: 'A@x.co', department: 'D' }),
  ]);
  assert.equal(r.people.length, 1);
  assert.equal(r.departments[0].head?.email, 'a@x.co');
});

test('titleSeniority ranks', () => {
  assert.ok(titleSeniority('Chief Financial Officer') > titleSeniority('VP Finance'));
  assert.ok(titleSeniority('Vice President, Sales') > titleSeniority('Director of Sales'));
  assert.ok(titleSeniority('Head of People') > titleSeniority('People Manager'));
  assert.equal(titleSeniority('Software Engineer'), 0);
});

/* ------------------------------------------------------------------ */
/* Pagination                                                          */
/* ------------------------------------------------------------------ */

const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);

test('offset/limit paging (Rippling) reads every page', async () => {
  const all = range(0, 250);
  let calls = 0;
  const { items, truncated } = await paginate<number, number>(0, async (offset) => {
    calls++;
    const rows = all.slice(offset, offset + 100);
    return { items: rows, next: nextIfFull(rows.length, 100, offset + rows.length) };
  });
  assert.equal(items.length, 250);
  assert.equal(calls, 3);
  assert.equal(truncated, false);
});

test('page/per_page paging (UKG, Gusto) stops on an exact multiple via the empty page', async () => {
  const all = range(0, 200);
  let calls = 0;
  const { items } = await paginate<number, number>(1, async (page) => {
    calls++;
    const rows = all.slice((page - 1) * 100, page * 100);
    return { items: rows, next: nextIfFull(rows.length, 100, page + 1) };
  });
  assert.equal(items.length, 200);
  assert.equal(calls, 3);
});

test('token paging (Google nextPageToken)', async () => {
  const pages: Record<string, { users: number[]; nextPageToken?: string }> = {
    '': { users: range(0, 500), nextPageToken: 't1' },
    t1: { users: range(500, 1000), nextPageToken: 't2' },
    t2: { users: range(1000, 1042) },
  };
  const { items } = await paginate<number, string>('', async (tok) => ({
    items: pages[tok].users,
    next: pages[tok].nextPageToken || null,
  }));
  assert.equal(items.length, 1042);
});

test('Link header paging (Okta) + nextLink parser', async () => {
  assert.equal(
    nextLink('<https://x.okta.com/api/v1/users?limit=200>; rel="self", <https://x.okta.com/api/v1/users?after=abc&limit=200>; rel="next"'),
    'https://x.okta.com/api/v1/users?after=abc&limit=200'
  );
  assert.equal(nextLink('<https://x.okta.com/api/v1/users?limit=200>; rel="self"'), null);
  assert.equal(nextLink(null), null);
  const pages: Record<string, { rows: number[]; link: string }> = {
    a: { rows: range(0, 200), link: '<b>; rel="next"' },
    b: { rows: range(200, 300), link: '<b>; rel="self"' },
  };
  const { items } = await paginate<number, string>('a', async (u) => ({ items: pages[u].rows, next: nextLink(pages[u].link) }));
  assert.equal(items.length, 300);
});

test('cap stops pagination and reports truncation', async () => {
  let calls = 0;
  const { items, truncated } = await paginate<number, number>(
    0,
    async (offset) => {
      calls++;
      return { items: range(offset, offset + 100), next: offset + 100 };
    },
    { cap: 250 }
  );
  assert.equal(items.length, 250);
  assert.equal(truncated, true);
  assert.equal(calls, 3);
});

test('a cursor that repeats forever is stopped', async () => {
  let calls = 0;
  const { items } = await paginate<number, string>('same', async () => {
    calls++;
    return { items: [1, 2], next: 'same' };
  });
  assert.equal(calls, 1);
  assert.equal(items.length, 2);
});

/* ------------------------------------------------------------------ */
/* Per-provider field mapping (fixtures shaped like each API)          */
/* ------------------------------------------------------------------ */

test('Workday RaaS row → person with manager + supervisory-org head', () => {
  const p = mapWorkday({
    Employee_ID: '21001',
    Worker: 'Logan McNeil',
    Primary_Work_Email: 'Logan@Acme.com',
    Business_Title: 'Director, Engineering',
    Supervisory_Organization: 'Engineering',
    Manager: 'Steve Morgan',
    Manager_Email: 'steve@acme.com',
    Manager_ID: '21000',
    Supervisory_Organization_Manager: { Descriptor: 'Logan McNeil', ID: '21001' },
    Supervisory_Organization_Manager_Email: 'logan@acme.com',
  })!;
  assert.equal(p.email, 'logan@acme.com');
  assert.equal(p.name, 'Logan McNeil');
  assert.equal(p.title, 'Director, Engineering');
  assert.equal(p.department, 'Engineering');
  assert.equal(p.managerEmail, 'steve@acme.com');
  assert.equal(p.managerId, '21000');
  assert.equal(p.deptHeadEmail, 'logan@acme.com');
  assert.equal(p.deptHeadName, 'Logan McNeil');
});

test('BambooHR report row → supervisorEId / supervisorEmail', () => {
  const p = mapBamboo({
    id: '40',
    displayName: 'Charlotte Abbott',
    firstName: 'Charlotte',
    lastName: 'Abbott',
    workEmail: 'cabbott@efficientoffice.com',
    jobTitle: 'Sr. HR Administrator',
    department: 'Human Resources',
    supervisor: 'Jennifer Caldwell',
    supervisorEId: '4',
    supervisorEmail: 'jcaldwell@efficientoffice.com',
  })!;
  assert.equal(p.managerId, '4');
  assert.equal(p.managerEmail, 'jcaldwell@efficientoffice.com');
  assert.equal(p.department, 'Human Resources');
  // Directory-only fallback: just the supervisor's "Last, First" name.
  const q = mapBamboo({ id: '41', displayName: 'Dee', workEmail: 'd@e.com', supervisor: 'Abbott, Charlotte' })!;
  assert.equal(q.managerName, 'Charlotte Abbott');
  assert.equal(mapBamboo({ id: '42', displayName: 'Gone', workEmail: 'g@e.com', status: 'Inactive' }), null);
});

test('Okta user → managerId / manager / employeeNumber', () => {
  const p = mapOkta({
    id: '00u1ab',
    status: 'ACTIVE',
    profile: {
      firstName: 'Isaac',
      lastName: 'Brock',
      email: 'isaac@example.com',
      login: 'isaac@example.com',
      title: 'Engineer',
      department: 'Engineering',
      employeeNumber: 'E-7',
      managerId: 'E-1',
      manager: 'Ada Lovelace',
    },
  })!;
  assert.equal(p.sourceId, '00u1ab');
  assert.deepEqual(p.altIds, ['E-7', 'isaac@example.com']);
  assert.equal(p.managerId, 'E-1');
  assert.equal(p.managerName, 'Ada Lovelace');
});

test('Google Directory user → relations[manager] + primary organization', () => {
  const p = mapGoogle({
    id: '1047',
    primaryEmail: 'liz@corp.com',
    name: { givenName: 'Liz', familyName: 'Lemon', fullName: 'Liz Lemon' },
    organizations: [
      { title: 'Old', department: 'Old dept' },
      { title: 'Head Writer', department: 'Writing', primary: true },
    ],
    relations: [
      { value: 'assistant@corp.com', type: 'assistant' },
      { value: 'Jack@Corp.com', type: 'manager' },
    ],
    externalIds: [{ value: 'EMP-9', type: 'organization' }],
  })!;
  assert.equal(p.title, 'Head Writer');
  assert.equal(p.department, 'Writing');
  assert.equal(p.managerEmail, 'jack@corp.com');
  assert.deepEqual(p.altIds, ['EMP-9']);
  assert.equal(mapGoogle({ primaryEmail: 'x@corp.com', name: { fullName: 'X' }, suspended: true }), null);
});

test('Rippling employee → manager id + department name lookup', () => {
  const p = mapRippling(
    { id: 'r1', firstName: 'Pat', lastName: 'Q', workEmail: 'pat@r.io', title: 'PM', department: 'd9', manager: 'r0' },
    new Map([['d9', 'Product']])
  )!;
  assert.equal(p.department, 'Product');
  assert.equal(p.managerId, 'r0');
});

test('Gusto employee → manager_uuid, department, primary job title', () => {
  const p = mapGusto({
    uuid: 'g-2',
    first_name: 'Tom',
    last_name: 'H',
    email: 'tom@g.co',
    department: 'Support',
    manager_uuid: 'g-1',
    jobs: [{ title: 'Agent' }, { title: 'Support Lead', primary: true }],
  })!;
  assert.equal(p.title, 'Support Lead');
  assert.equal(p.department, 'Support');
  assert.equal(p.managerId, 'g-1');
  assert.equal(mapGusto({ uuid: 'g-3', first_name: 'T', email: 't@g.co', terminated: true }), null);
});

test('UKG Pro merged demographic + employment row → supervisor', () => {
  const p = mapUkg({
    employeeID: 'U2',
    firstName: 'Una',
    lastName: 'K',
    emailAddress: 'una@u.com',
    jobDescription: 'Payroll Specialist',
    orgLevel2Description: 'Payroll',
    supervisorEmployeeID: 'U1',
    supervisorFirstName: 'Gil',
    supervisorLastName: 'Boss',
  })!;
  assert.equal(p.managerId, 'U1');
  assert.equal(p.managerName, 'Gil Boss');
  assert.equal(p.department, 'Payroll');
});

test('end-to-end: Gusto fixture directory → derived heads via manager_uuid', () => {
  const rows = [
    { uuid: 'g1', first_name: 'Hana', last_name: 'Head', email: 'hana@g.co', department: 'Support', jobs: [{ title: 'Head of Support' }] },
    { uuid: 'g2', first_name: 'Al', last_name: 'A', email: 'al@g.co', department: 'Support', manager_uuid: 'g1', jobs: [{ title: 'Agent' }] },
    { uuid: 'g3', first_name: 'Bea', last_name: 'B', email: 'bea@g.co', department: 'Support', manager_uuid: 'g1', jobs: [{ title: 'Agent' }] },
  ];
  const r = buildDirectory(rows.map((x) => mapGusto(x)).filter(isPerson));
  assert.equal(r.people.find((p) => p.email === 'al@g.co')?.managerEmail, 'hana@g.co');
  assert.equal(r.departments[0].head?.email, 'hana@g.co');
});

/* ------------------------------------------------------------------ */
/* Sync ledger, token crypto, chat, approvers                          */
/* ------------------------------------------------------------------ */

test('ledger decisions: new → acquire, posted → skip, live lock → busy, stale lock → acquire, removed → new generation', () => {
  const now = 1_000_000;
  const base: LedgerRecord = {
    pk: 'c#ledger#xero#e1',
    companyId: 'c',
    provider: 'xero',
    expenseId: 'e1',
    status: 'posting',
    idemKey: idempotencyKey('c', 'e1'),
    gen: 0,
    updatedAt: '',
  };
  assert.deepEqual(decide(null, now), { kind: 'acquire', gen: 0 });
  assert.deepEqual(decide({ ...base, status: 'posted' }, now), { kind: 'posted' });
  assert.deepEqual(decide({ ...base, lockUntil: now + 1 }, now), { kind: 'busy' });
  assert.deepEqual(decide({ ...base, lockUntil: now - 1 }, now), { kind: 'acquire', gen: 0 });
  assert.deepEqual(decide({ ...base, status: 'failed' }, now), { kind: 'acquire', gen: 0 });
  assert.deepEqual(decide({ ...base, status: 'removed', gen: 0 }, now), { kind: 'acquire', gen: 1 });
  assert.equal(idempotencyKey('acme', 'exp_1'), 'hv-acme-exp_1');
  assert.equal(idempotencyKey('acme', 'exp_1', 2), 'hv-acme-exp_1-r2');
  const long = idempotencyKey('company_' + 'x'.repeat(40), 'expense_123');
  assert.equal(compactKey(long, 50).length, 50);
  assert.equal(compactKey(long, 50), compactKey(long, 50));
  assert.equal(compactKey('short', 50), 'short');
});

test('token crypto: env key round-trip, derived fallback still readable after adding a key, tamper detected', () => {
  const key = Buffer.alloc(32, 7).toString('base64');
  assert.equal(parseKey(key)?.length, 32);
  assert.equal(parseKey('ab'.repeat(32))?.length, 32);
  assert.equal(parseKey('too-short'), null);

  const derivedRing = keyRingFromEnv({ SERVER_SECRET: 's3cret' });
  assert.equal(derivedRing.current.id, 'derived');
  const old = seal('{"accessToken":"a"}', derivedRing);
  assert.notEqual(old.ct, Buffer.from('{"accessToken":"a"}').toString('base64'));

  const envRing = keyRingFromEnv({ SERVER_SECRET: 's3cret', INTEGRATION_TOKEN_KEY: key });
  assert.equal(envRing.current.id, 'env');
  assert.equal(open(old, envRing), '{"accessToken":"a"}'); // old record still opens
  const fresh = seal('hello', envRing);
  assert.equal(fresh.k, 'env');
  assert.equal(open(fresh, envRing), 'hello');
  assert.throws(() => open({ ...fresh, ct: Buffer.from('nope').toString('base64') }, envRing));
  assert.deepEqual(deriveKey('a'), deriveKey('a'));

  // Production with no configured secret never uses a fixed (repo-visible) key.
  const p1 = keyRingFromEnv({ NODE_ENV: 'production' });
  const p2 = keyRingFromEnv({ NODE_ENV: 'production' });
  assert.notDeepEqual(p1.current.key, p2.current.key);
  assert.deepEqual(keyRingFromEnv({}).current.key, keyRingFromEnv({}).current.key); // dev: stable
});

test('chat events are sanitized and formatted', () => {
  assert.equal(clean('<!channel> hi *bold* [x](y)'), '!channel hi bold x(y)');
  assert.equal(parseChatEvent({ kind: 'nope' }), null);
  const e = parseChatEvent({
    kind: 'approval_requested',
    traveler: 'Ann <script>',
    title: 'Hotel Nikko',
    amount: 420,
    approvers: [{ name: 'Dana Admin', email: 'dana@x.co' }],
    href: 'https://evil.example/',
  })!;
  assert.equal(e.href, undefined);
  const text = formatChatEvent(e, 'https://ent.example.com');
  assert.match(text, /Approval needed from Dana Admin \(dana@x\.co\): Ann script requested Hotel Nikko · \$420/);
  const ok = formatChatEvent(parseChatEvent({ kind: 'price_change', title: 'Flight', traveler: 'Bo', amount: 310, oldAmount: 290, href: '/app/trips' })!, 'https://ent.example.com/');
  assert.match(ok, /\$290 → \$310/);
  assert.match(ok, /https:\/\/ent\.example\.com\/app\/trips$/);
});

const U = (u: Partial<User> & { id: string }): User => ({
  name: u.id,
  email: `${u.id}@x.co`,
  role: 'employee',
  department: 'Eng',
  title: '',
  status: 'active',
  loyalty: [],
  personalLinked: false,
  ...u,
});

test('approvers: manager chain → department head → department admins → admins', () => {
  const users = [
    U({ id: 'owner', role: 'admin', superAdmin: true, department: 'Exec' }),
    U({ id: 'other_admin', role: 'admin', department: 'Sales' }),
    U({ id: 'eng_admin', role: 'admin', department: 'Eng' }),
    U({ id: 'lead', role: 'employee', managerId: 'vp' }), // not an admin → keep walking
    U({ id: 'vp', role: 'admin', department: 'Eng' }),
    U({ id: 'dev', managerId: 'lead' }),
    U({ id: 'solo', department: 'Sales' }),
    U({ id: 'ops', department: 'Ops' }),
    U({ id: 'gone', role: 'admin', status: 'deactivated', department: 'Ops' }),
    U({ id: 'opsy', managerId: 'gone', department: 'Ops' }),
  ];
  assert.deepEqual(resolveApprovers(users, 'dev').approvers.map((u) => u.id), ['vp']);
  assert.equal(resolveApprovers(users, 'dev').via, 'manager');

  // No manager → department head (by email) if they're an admin.
  const r = resolveApprovers(users, 'solo', { Sales: { name: 'Other', email: 'OTHER_ADMIN@x.co' } });
  assert.deepEqual(r.approvers.map((u) => u.id), ['other_admin']);
  assert.equal(r.via, 'department_head');

  // No manager, no head → admins in the department.
  assert.deepEqual(resolveApprovers(users, 'solo').approvers.map((u) => u.id), ['other_admin']);
  assert.equal(resolveApprovers(users, 'solo').via, 'department_admin');

  // Deactivated manager, no dept admin → super admins (NOT "the first admin in the list").
  const o = resolveApprovers(users, 'opsy');
  assert.deepEqual(o.approvers.map((u) => u.id), ['owner']);
  assert.equal(o.via, 'admin');
});
