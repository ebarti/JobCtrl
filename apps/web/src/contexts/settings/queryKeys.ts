const all = (tenant: string) => ["tenant", tenant, "settings"] as const;

export const applicationSettingsKeys = {
  all,
  current: (tenant: string) => [...all(tenant), "application"] as const,
  weeklyUsage: (tenant: string) => [...all(tenant), "codex-weekly-usage"] as const,
};
