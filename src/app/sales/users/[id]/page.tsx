import UserDetail from './UserDetail';

/** Nova → user detail, addressed by user number (e.g. /sales/users/11951582). */
export default async function NovaUserPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ company?: string; u?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  return (
    <UserDetail
      number={decodeURIComponent(id).replace(/\D/g, '')}
      companyHint={sp.company}
      userIdHint={sp.u}
    />
  );
}
