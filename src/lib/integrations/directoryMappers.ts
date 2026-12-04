/**
 * Per-provider row → NormPerson mappers for every HR / identity directory
 * integration. Pure (no I/O, no server-only) so tests/ can run them against
 * fixture payloads; the *.server.ts integrations do the HTTP + pagination and
 * call these on each row.
 *
 * Department-head / manager fields used per provider:
 *  - Workday (RaaS): Manager / Manager_Email / Manager_ID (the worker's
 *    supervisory-org manager) and Supervisory_Organization_Manager(_Email/_ID)
 *    → the department head directly (headSource 'provider').
 *  - UKG Pro: supervisorEmployeeID, supervisorFirstName/LastName,
 *    supervisorEmailAddress (employment-details) joined on employeeID.
 *  - BambooHR: supervisorEId, supervisorEmail, supervisor (name), department.
 *  - Rippling: manager (employee id), department (name or id → /departments).
 *  - Gusto: manager_uuid, department, jobs[].title.
 *  - Google Workspace: relations[type=manager].value (email),
 *    organizations[primary].title / .department, externalIds[organization].
 *  - Okta: profile.managerId, profile.manager, profile.title / department,
 *    profile.employeeNumber.
 * Only Workday exposes the head itself; for the rest it's derived from the
 * reporting lines (directory.ts → deriveDepartments).
 */

import { person, pick, type NormPerson } from './directory';

type Row = Record<string, unknown>;

export function mapRippling(e: Row, deptNames?: Map<string, string>): NormPerson | null {
  const dept = pick(e, ['department', 'departmentName']);
  return person({
    sourceId: pick(e, ['id']),
    altIds: [pick(e, ['employeeNumber', 'employee_number'])],
    firstName: pick(e, ['firstName', 'first_name', 'preferredFirstName']),
    lastName: pick(e, ['lastName', 'last_name']),
    email: pick(e, ['workEmail', 'work_email', 'email']),
    title: pick(e, ['title', 'jobTitle', 'job_title']),
    department: deptNames?.get(dept) || dept,
    managerId: pick(e, ['manager', 'managerId', 'manager_id']),
    managerEmail: pick(e, ['managerEmail', 'manager_email']),
  });
}

export function mapOkta(u: Row): NormPerson | null {
  const p = (u.profile || {}) as Row;
  return person({
    sourceId: pick(u, ['id']),
    altIds: [pick(p, ['employeeNumber']), pick(p, ['login'])],
    firstName: pick(p, ['firstName']),
    lastName: pick(p, ['lastName']),
    email: pick(p, ['email', 'login']),
    title: pick(p, ['title']),
    department: pick(p, ['department']),
    managerId: pick(p, ['managerId']),
    managerName: pick(p, ['manager']),
    managerEmail: pick(p, ['managerEmail']),
  });
}

export function mapWorkday(r: Row): NormPerson | null {
  return person({
    sourceId: pick(r, ['Employee_ID', 'employeeID', 'Worker_ID', 'workerId', 'WID', 'id']),
    altIds: [pick(r, ['Worker', 'workerName'])],
    firstName: pick(r, ['firstName', 'First_Name', 'legalFirstName', 'Legal_First_Name']),
    lastName: pick(r, ['lastName', 'Last_Name', 'legalLastName', 'Legal_Last_Name']),
    name: pick(r, ['name', 'workerName', 'fullName', 'Worker', 'Legal_Name']),
    email: pick(r, ['email', 'workEmail', 'primaryWorkEmail', 'Email_Address', 'Primary_Work_Email', 'Work_Email']),
    title: pick(r, ['title', 'jobTitle', 'businessTitle', 'Business_Title', 'Job_Title', 'Job_Profile']),
    department: pick(r, ['department', 'Department', 'Supervisory_Organization', 'supervisoryOrganization', 'costCenter', 'Cost_Center']),
    managerEmail: pick(r, ['Manager_Email', 'managerEmail', 'Manager_Work_Email', 'Manager_Primary_Work_Email']),
    managerId: pick(r, ['Manager_ID', 'Manager_Employee_ID', 'managerId', 'managerEmployeeId']),
    managerName: pick(r, ['Manager', 'Manager_Name', 'managerName', 'Worker_s_Manager', 'Workers_Manager']),
    deptHeadEmail: pick(r, [
      'Supervisory_Organization_Manager_Email',
      'Organization_Manager_Email',
      'Department_Head_Email',
      'Manager_of_Supervisory_Organization_Email',
    ]),
    deptHeadId: pick(r, ['Supervisory_Organization_Manager_ID', 'Organization_Manager_ID', 'Department_Head_ID']),
    deptHeadName: pick(r, [
      'Supervisory_Organization_Manager',
      'Organization_Manager',
      'Department_Head',
      'Manager_of_Supervisory_Organization',
    ]),
  });
}

/** UKG: `x` = employee-demographic-details row merged over its employment-details row. */
export function mapUkg(x: Row): NormPerson | null {
  const supFirst = pick(x, ['supervisorFirstName']);
  const supLast = pick(x, ['supervisorLastName']);
  return person({
    sourceId: pick(x, ['employeeID', 'employeeId', 'EmployeeID']),
    altIds: [pick(x, ['employeeNumber', 'EmployeeNumber'])],
    firstName: pick(x, ['firstName', 'first_name', 'FirstName']),
    lastName: pick(x, ['lastName', 'last_name', 'LastName']),
    email: pick(x, ['emailAddress', 'workEmail', 'email', 'EmailAddress']),
    title: pick(x, ['jobTitle', 'jobDescription', 'title', 'JobTitle']),
    department: pick(x, [
      'orgLevel2Description',
      'orgLevel1Description',
      'department',
      'departmentName',
      'OrgLevel2Description',
      'orgLevel2Code',
      'orgLevel1Code',
    ]),
    managerId: pick(x, ['supervisorEmployeeID', 'supervisorEmployeeId', 'supervisorID', 'supervisorId']),
    managerEmail: pick(x, ['supervisorEmailAddress', 'supervisorEmail']),
    managerName: supFirst || supLast ? `${supFirst} ${supLast}`.trim() : pick(x, ['supervisorName']),
  });
}

export function mapGusto(e: Row): NormPerson | null {
  if (e.terminated === true) return null;
  const jobs = (e.jobs as Row[]) || [];
  const job = jobs.find((j) => j.primary === true) || jobs[0] || {};
  return person({
    sourceId: pick(e, ['uuid', 'id']),
    altIds: [pick(e, ['id'])],
    firstName: pick(e, ['first_name', 'preferred_first_name']),
    lastName: pick(e, ['last_name']),
    email: pick(e, ['work_email', 'email']),
    title: pick(job, ['title']),
    department: pick(e, ['department']) || pick(job, ['department']),
    managerId: pick(e, ['manager_uuid', 'manager_id']),
  });
}

export interface GoogleUser {
  id?: string;
  name?: { givenName?: string; familyName?: string; fullName?: string };
  primaryEmail?: string;
  suspended?: boolean;
  organizations?: { title?: string; department?: string; primary?: boolean }[];
  relations?: { value?: string; type?: string; customType?: string }[];
  externalIds?: { value?: string; type?: string }[];
}

export function mapGoogle(u: GoogleUser): NormPerson | null {
  if (u.suspended) return null;
  const org = u.organizations?.find((o) => o.primary) || u.organizations?.[0];
  const mgr = u.relations?.find((r) => (r.type || '').toLowerCase() === 'manager');
  return person({
    sourceId: u.id,
    altIds: (u.externalIds || []).filter((x) => x.type === 'organization').map((x) => x.value || ''),
    firstName: u.name?.givenName || '',
    lastName: u.name?.familyName || '',
    name: u.name?.fullName || '',
    email: u.primaryEmail || '',
    title: org?.title || '',
    department: org?.department || '',
    managerEmail: mgr?.value || '',
  });
}

/** BambooHR "supervisor" names come as "Last, First" — flip to "First Last". */
function flipName(s?: string): string {
  const v = (s || '').trim();
  const m = v.match(/^([^,]+),\s*(.+)$/);
  return m ? `${m[2]} ${m[1]}` : v;
}

export function mapBamboo(e: Row): NormPerson | null {
  const status = pick(e, ['status']);
  if (status && status.toLowerCase() === 'inactive') return null;
  return person({
    sourceId: pick(e, ['id']),
    altIds: [pick(e, ['employeeNumber'])],
    firstName: pick(e, ['firstName']),
    lastName: pick(e, ['lastName']),
    name: pick(e, ['displayName']),
    email: pick(e, ['workEmail']),
    title: pick(e, ['jobTitle']),
    department: pick(e, ['department']),
    managerId: pick(e, ['supervisorEId']),
    managerEmail: pick(e, ['supervisorEmail']),
    managerName: flipName(pick(e, ['supervisor'])),
  });
}

export const isPerson = (x: NormPerson | null): x is NormPerson => !!x;
