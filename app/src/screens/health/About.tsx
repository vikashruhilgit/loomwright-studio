/** An explanation, said once, behind "About …". */
export function About({ label, children, testId }: { readonly label: string; readonly children: string; readonly testId?: string }) {
  return (
    <details className="health-about" data-testid={testId}>
      <summary>{label}</summary>
      <p className="health-text">{children}</p>
    </details>
  );
}
