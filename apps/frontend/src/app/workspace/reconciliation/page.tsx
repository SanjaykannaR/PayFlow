import { workspaceAccess } from "../workspace-server";
import { ReconciliationWorkspace } from "./reconciliation-workspace";
import styles from "./reconciliation.module.css";

export default async function ReconciliationPage({ searchParams }: { searchParams: Promise<{ transaction?: string }> }) {
  const [{ activeId, canManage }, { transaction }] = await Promise.all([workspaceAccess("reconciliation"), searchParams]);
  const initialSelection = typeof transaction === "string" && /^[a-f0-9-]{36}$/i.test(transaction) ? transaction : "";
  const canReverse = (await workspaceAccess("reversals")).canManage;
  return <section className={styles.page}>
    <h1 className="workspace-title">Reconciliation</h1>
    {activeId ? <ReconciliationWorkspace key={activeId + initialSelection} prefix={"/api/v1/orgs/" + activeId + "/reconciliation"}
      canManage={canManage} canReverse={canReverse} initialSelection={initialSelection} />
      : <p>Select an organization to open Reconciliation.</p>}
  </section>;
}
