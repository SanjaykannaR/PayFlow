"use client";

export default function WorkspaceModuleError({ retry }: { retry: () => void }) {
  return (
    <div className="surface grid justify-items-start gap-4 p-5">
      <p role="alert">The workspace module could not be loaded.</p>
      <button className="secondary" type="button" onClick={retry}>Try again</button>
    </div>
  );
}
