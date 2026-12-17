export function WorkspaceLoading({ label = 'Opening page…' }: { label?: string }) {
  return (
    <div className="workspace-loading" role="status" aria-label={label}>
      <div aria-hidden="true" className="loading-title" />
      <div aria-hidden="true" className="loading-fields">
        <span />
        <span />
        <span />
        <span />
      </div>
      <div aria-hidden="true" className="loading-register" />
    </div>
  );
}
