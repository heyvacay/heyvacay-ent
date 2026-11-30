'use client';

import { useMemo } from 'react';
import { useStore } from '@/lib/store';
import type { User } from '@/lib/types';

/**
 * Which people's expenses (and pre-approvals) the signed-in admin reviews:
 * full-access viewers see the whole company; a manager sees their department
 * plus everyone who reports to them (directly or indirectly).
 */
export function useExpenseScope(): {
  isAdmin: boolean;
  teamUsers: User[];
  canReview: (userId: string) => boolean;
} {
  const { state, role, activeUser, fullAccess, directReportIds } = useStore();
  const isAdmin = role === 'admin';
  const teamUsers = useMemo(() => {
    if (!isAdmin) return [];
    const reports = directReportIds(activeUser.id);
    return state.users.filter(
      (u) =>
        u.status === 'active' &&
        (fullAccess || u.department === activeUser.department || reports.includes(u.id))
    );
  }, [isAdmin, state.users, fullAccess, activeUser.department, activeUser.id, directReportIds]);
  const ids = useMemo(() => new Set(teamUsers.map((u) => u.id)), [teamUsers]);
  return {
    isAdmin,
    teamUsers,
    canReview: (userId: string) => isAdmin && (fullAccess || ids.has(userId)),
  };
}
