import Link from "next/link";

export default function NotFound() {
  return (
    <div className="container page page-header--center">
      <p className="eyebrow">404</p>
      <h1>This note does not exist</h1>
      <p className="lead">It may have been moved or archived.</p>
      <p>
        <Link href="/" className="button">
          Back to the home page
        </Link>
      </p>
    </div>
  );
}
