import { backendQuery } from "../../../auth-server";
import { workspaceAccess } from "../../workspace-server";
export async function GET(request: Request) {
  const { activeId } = await workspaceAccess();
  if (!activeId) return new Response("Select an organization",{status:403});
  const query = new URL(request.url).searchParams;
  const kind = query.get("kind") ?? "aging";
  query.delete("kind");
  if (!/^[a-z]+$/.test(kind)) return new Response("Invalid report",{status:400});
  const response = await backendQuery("/api/v1/orgs/"+activeId+"/reports/"+kind+"?"+query);
  if (!response.ok) return new Response("Report export unavailable. Narrow the filters or reporting period.",{status:response.status});
  return new Response(response.body,{headers:{"Content-Type":response.headers.get("Content-Type") ?? "application/octet-stream",
    "Content-Disposition":response.headers.get("Content-Disposition") ?? "attachment","Cache-Control":"private, no-store"}});
}

