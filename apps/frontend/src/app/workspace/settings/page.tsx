import {backendQuery} from "../../auth-server";
import {workspaceAccess} from "../workspace-server";
import {SettingsWorkspace} from "./settings-workspace";
export default async function SettingsPage(){const {activeId,canManage}=await workspaceAccess("settings");if(!activeId)return <p>Select an organization to view settings.</p>;if(!canManage)return <p role="alert">Organization settings permission is required.</p>;const response=await backendQuery(`/api/v1/orgs/${activeId}/settings`);if(!response.ok)return <p role="alert">Settings could not be loaded.</p>;return <SettingsWorkspace orgId={activeId} initial={await response.json()}/>;}
