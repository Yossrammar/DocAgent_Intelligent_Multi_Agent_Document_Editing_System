export function statusLabel(state: string) {
  const labels: Record<string, string> = {
    online: "Online",
    configured_not_tested: "Not tested",
    not_configured: "Not configured",
    rate_limited: "Rate limited",
    quota_exceeded: "Quota exceeded",
    authentication_failed: "Authentication failed",
    service_unavailable: "Unavailable",
    loading: "Checking",
  };
  return labels[state] ?? "Unknown";
}
