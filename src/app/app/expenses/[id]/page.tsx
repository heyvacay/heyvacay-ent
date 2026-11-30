import { ExpenseReview } from '@/components/app/expenses/ExpenseReview';

export default async function ExpenseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ExpenseReview id={id} />;
}
