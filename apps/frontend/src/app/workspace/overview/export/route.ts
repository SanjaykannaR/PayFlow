import { backendQuery } from "../../../auth-server";
import { workspaceAccess } from "../../workspace-server";

export async function GET(request: Request) {
  const { activeId } = await workspaceAccess();
  if (!activeId) return new Response("Choose an organization before exporting.", { status: 403 });
  const query = new URL(request.url).searchParams;
  const response = await backendQuery(`/api/v1/orgs/${activeId}/analytics/overview.csv?${query}`).catch(() => null);
  if (!response?.ok) return new Response("The overview export is unavailable.", { status: response?.status ?? 502 });
  return new Response(response.body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": response.headers.get("Content-Disposition") ?? 'attachment; filename="payflow-overview.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
