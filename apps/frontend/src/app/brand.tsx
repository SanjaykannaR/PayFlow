import { Activity } from "lucide-react";

export function Brand() {
  return (
    <span className="app-brand" translate="no">
      <span className="app-mark"><Activity aria-hidden="true" size={20} strokeWidth={2.6} /></span>
      <span>PayFlow <span className="app-brand-suffix">AI</span></span>
    </span>
  );
}
