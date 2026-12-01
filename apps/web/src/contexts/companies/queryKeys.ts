import type { TenantId } from "@jobctrl/domain-types";

export const employerWorkspaceKey = (tenantId: TenantId) => ["tenant", tenantId, "companies", "employer-workspace"] as const;
