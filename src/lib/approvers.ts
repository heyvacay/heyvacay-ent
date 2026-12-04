/**
 * Who approves a traveler's trip — used to address approval-request emails and
 * chat notifications to the ACTUAL approver instead of "the first admin".
 *
 * Only admins can act on approvals in the app (the Approvals queue is
 * admin-only), so an approver must be an active admin. Resolution order:
 *   1. the reporting line — the traveler's manager (managerId), walking up the
 *      chain to the nearest manager who is an active admin;
 *   2. the traveler's department head (company setup departmentHeads, matched
 *      by user id or email) when that person is an active admin;
 *   3. admins in the traveler's department;
 *   4. only then company admins — super admins first, else every admin.
 * The traveler never approves their own trip unless they're the only admin.
 *
 * Pure (no React / store) so it can be unit-tested and shared.
 */

import type { User } from './types';

export interface DepartmentHeadLike {
  name?: string;
  email?: string;
  userId?: string;
}

export type ApproverSource = 'manager' | 'department_head' | 'department_admin' | 'admin' | 'none';

export interface ApproverResolution {
  approvers: User[];
  via: ApproverSource;
}

const active = (u?: User): boolean => !!u && u.status !== 'deactivated';
const canApprove = (u?: User): boolean => !!u && active(u) && u.role === 'admin';
const lc = (s?: string) => (s || '').trim().toLowerCase();

export function resolveApprovers(
  users: User[],
  travelerId: string,
  departmentHeads?: Record<string, DepartmentHeadLike>
): ApproverResolution {
  const byId = new Map(users.map((u) => [u.id, u]));
  const traveler = byId.get(travelerId);

  // 1. Reporting line.
  const seen = new Set<string>([travelerId]);
  let mid = traveler?.managerId;
  while (mid && !seen.has(mid)) {
    seen.add(mid);
    const m = byId.get(mid);
    if (m && canApprove(m)) return { approvers: [m], via: 'manager' };
    mid = m?.managerId;
  }

  // 2. Department head.
  const dept = traveler?.department;
  if (dept && departmentHeads) {
    const key = Object.keys(departmentHeads).find((k) => lc(k) === lc(dept));
    const head = key ? departmentHeads[key] : undefined;
    const hu =
      head &&
      ((head.userId && byId.get(head.userId)) ||
        (head.email && users.find((u) => lc(u.email) === lc(head.email))));
    if (hu && hu.id !== travelerId && canApprove(hu)) return { approvers: [hu], via: 'department_head' };
  }

  // 3. Admins in the traveler's department.
  const deptAdmins = dept
    ? users.filter((u) => canApprove(u) && u.id !== travelerId && lc(u.department) === lc(dept))
    : [];
  if (deptAdmins.length) return { approvers: deptAdmins, via: 'department_admin' };

  // 4. Company admins (super admins first).
  const admins = users.filter((u) => canApprove(u) && u.id !== travelerId);
  const supers = admins.filter((u) => u.superAdmin);
  if (supers.length) return { approvers: supers, via: 'admin' };
  if (admins.length) return { approvers: admins, via: 'admin' };
  if (traveler && canApprove(traveler)) return { approvers: [traveler], via: 'admin' };
  return { approvers: [], via: 'none' };
}
