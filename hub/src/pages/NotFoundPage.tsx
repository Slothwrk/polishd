interface Props {
  onNavigate: (path: string) => void;
}

export function NotFoundPage({ onNavigate }: Props) {
  return (
    <section className="page">
      <h1>Not Found</h1>
      <p className="muted">That hub route does not exist.</p>
      <button type="button" className="primary" onClick={() => onNavigate("/")}>
        Back to Fleet
      </button>
    </section>
  );
}
