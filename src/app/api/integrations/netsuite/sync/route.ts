import { NextResponse } from 'next/server';
import { getConnection } from '@/lib/integrations/tokenStore.server';
import { postJournalEntry } from '@/lib/integrations/netsuite.server';
import { postOnce } from '@/lib/integrations/syncLedger.server';
import { authorizeCompany } from '@/lib/auth/tenant.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface ExpenseIn {
  id: string;
  merchant: string;
  category: string;
  amount: number;
  date: string;
  note?: string;
}

/** Post approved expenses to NetSuite as Journal Entries. */
export async function POST(req: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
  }
  const companyId = String(body.companyId || '').trim();
  {
    const denied = await authorizeCompany(companyId);
    if (denied) return denied;
  }
  const expenses: ExpenseIn[] = Array.isArray(body.expenses) ? (body.expenses as ExpenseIn[]) : [];
  if (!companyId) return NextResponse.json({ error: 'companyId is required.' }, { status: 400 });
  if (!expenses.length) return NextResponse.json({ error: 'No expenses to sync.' }, { status: 400 });

  const conn = await getConnection(companyId, 'netsuite');
  if (!conn || conn.status !== 'connected') return NextResponse.json({ error: 'NetSuite is not connected.' }, { status: 409 });
  const accountMap = conn.accountMap || {};
  if (!conn.paymentAccountId) {
    return NextResponse.json({ error: 'No payment account selected — finish the NetSuite mapping first.' }, { status: 409 });
  }

  const results: Array<{ id: string; ok: boolean; extId?: string; error?: string; verified?: boolean }> = [];
  for (const e of expenses) {
    const expenseAccountId = accountMap[e.category];
    if (!expenseAccountId) {
      results.push({ id: e.id, ok: false, error: `No NetSuite account mapped for "${e.category}".` });
      continue;
    }
    try {
      // Ledger claim + lock; the key doubles as the entry's NetSuite External
      // ID (upsert), so a repeat can only ever update the same entry.
      const once = await postOnce(companyId, 'netsuite', e.id, (externalId) =>
        postJournalEntry(companyId, {
          expenseId: e.id,
          expenseAccountId,
          paymentAccountId: conn.paymentAccountId!,
          amount: Number(e.amount) || 0,
          txnDate: e.date,
          merchant: e.merchant || 'Expense',
          description: e.note,
          externalId,
        })
      );
      if (once.status === 'busy') {
        results.push({ id: e.id, ok: false, error: 'Already being posted from another session — will retry.' });
        continue;
      }
      if (once.status === 'already_posted') {
        results.push({ id: e.id, ok: true, extId: once.extId, verified: true });
        continue;
      }
      const r = once.result;
      if (r.ok) results.push({ id: e.id, ok: true, extId: r.id, verified: true });
      else results.push({ id: e.id, ok: false, error: r.error });
    } catch (err) {
      results.push({ id: e.id, ok: false, error: (err as Error).message.slice(0, 200) });
    }
  }
  const posted = results.filter((r) => r.ok).length;
  return NextResponse.json({ posted, failed: results.length - posted, results });
}
