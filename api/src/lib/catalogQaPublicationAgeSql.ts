/**
 * Non-expiring QA consultation only. Both the server-selected logical
 * environment and the actual SQL database must match. This does not alter a
 * sealed revision, apply to an unsuccessful attempt, or attest to time of read.
 * Never use this fragment as proof for execution, eligibility or credentials.
 */
export const retainedQaCatalogPublicationSql = "(@environment='qa' AND DB_NAME()=N'PortalSAGWeb-TEST')";
