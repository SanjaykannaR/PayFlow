import { backendQuery } from "../../../auth-server";
import { workspaceAccess } from "../../workspace-server";

export async function GET(request: Request) {
  const { activeId } = await workspaceAccess();
  if (!activeId) return new Response("Select an organization before exporting.", { status: 403 });
  const response = await backendQuery(`/api/v1/orgs/${activeId}/customers/directory.csv?${new URL(request.url).searchParams}`);
  if (!response.ok) return new Response("Unable to export this customer directory.", { status: response.status });
  return new Response(response.body, { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="payflow-customers.csv"',
    "Cache-Control": "private, no-store",
  } });
}
